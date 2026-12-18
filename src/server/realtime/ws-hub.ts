import type { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { UserDTO, WsServerEvent } from '../../shared/contracts.ts';
import { IdentityService } from '../domains/identity/identity-service.ts';

interface ClientMeta {
  socket: WebSocket;
  user: UserDTO | null;
  authTimeout: NodeJS.Timeout | null;
  isAlive: boolean;
}

export class RealtimeWsHub {
  private wss: WebSocketServer | null = null;
  private readonly clients = new Set<ClientMeta>();
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private readonly identity: IdentityService;

  constructor(identity: IdentityService) {
    this.identity = identity;
  }

  attach(httpServer: HttpServer): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({ server: httpServer, path: '/ws' });

    this.wss.on('connection', (socket) => {
      const meta: ClientMeta = {
        socket,
        user: null,
        isAlive: true,
        authTimeout: setTimeout(() => {
          if (!meta.user) {
            this.sendToSocket(socket, { type: 'auth.error', error: 'Authentication timeout' });
            socket.close(4001, 'Authentication timeout');
          }
        }, 5000),
      };
      this.clients.add(meta);

      socket.on('pong', () => {
        meta.isAlive = true;
      });

      socket.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString()) as { type?: string; token?: string };
          if (parsed.type === 'auth' && typeof parsed.token === 'string') {
            const user = this.identity.authenticateToken(parsed.token);
            if (!user) {
              this.sendToSocket(socket, { type: 'auth.error', error: 'Invalid or expired token' });
              socket.close(4003, 'Unauthorized');
              return;
            }
            meta.user = user;
            if (meta.authTimeout) {
              clearTimeout(meta.authTimeout);
              meta.authTimeout = null;
            }
            this.sendToSocket(socket, { type: 'auth.ok', userId: user.id });
          }
        } catch {
          // Ignore malformed client payloads
        }
      });

      socket.on('close', () => {
        if (meta.authTimeout) clearTimeout(meta.authTimeout);
        this.clients.delete(meta);
      });

      socket.on('error', () => {
        if (meta.authTimeout) clearTimeout(meta.authTimeout);
        this.clients.delete(meta);
      });
    });

    this.heartbeatInterval = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.socket.terminate();
          this.clients.delete(client);
          continue;
        }
        client.isAlive = false;
        if (client.socket.readyState === WebSocket.OPEN) {
          client.socket.ping();
        }
      }
    }, 30_000);
  }

  getActiveClientCount(): number {
    let count = 0;
    for (const c of this.clients) {
      if (c.user && c.socket.readyState === WebSocket.OPEN) count++;
    }
    return count;
  }

  broadcastForInstance(instanceId: string, event: WsServerEvent): void {
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      if (!client.user || client.socket.readyState !== WebSocket.OPEN) continue;
      if (this.identity.canAccessInstance(client.user, instanceId, 'read')) {
        client.socket.send(payload);
      }
    }
  }

  broadcastLog(instanceId: string | null, event: WsServerEvent): void {
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      if (!client.user || client.socket.readyState !== WebSocket.OPEN) continue;
      if (instanceId) {
        if (this.identity.canAccessInstance(client.user, instanceId, 'read')) {
          client.socket.send(payload);
        }
      } else if (client.user.role === 'admin') {
        client.socket.send(payload);
      }
    }
  }

  close(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    for (const client of this.clients) {
      if (client.authTimeout) clearTimeout(client.authTimeout);
      try {
        client.socket.close(1001, 'Server shutting down');
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }

  private sendToSocket(socket: WebSocket, event: WsServerEvent): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(event));
    }
  }
}
