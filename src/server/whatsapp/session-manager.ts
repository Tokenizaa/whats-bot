import type { InstanceAuthHandle } from './auth-storage';
import type { BaileysSocketAdapter } from './types';

export class ConnectionAttemptConflictError extends Error {
  constructor(instanceId: string) {
    super(`Instância "${instanceId}" já possui uma tentativa de conexão em andamento.`);
    this.name = 'ConnectionAttemptConflictError';
  }
}

export interface SessionOwner {
  instanceId: string;
  attemptId: number;
  authHandle?: InstanceAuthHandle;
  socket?: BaileysSocketAdapter;
  unsubscribeEvents?: () => void;
  readyForPairing: boolean;
  explicitDisconnect: boolean;
  createdAt: number;
}

interface PairingWaiter {
  attemptId: number;
  resolve: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const SOCKET_LOGOUT_TIMEOUT_MS = 3500;

export class SessionManager {
  private nextAttemptSeq = 0;
  private readonly owners = new Map<string, SessionOwner>();
  private readonly connectingLock = new Set<string>();
  private readonly pairingWaiters = new Map<string, PairingWaiter[]>();

  isConnecting(instanceId: string): boolean {
    return this.connectingLock.has(instanceId);
  }

  beginAttempt(instanceId: string, allowReplace = false): SessionOwner {
    if (this.connectingLock.has(instanceId) && !allowReplace) {
      throw new ConnectionAttemptConflictError(instanceId);
    }

    this.connectingLock.add(instanceId);
    const attemptId = ++this.nextAttemptSeq;
    const owner: SessionOwner = {
      instanceId,
      attemptId,
      readyForPairing: false,
      explicitDisconnect: false,
      createdAt: Date.now()
    };

    this.owners.set(instanceId, owner);
    return owner;
  }

  releaseConnectLock(instanceId: string, attemptId?: number): void {
    const owner = this.owners.get(instanceId);
    if (attemptId !== undefined && owner && owner.attemptId !== attemptId) {
      return;
    }
    this.connectingLock.delete(instanceId);
  }

  getOwner(instanceId: string): SessionOwner | undefined {
    return this.owners.get(instanceId);
  }

  getAllOwners(): SessionOwner[] {
    return Array.from(this.owners.values());
  }

  isCurrentOwner(instanceId: string, attemptId: number): boolean {
    const owner = this.owners.get(instanceId);
    return Boolean(owner && owner.attemptId === attemptId);
  }

  attachAuthHandle(instanceId: string, attemptId: number, authHandle: InstanceAuthHandle): boolean {
    const owner = this.owners.get(instanceId);
    if (!owner || owner.attemptId !== attemptId) {
      return false;
    }
    owner.authHandle = authHandle;
    return true;
  }

  attachSocket(
    instanceId: string,
    attemptId: number,
    socket: BaileysSocketAdapter,
    unsubscribeEvents?: () => void
  ): boolean {
    const owner = this.owners.get(instanceId);
    if (!owner || owner.attemptId !== attemptId) {
      return false;
    }
    owner.socket = socket;
    owner.unsubscribeEvents = unsubscribeEvents;
    if (socket.ws?.isOpen) {
      this.markSocketReadyForPairing(instanceId, attemptId);
    } else if (socket.ws?.once) {
      socket.ws.once('open', () => {
        this.markSocketReadyForPairing(instanceId, attemptId);
      });
    }
    return true;
  }

  markExplicitDisconnect(instanceId: string, attemptId?: number): void {
    const owner = this.owners.get(instanceId);
    if (!owner) return;
    if (attemptId !== undefined && owner.attemptId !== attemptId) return;
    owner.explicitDisconnect = true;
  }

  markSocketReadyForPairing(instanceId: string, attemptId: number): void {
    const owner = this.owners.get(instanceId);
    if (!owner || owner.attemptId !== attemptId) return;
    owner.readyForPairing = true;
    const waiters = this.pairingWaiters.get(instanceId);
    if (!waiters || waiters.length === 0) return;

    const remaining: PairingWaiter[] = [];
    for (const waiter of waiters) {
      if (waiter.attemptId === attemptId) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      } else {
        remaining.push(waiter);
      }
    }
    if (remaining.length > 0) {
      this.pairingWaiters.set(instanceId, remaining);
    } else {
      this.pairingWaiters.delete(instanceId);
    }
  }

  rejectPairingWaiters(instanceId: string, reason: string, attemptId?: number): void {
    const waiters = this.pairingWaiters.get(instanceId);
    if (!waiters || waiters.length === 0) return;

    const remaining: PairingWaiter[] = [];
    for (const waiter of waiters) {
      if (attemptId === undefined || waiter.attemptId === attemptId) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(reason));
      } else {
        remaining.push(waiter);
      }
    }
    if (remaining.length > 0) {
      this.pairingWaiters.set(instanceId, remaining);
    } else {
      this.pairingWaiters.delete(instanceId);
    }
  }

  waitForPairingReadiness(
    instanceId: string,
    attemptId: number,
    timeoutMs = 15000
  ): Promise<void> {
    const owner = this.owners.get(instanceId);
    if (!owner || owner.attemptId !== attemptId) {
      return Promise.reject(new Error('Tentativa de conexão não é mais proprietária da sessão.'));
    }

    if (owner.readyForPairing || owner.socket?.ws?.isOpen) {
      owner.readyForPairing = true;
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const list = this.pairingWaiters.get(instanceId) || [];
        const filtered = list.filter((item) => item.timer !== timer);
        if (filtered.length > 0) {
          this.pairingWaiters.set(instanceId, filtered);
        } else {
          this.pairingWaiters.delete(instanceId);
        }
        reject(new Error('Tempo limite aguardando socket Noise/WebSocket ficar pronto para pareamento.'));
      }, timeoutMs);
      timer.unref?.();

      const waiters = this.pairingWaiters.get(instanceId) || [];
      waiters.push({ attemptId, resolve, reject, timer });
      this.pairingWaiters.set(instanceId, waiters);
    });
  }

  async retireOwner(
    instanceId: string,
    options: {
      expectedAttemptId?: number;
      callLogout?: boolean;
      closeAuth?: boolean;
      rejectReason?: string;
    } = {}
  ): Promise<void> {
    const owner = this.owners.get(instanceId);
    if (!owner) {
      this.connectingLock.delete(instanceId);
      return;
    }
    if (options.expectedAttemptId !== undefined && owner.attemptId !== options.expectedAttemptId) {
      return;
    }

    this.owners.delete(instanceId);
    this.connectingLock.delete(instanceId);
    this.rejectPairingWaiters(
      instanceId,
      options.rejectReason || 'Sessão encerrada antes da conclusão do pareamento.',
      owner.attemptId
    );

    try {
      owner.unsubscribeEvents?.();
    } catch {
      // Ignore listener teardown errors.
    }

    if (owner.socket) {
      if (options.callLogout) {
        try {
          await Promise.race([
            owner.socket.logout(),
            new Promise<void>((resolve) => setTimeout(resolve, SOCKET_LOGOUT_TIMEOUT_MS).unref?.())
          ]);
        } catch {
          // Socket may already be closed; proceed to end() and auth close.
        }
      }
      try {
        await Promise.resolve(owner.socket.end(undefined));
      } catch {
        // Ignore end errors on already closed socket.
      }
    }

    if (options.closeAuth !== false && owner.authHandle) {
      try {
        await owner.authHandle.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}
