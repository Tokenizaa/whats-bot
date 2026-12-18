import crypto from 'node:crypto';
import type { AppDatabase } from '../../storage/database.ts';
import type {
  MessageDTO,
  MessageState,
  MessageStateTransitionDTO,
} from '../../../shared/contracts.ts';

const ALLOWED_TRANSITIONS: Record<MessageState, readonly MessageState[]> = {
  queued: ['sending', 'failed'],
  sending: ['sent', 'failed'],
  sent: ['delivered', 'read', 'failed'],
  delivered: ['read', 'failed'],
  read: [],
  failed: [],
};

const STATE_RANK: Record<MessageState, number> = {
  queued: 0,
  sending: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 99,
};

interface BufferedReceipt {
  state: Extract<MessageState, 'sent' | 'delivered' | 'read' | 'failed'>;
  eventReceived: string;
  rawStatusCode: number | null;
  failureReason: string | null;
  receivedAt: string;
  expiresAtMs: number;
}

interface TransitionRow {
  id: string;
  internal_message_id: string;
  provider_message_id: string | null;
  instance_id: string;
  recipient: string;
  timestamp: string;
  event_received: string;
  previous_state: MessageState | null;
  new_state: MessageState;
  failure_reason: string | null;
  created_at: string;
}

function mapTransitionRow(row: TransitionRow): MessageStateTransitionDTO {
  return {
    id: row.id,
    internalMessageId: row.internal_message_id,
    providerMessageId: row.provider_message_id,
    instanceId: row.instance_id,
    recipient: row.recipient,
    timestamp: row.timestamp,
    eventReceived: row.event_received,
    previousState: row.previous_state,
    newState: row.new_state,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
  };
}

export function canTransitionMessageState(fromState: MessageState, toState: MessageState): boolean {
  return ALLOWED_TRANSITIONS[fromState].includes(toState);
}

export class MessageStateMachine {
  private readonly db: AppDatabase;
  private readonly earlyReceipts = new Map<string, BufferedReceipt[]>();

  constructor(db: AppDatabase) {
    this.db = db;
  }

  recordInitialQueued(input: {
    internalMessageId: string;
    instanceId: string;
    recipient: string;
    timestamp?: string;
  }): MessageStateTransitionDTO {
    const now = input.timestamp ?? new Date().toISOString();
    const id = `mst_${crypto.randomUUID()}`;
    this.db
      .prepare(
        `INSERT INTO message_state_transitions
         (id, internal_message_id, provider_message_id, instance_id, recipient, timestamp, event_received, previous_state, new_state, failure_reason, created_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'message.queued', NULL, 'queued', NULL, ?)`
      )
      .run(id, input.internalMessageId, input.instanceId, input.recipient, now, now);

    const row = this.db
      .prepare('SELECT * FROM message_state_transitions WHERE id = ?')
      .get(id) as TransitionRow;
    return mapTransitionRow(row);
  }

  transitionByInternalId(input: {
    internalMessageId: string;
    nextState: MessageState;
    eventReceived: string;
    providerMessageId?: string | null;
    rawStatusCode?: number | null;
    failureReason?: string | null;
    timestamp?: string;
  }): { transitioned: boolean; transition: MessageStateTransitionDTO | null; messageState: MessageState | null } {
    const now = input.timestamp ?? new Date().toISOString();

    const result = this.db.transaction(() => {
      const msg = this.db
        .prepare('SELECT id, instance_id, remote_jid, provider_message_id, state FROM messages WHERE id = ?')
        .get(input.internalMessageId) as
        | {
            id: string;
            instance_id: string;
            remote_jid: string;
            provider_message_id: string | null;
            state: MessageState;
          }
        | undefined;

      if (!msg) {
        return { transitioned: false, transition: null, messageState: null };
      }

      if (msg.state === input.nextState) {
        return { transitioned: false, transition: null, messageState: msg.state };
      }

      if (!canTransitionMessageState(msg.state, input.nextState)) {
        return { transitioned: false, transition: null, messageState: msg.state };
      }

      const nextProviderId = input.providerMessageId ?? msg.provider_message_id;

      this.db
        .prepare(
          `UPDATE messages
           SET state = ?,
               provider_message_id = COALESCE(?, provider_message_id),
               raw_status_code = COALESCE(?, raw_status_code),
               failure_reason = COALESCE(?, failure_reason),
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.nextState,
          input.providerMessageId ?? null,
          input.rawStatusCode ?? null,
          input.failureReason ?? null,
          now,
          msg.id
        );

      const transitionId = `mst_${crypto.randomUUID()}`;
      this.db
        .prepare(
          `INSERT INTO message_state_transitions
           (id, internal_message_id, provider_message_id, instance_id, recipient, timestamp, event_received, previous_state, new_state, failure_reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          transitionId,
          msg.id,
          nextProviderId,
          msg.instance_id,
          msg.remote_jid,
          now,
          input.eventReceived,
          msg.state,
          input.nextState,
          input.failureReason ?? null,
          now
        );

      const row = this.db
        .prepare('SELECT * FROM message_state_transitions WHERE id = ?')
        .get(transitionId) as TransitionRow;

      return {
        transitioned: true,
        transition: mapTransitionRow(row),
        messageState: input.nextState,
      };
    })();

    return result;
  }

  applyProviderReceipt(input: {
    instanceId: string;
    providerMessageId: string;
    nextState: Extract<MessageState, 'sent' | 'delivered' | 'read' | 'failed'>;
    eventReceived: string;
    rawStatusCode?: number | null;
    failureReason?: string | null;
    timestamp?: string;
  }): {
    matched: boolean;
    buffered: boolean;
    transitions: MessageStateTransitionDTO[];
    internalMessageId: string | null;
  } {
    const row = this.db
      .prepare(
        `SELECT id, state FROM messages
         WHERE instance_id = ? AND provider_message_id = ?
         LIMIT 1`
      )
      .get(input.instanceId, input.providerMessageId) as { id: string; state: MessageState } | undefined;

    if (!row) {
      const key = `${input.instanceId}:${input.providerMessageId}`;
      const list = this.earlyReceipts.get(key) ?? [];
      list.push({
        state: input.nextState,
        eventReceived: input.eventReceived,
        rawStatusCode: input.rawStatusCode ?? null,
        failureReason: input.failureReason ?? null,
        receivedAt: input.timestamp ?? new Date().toISOString(),
        expiresAtMs: Date.now() + 60_000,
      });
      this.earlyReceipts.set(key, list);
      this.pruneEarlyReceipts();
      return {
        matched: false,
        buffered: true,
        transitions: [],
        internalMessageId: null,
      };
    }

    const transitions = this.advanceAlongChain(row.id, input);
    return {
      matched: true,
      buffered: false,
      transitions,
      internalMessageId: row.id,
    };
  }

  flushEarlyReceiptsForMessage(
    instanceId: string,
    internalMessageId: string,
    providerMessageId: string
  ): MessageStateTransitionDTO[] {
    const key = `${instanceId}:${providerMessageId}`;
    const buffered = this.earlyReceipts.get(key);
    if (!buffered || buffered.length === 0) return [];
    this.earlyReceipts.delete(key);

    buffered.sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state]);
    const collected: MessageStateTransitionDTO[] = [];

    for (const item of buffered) {
      const result = this.advanceAlongChain(internalMessageId, {
        instanceId,
        providerMessageId,
        nextState: item.state,
        eventReceived: `${item.eventReceived} (buffered)`,
        rawStatusCode: item.rawStatusCode,
        failureReason: item.failureReason,
        timestamp: item.receivedAt,
      });
      collected.push(...result);
    }

    return collected;
  }

  listTransitionsForMessage(internalMessageId: string): MessageStateTransitionDTO[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM message_state_transitions
         WHERE internal_message_id = ?
         ORDER BY created_at ASC`
      )
      .all(internalMessageId) as TransitionRow[];
    return rows.map(mapTransitionRow);
  }

  listRecentTransitions(instanceIds: string[], limit = 100): MessageStateTransitionDTO[] {
    if (instanceIds.length === 0) return [];
    const placeholders = instanceIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT * FROM message_state_transitions
         WHERE instance_id IN (${placeholders})
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(...instanceIds, limit) as TransitionRow[];
    return rows.map(mapTransitionRow);
  }

  private advanceAlongChain(
    internalMessageId: string,
    input: {
      instanceId: string;
      providerMessageId: string;
      nextState: Extract<MessageState, 'sent' | 'delivered' | 'read' | 'failed'>;
      eventReceived: string;
      rawStatusCode?: number | null;
      failureReason?: string | null;
      timestamp?: string;
    }
  ): MessageStateTransitionDTO[] {
    const msg = this.db
      .prepare('SELECT state FROM messages WHERE id = ?')
      .get(internalMessageId) as { state: MessageState } | undefined;

    if (!msg) return [];

    // Ignore backward or duplicate transitions
    if (msg.state === 'failed' || msg.state === 'read') return [];
    if (STATE_RANK[input.nextState] <= STATE_RANK[msg.state]) return [];

    const steps: MessageState[] = [];
    if (input.nextState === 'failed') {
      steps.push('failed');
    } else if (msg.state === 'queued') {
      steps.push('sending', input.nextState);
    } else if (msg.state === 'sending' && input.nextState === 'delivered') {
      steps.push('sent', 'delivered');
    } else if (msg.state === 'sending' && input.nextState === 'read') {
      steps.push('sent', 'delivered', 'read');
    } else {
      steps.push(input.nextState);
    }

    const transitions: MessageStateTransitionDTO[] = [];
    for (const step of steps) {
      const res = this.transitionByInternalId({
        internalMessageId,
        nextState: step,
        eventReceived: input.eventReceived,
        providerMessageId: input.providerMessageId,
        rawStatusCode: input.rawStatusCode,
        failureReason: input.failureReason,
        timestamp: input.timestamp,
      });
      if (res.transition) {
        transitions.push(res.transition);
      }
    }

    return transitions;
  }

  private pruneEarlyReceipts(): void {
    const now = Date.now();
    for (const [key, list] of this.earlyReceipts.entries()) {
      const alive = list.filter((item) => item.expiresAtMs > now);
      if (alive.length === 0) {
        this.earlyReceipts.delete(key);
      } else {
        this.earlyReceipts.set(key, alive);
      }
    }
  }
}

export function mapBaileysStatusToMessageState(
  statusCode: number | null | undefined
): Extract<MessageState, 'sent' | 'delivered' | 'read' | 'failed'> | null {
  if (statusCode === undefined || statusCode === null) return null;
  // Baileys proto.WebMessageInfo.Status:
  // ERROR = 0, PENDING = 1, SERVER_ACK = 2, DELIVERY_ACK = 3, READ = 4, PLAYED = 5
  if (statusCode === 0) return 'failed';
  if (statusCode === 2) return 'sent';
  if (statusCode === 3) return 'delivered';
  if (statusCode === 4 || statusCode === 5) return 'read';
  return null;
}
