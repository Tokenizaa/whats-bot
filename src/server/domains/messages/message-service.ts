import crypto from 'node:crypto';
import type { WAMessage } from '@whiskeysockets/baileys';
import type { AppDatabase } from '../../storage/database.ts';
import type {
  ConversationDTO,
  MediaFileDTO,
  MessageDTO,
  MessageState,
  MessageStateTransitionDTO,
  MessageType,
} from '../../../shared/contracts.ts';
import { ContactService } from '../contacts/contact-service.ts';
import { normalizeTargetInput } from '../instances/jid-resolver.ts';
import {
  inferMessageTypeFromMime,
  mapMediaRow,
  MediaStorageService,
} from './media-storage.ts';
import {
  mapBaileysStatusToMessageState,
  MessageStateMachine,
} from './state-machine.ts';
import { OperationsLogger } from '../operations/logger.ts';

interface MessageRow {
  id: string;
  instance_id: string;
  conversation_id: string;
  contact_id: string;
  provider_message_id: string | null;
  remote_jid: string;
  direction: 'inbound' | 'outbound';
  message_type: MessageType;
  body: string;
  media_id: string | null;
  state: MessageState;
  failure_reason: string | null;
  raw_status_code: number | null;
  provider_timestamp: string | null;
  created_at: string;
  updated_at: string;
}

interface ConversationQueryRow {
  id: string;
  instance_id: string;
  instance_name: string;
  contact_id: string;
  remote_jid: string;
  contact_name: string;
  contact_phone: string | null;
  pn_jid: string | null;
  lid_jid: string | null;
  last_message_id: string | null;
  last_message_preview: string | null;
  last_message_at: string | null;
  unread_count: number;
  created_at: string;
  updated_at: string;
}

export interface OutboundDispatchResult {
  providerMessageId: string | null;
  remoteJid?: string;
}

export type OutboundSenderFn = (input: {
  instanceId: string;
  remoteJid: string;
  messageType: MessageType;
  body: string;
  media?: { buffer: Buffer; mimeType: string; originalName: string } | null;
}) => Promise<OutboundDispatchResult>;

export interface MessageEventSink {
  onConversationUpdated?: (conversation: ConversationDTO) => void;
  onMessageCreated?: (message: MessageDTO) => void;
  onMessageUpdated?: (message: MessageDTO) => void;
  onMessageTransition?: (transition: MessageStateTransitionDTO) => void;
  onContactUpdated?: (contact: ReturnType<ContactService['upsertFromWhatsApp']>) => void;
}

export class MessageService {
  private readonly db: AppDatabase;
  private readonly contacts: ContactService;
  private readonly mediaStorage: MediaStorageService;
  private readonly stateMachine: MessageStateMachine;
  private readonly logger: OperationsLogger;
  private sink: MessageEventSink = {};

  constructor(deps: {
    db: AppDatabase;
    contacts: ContactService;
    mediaStorage: MediaStorageService;
    stateMachine: MessageStateMachine;
    logger: OperationsLogger;
  }) {
    this.db = deps.db;
    this.contacts = deps.contacts;
    this.mediaStorage = deps.mediaStorage;
    this.stateMachine = deps.stateMachine;
    this.logger = deps.logger;
  }

  setEventSink(sink: MessageEventSink): void {
    this.sink = sink;
  }

  listConversations(instanceIds: string[], search?: string): ConversationDTO[] {
    if (instanceIds.length === 0) return [];
    const placeholders = instanceIds.map(() => '?').join(', ');
    const q = search?.trim() ? `%${search.trim().toLowerCase()}%` : null;

    const baseSql = `
      SELECT c.*,
             i.name AS instance_name,
             ct.display_name AS contact_name,
             ct.phone_number AS contact_phone,
             ct.pn_jid AS pn_jid,
             ct.lid_jid AS lid_jid
      FROM conversations c
      JOIN instances i ON i.id = c.instance_id
      JOIN contacts ct ON ct.id = c.contact_id
      WHERE c.instance_id IN (${placeholders})
    `;

    const rows = (
      q
        ? this.db
            .prepare(
              `${baseSql}
               AND (
                 LOWER(ct.display_name) LIKE ?
                 OR LOWER(COALESCE(ct.phone_number, '')) LIKE ?
                 OR LOWER(c.remote_jid) LIKE ?
                 OR LOWER(COALESCE(c.last_message_preview, '')) LIKE ?
               )
               ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`
            )
            .all(...instanceIds, q, q, q, q)
        : this.db
            .prepare(`${baseSql} ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`)
            .all(...instanceIds)
    ) as ConversationQueryRow[];

    return rows.map((row) => ({
      id: row.id,
      instanceId: row.instance_id,
      instanceName: row.instance_name,
      contactId: row.contact_id,
      remoteJid: row.remote_jid,
      contactName: row.contact_name,
      contactPhone: row.contact_phone,
      pnJid: row.pn_jid,
      lidJid: row.lid_jid,
      lastMessageId: row.last_message_id,
      lastMessagePreview: row.last_message_preview,
      lastMessageAt: row.last_message_at,
      unreadCount: row.unread_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  getConversationById(conversationId: string): ConversationDTO | null {
    const row = this.db
      .prepare(
        `SELECT c.*,
                i.name AS instance_name,
                ct.display_name AS contact_name,
                ct.phone_number AS contact_phone,
                ct.pn_jid AS pn_jid,
                ct.lid_jid AS lid_jid
         FROM conversations c
         JOIN instances i ON i.id = c.instance_id
         JOIN contacts ct ON ct.id = c.contact_id
         WHERE c.id = ?`
      )
      .get(conversationId) as ConversationQueryRow | undefined;

    if (!row) return null;
    return {
      id: row.id,
      instanceId: row.instance_id,
      instanceName: row.instance_name,
      contactId: row.contact_id,
      remoteJid: row.remote_jid,
      contactName: row.contact_name,
      contactPhone: row.contact_phone,
      pnJid: row.pn_jid,
      lidJid: row.lid_jid,
      lastMessageId: row.last_message_id,
      lastMessagePreview: row.last_message_preview,
      lastMessageAt: row.last_message_at,
      unreadCount: row.unread_count,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  ensureConversation(input: {
    instanceId: string;
    target: string;
    altJid?: string | null;
    displayName?: string | null;
  }): ConversationDTO {
    const parsed = normalizeTargetInput(input.target);
    const contact = this.contacts.upsertFromWhatsApp({
      instanceId: input.instanceId,
      primaryJid: parsed.normalizedJid,
      altJid: input.altJid ?? null,
      displayName: input.displayName,
    });
    this.sink.onContactUpdated?.(contact);

    const existing = this.db
      .prepare('SELECT id FROM conversations WHERE instance_id = ? AND contact_id = ?')
      .get(input.instanceId, contact.id) as { id: string } | undefined;

    if (existing) {
      return this.getConversationById(existing.id)!;
    }

    const id = `cnv_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO conversations (id, instance_id, contact_id, remote_jid, unread_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`
      )
      .run(id, input.instanceId, contact.id, contact.canonicalJid, now, now);

    const created = this.getConversationById(id)!;
    this.sink.onConversationUpdated?.(created);
    return created;
  }

  markConversationRead(conversationId: string): ConversationDTO | null {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE conversations SET unread_count = 0, updated_at = ? WHERE id = ?')
      .run(now, conversationId);
    const updated = this.getConversationById(conversationId);
    if (updated) {
      this.sink.onConversationUpdated?.(updated);
    }
    return updated;
  }

  listMessages(conversationId: string, limit = 200): MessageDTO[] {
    const safeLimit = Math.min(Math.max(limit, 1), 1000);
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE conversation_id = ?
         ORDER BY created_at ASC
         LIMIT ?`
      )
      .all(conversationId, safeLimit) as MessageRow[];

    return rows.map((row) => this.hydrateMessageRow(row));
  }

  getMessageById(messageId: string): MessageDTO | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId) as MessageRow | undefined;
    return row ? this.hydrateMessageRow(row) : null;
  }

  getMessageTransitions(messageId: string): MessageStateTransitionDTO[] {
    return this.stateMachine.listTransitionsForMessage(messageId);
  }

  /**
   * Sends an outbound message through Baileys following strict state transitions:
   * queued -> sending -> sent (or failed). NEVER fabricates delivered or read.
   */
  async sendOutbound(
    input: {
      instanceId: string;
      target: string;
      body: string;
      mediaId?: string | null;
      conversationId?: string;
    },
    dispatchFn: OutboundSenderFn
  ): Promise<MessageDTO> {
    const bodyText = input.body.trim();
    if (!bodyText && !input.mediaId) {
      throw new Error('Mensagem de texto ou anexo é obrigatório.');
    }

    let mediaRecord: { meta: MediaFileDTO; buffer: Buffer } | null = null;
    let messageType: MessageType = 'text';

    if (input.mediaId) {
      mediaRecord = this.mediaStorage.readMediaBytes(input.mediaId);
      if (!mediaRecord || mediaRecord.meta.instanceId !== input.instanceId) {
        throw new Error('Arquivo de mídia não encontrado para esta instância.');
      }
      messageType = inferMessageTypeFromMime(mediaRecord.meta.mimeType);
    }

    const conversation = input.conversationId
      ? this.getConversationById(input.conversationId)
      : this.ensureConversation({ instanceId: input.instanceId, target: input.target });

    if (!conversation || conversation.instanceId !== input.instanceId) {
      throw new Error('Conversa inválida para a instância selecionada.');
    }

    const contact = this.contacts.getContactById(conversation.contactId);
    const preferredSendJid = contact?.pnJid ?? contact?.lidJid ?? conversation.remoteJid;

    const internalMessageId = `msg_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const preview =
      bodyText ||
      (mediaRecord ? `[${messageType.toUpperCase()}] ${mediaRecord.meta.originalName}` : '');

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages
           (id, instance_id, conversation_id, contact_id, provider_message_id, remote_jid, direction, message_type, body, media_id, state, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, 'outbound', ?, ?, ?, 'queued', ?, ?)`
        )
        .run(
          internalMessageId,
          input.instanceId,
          conversation.id,
          conversation.contactId,
          preferredSendJid,
          messageType,
          bodyText,
          mediaRecord?.meta.id ?? null,
          now,
          now
        );

      if (mediaRecord) {
        this.mediaStorage.attachMessage(mediaRecord.meta.id, internalMessageId);
      }

      this.db
        .prepare(
          `UPDATE conversations
           SET last_message_id = ?, last_message_preview = ?, last_message_at = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(internalMessageId, preview.slice(0, 140), now, now, conversation.id);
    })();

    const initialTransition = this.stateMachine.recordInitialQueued({
      internalMessageId,
      instanceId: input.instanceId,
      recipient: preferredSendJid,
      timestamp: now,
    });
    this.sink.onMessageTransition?.(initialTransition);

    const queuedMsg = this.getMessageById(internalMessageId)!;
    this.sink.onMessageCreated?.(queuedMsg);
    const refreshedConv = this.getConversationById(conversation.id);
    if (refreshedConv) this.sink.onConversationUpdated?.(refreshedConv);

    const sendingRes = this.stateMachine.transitionByInternalId({
      internalMessageId,
      nextState: 'sending',
      eventReceived: 'provider.dispatch_started',
    });
    if (sendingRes.transition) {
      this.sink.onMessageTransition?.(sendingRes.transition);
      this.sink.onMessageUpdated?.(this.getMessageById(internalMessageId)!);
    }

    try {
      const dispatchResult = await dispatchFn({
        instanceId: input.instanceId,
        remoteJid: preferredSendJid,
        messageType,
        body: bodyText,
        media: mediaRecord
          ? {
              buffer: mediaRecord.buffer,
              mimeType: mediaRecord.meta.mimeType,
              originalName: mediaRecord.meta.originalName,
            }
          : null,
      });

      if (!dispatchResult.providerMessageId) {
        throw new Error('Provedor WhatsApp não retornou ID da mensagem enviada.');
      }

      const sentRes = this.stateMachine.transitionByInternalId({
        internalMessageId,
        nextState: 'sent',
        eventReceived: 'provider.send_accepted',
        providerMessageId: dispatchResult.providerMessageId,
        rawStatusCode: 2,
      });
      if (sentRes.transition) {
        this.sink.onMessageTransition?.(sentRes.transition);
      }

      // Apply any early receipt notifications that raced ahead of DB write
      const flushed = this.stateMachine.flushEarlyReceiptsForMessage(
        input.instanceId,
        internalMessageId,
        dispatchResult.providerMessageId
      );
      for (const tr of flushed) {
        this.sink.onMessageTransition?.(tr);
      }

      const finalMsg = this.getMessageById(internalMessageId)!;
      this.sink.onMessageUpdated?.(finalMsg);
      return finalMsg;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const failedRes = this.stateMachine.transitionByInternalId({
        internalMessageId,
        nextState: 'failed',
        eventReceived: 'provider.send_failed',
        failureReason: reason,
      });
      if (failedRes.transition) {
        this.sink.onMessageTransition?.(failedRes.transition);
      }

      this.logger.error('messages', 'Falha ao enviar mensagem', {
        instanceId: input.instanceId,
        context: { internalMessageId, recipient: preferredSendJid, reason },
      });

      const failedMsg = this.getMessageById(internalMessageId)!;
      this.sink.onMessageUpdated?.(failedMsg);
      return failedMsg;
    }
  }

  /**
   * Processes an incoming or synced WAMessage from Baileys `messages.upsert`.
   */
  recordProviderMessage(input: {
    instanceId: string;
    waMessage: WAMessage;
    downloadedMedia?: { buffer: Buffer; mimeType: string; originalName: string } | null;
  }): MessageDTO | null {
    const key = input.waMessage.key;
    const remoteJid = key.remoteJid;
    if (!remoteJid || remoteJid === 'status@broadcast') {
      return null;
    }

    const providerMessageId = key.id ?? null;
    if (providerMessageId) {
      const duplicate = this.db
        .prepare(
          `SELECT id FROM messages
           WHERE instance_id = ? AND provider_message_id = ?
           LIMIT 1`
        )
        .get(input.instanceId, providerMessageId) as { id: string } | undefined;

      if (duplicate) {
        return this.getMessageById(duplicate.id);
      }
    }

    const altJid = key.remoteJidAlt ?? null;
    const direction: 'inbound' | 'outbound' = key.fromMe ? 'outbound' : 'inbound';
    const extracted = extractContentFromWAMessage(input.waMessage);

    // Baileys can emit our own message before sendMessage() resolves. Reconcile
    // that echo with the already-created pending row instead of inserting a
    // second visible message with the same provider ID.
    if (direction === 'outbound' && providerMessageId) {
      const pending = this.db
        .prepare(
          `SELECT id, state FROM messages
           WHERE instance_id = ?
             AND direction = 'outbound'
             AND provider_message_id IS NULL
             AND state IN ('queued', 'sending')
             AND remote_jid IN (?, ?)
             AND message_type = ?
             AND body = ?
             AND created_at >= ?
           ORDER BY created_at DESC, id DESC
           LIMIT 1`
        )
        .get(
          input.instanceId,
          remoteJid,
          altJid ?? remoteJid,
          input.downloadedMedia
            ? inferMessageTypeFromMime(input.downloadedMedia.mimeType)
            : extracted.messageType,
          extracted.body,
          new Date(Date.now() - 120_000).toISOString()
        ) as { id: string; state: MessageState } | undefined;

      if (pending) {
        if (pending.state === 'queued') {
          const started = this.stateMachine.transitionByInternalId({
            internalMessageId: pending.id,
            nextState: 'sending',
            eventReceived: 'messages.upsert.outbound_echo',
          });
          if (started.transition) this.sink.onMessageTransition?.(started.transition);
        }

        const accepted = this.stateMachine.transitionByInternalId({
          internalMessageId: pending.id,
          nextState: 'sent',
          eventReceived: 'messages.upsert.outbound_echo',
          providerMessageId,
          rawStatusCode: input.waMessage.status ?? 2,
        });
        if (accepted.transition) this.sink.onMessageTransition?.(accepted.transition);

        const earlyReceipts = this.stateMachine.flushEarlyReceiptsForMessage(
          input.instanceId,
          pending.id,
          providerMessageId
        );
        for (const transition of earlyReceipts) {
          this.sink.onMessageTransition?.(transition);
        }

        const reconciled = this.getMessageById(pending.id);
        if (reconciled) this.sink.onMessageUpdated?.(reconciled);
        return reconciled;
      }
    }

    // Do not silently discard an actual WhatsApp event just because media
    // download failed or the message has no text caption.
    const storedBody =
      extracted.body ||
      (!input.downloadedMedia && input.waMessage.message
        ? '[Conteúdo recebido sem texto ou anexo recuperável]'
        : '');
    if (!storedBody && !input.downloadedMedia) {
      return null;
    }

    const contact = this.contacts.upsertFromWhatsApp({
      instanceId: input.instanceId,
      primaryJid: remoteJid,
      altJid,
      displayName: !key.fromMe ? input.waMessage.pushName ?? null : null,
    });
    this.sink.onContactUpdated?.(contact);

    const conversation = this.ensureConversation({
      instanceId: input.instanceId,
      target: contact.canonicalJid,
      altJid,
      displayName: contact.displayName,
    });

    const internalMessageId = `msg_${crypto.randomUUID()}`;
    let mediaId: string | null = null;
    if (input.downloadedMedia) {
      try {
        const saved = this.mediaStorage.saveBuffer({
          instanceId: input.instanceId,
          buffer: input.downloadedMedia.buffer,
          originalName: input.downloadedMedia.originalName,
          mimeType: input.downloadedMedia.mimeType,
          messageId: internalMessageId,
        });
        mediaId = saved.id;
      } catch (err) {
        this.logger.warn('messages', 'Falha ao gravar mídia recebida', {
          instanceId: input.instanceId,
          context: { error: err instanceof Error ? err.message : String(err) },
        });
      }
    }

    const msgType: MessageType = input.downloadedMedia
      ? inferMessageTypeFromMime(input.downloadedMedia.mimeType)
      : extracted.messageType;

    const now = new Date().toISOString();
    const rawTs = input.waMessage.messageTimestamp;
    const providerTimestamp =
      typeof rawTs === 'number'
        ? new Date(rawTs * 1000).toISOString()
        : rawTs && typeof (rawTs as { toNumber?: () => number }).toNumber === 'function'
          ? new Date((rawTs as { toNumber: () => number }).toNumber() * 1000).toISOString()
          : now;

    const mappedStatus =
      direction === 'inbound'
        ? 'delivered'
        : mapBaileysStatusToMessageState(input.waMessage.status ?? null) ?? 'sent';

    const preview =
      storedBody ||
      (input.downloadedMedia ? `[${msgType.toUpperCase()}] ${input.downloadedMedia.originalName}` : '');

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages
           (id, instance_id, conversation_id, contact_id, provider_message_id, remote_jid, direction, message_type, body, media_id, state, raw_status_code, provider_timestamp, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          internalMessageId,
          input.instanceId,
          conversation.id,
          contact.id,
          providerMessageId,
          contact.canonicalJid,
          direction,
          msgType,
          storedBody,
          mediaId,
          mappedStatus,
          input.waMessage.status ?? null,
          providerTimestamp,
          now,
          now
        );

      const unreadIncrement = direction === 'inbound' ? 1 : 0;
      this.db
        .prepare(
          `UPDATE conversations
           SET last_message_id = ?,
               last_message_preview = ?,
               last_message_at = ?,
               unread_count = unread_count + ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(internalMessageId, preview.slice(0, 140), providerTimestamp, unreadIncrement, now, conversation.id);

      const transitionId = `mst_${crypto.randomUUID()}`;
      this.db
        .prepare(
          `INSERT INTO message_state_transitions
           (id, internal_message_id, provider_message_id, instance_id, recipient, timestamp, event_received, previous_state, new_state, failure_reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)`
        )
        .run(
          transitionId,
          internalMessageId,
          providerMessageId,
          input.instanceId,
          contact.canonicalJid,
          providerTimestamp,
          direction === 'inbound' ? 'messages.upsert.inbound' : 'messages.upsert.outbound_sync',
          mappedStatus,
          now
        );
    })();

    const created = this.getMessageById(internalMessageId)!;
    this.sink.onMessageCreated?.(created);
    const updatedConv = this.getConversationById(conversation.id);
    if (updatedConv) this.sink.onConversationUpdated?.(updatedConv);
    return created;
  }

  /**
   * Handles Baileys `messages.update` (ACK / DELIVERY_ACK / READ / PLAYED / ERROR).
   */
  handleMessageStatusUpdate(input: {
    instanceId: string;
    providerMessageId: string;
    statusCode: number | null | undefined;
    eventReceived: string;
  }): void {
    const nextState = mapBaileysStatusToMessageState(input.statusCode);
    if (!nextState) return;

    const result = this.stateMachine.applyProviderReceipt({
      instanceId: input.instanceId,
      providerMessageId: input.providerMessageId,
      nextState,
      eventReceived: input.eventReceived,
      rawStatusCode: input.statusCode ?? null,
    });

    for (const tr of result.transitions) {
      this.sink.onMessageTransition?.(tr);
    }
    if (result.internalMessageId && result.transitions.length > 0) {
      const updated = this.getMessageById(result.internalMessageId);
      if (updated) this.sink.onMessageUpdated?.(updated);
    }
  }

  private hydrateMessageRow(row: MessageRow): MessageDTO {
    let media: MediaFileDTO | null = null;
    if (row.media_id) {
      const mediaRow = this.db
        .prepare('SELECT * FROM media_files WHERE id = ?')
        .get(row.media_id) as Parameters<typeof mapMediaRow>[0] | undefined;
      if (mediaRow) {
        media = mapMediaRow(mediaRow);
      }
    }

    return {
      id: row.id,
      instanceId: row.instance_id,
      conversationId: row.conversation_id,
      contactId: row.contact_id,
      providerMessageId: row.provider_message_id,
      remoteJid: row.remote_jid,
      direction: row.direction,
      messageType: row.message_type,
      body: row.body,
      mediaId: row.media_id,
      media,
      state: row.state,
      failureReason: row.failure_reason,
      rawStatusCode: row.raw_status_code,
      providerTimestamp: row.provider_timestamp,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

export function extractContentFromWAMessage(msg: WAMessage): {
  messageType: MessageType;
  body: string;
} {
  const m = msg.message;
  if (!m) {
    return { messageType: 'text', body: '' };
  }

  const inner =
    m.ephemeralMessage?.message ??
    m.viewOnceMessage?.message ??
    m.viewOnceMessageV2?.message ??
    m;

  if (inner.conversation) {
    return { messageType: 'text', body: inner.conversation };
  }
  if (inner.extendedTextMessage?.text) {
    return { messageType: 'text', body: inner.extendedTextMessage.text };
  }
  if (inner.imageMessage) {
    return { messageType: 'image', body: inner.imageMessage.caption ?? '' };
  }
  if (inner.videoMessage) {
    return { messageType: 'video', body: inner.videoMessage.caption ?? '' };
  }
  if (inner.audioMessage) {
    return { messageType: 'audio', body: '' };
  }
  if (inner.documentMessage) {
    return {
      messageType: 'document',
      body: inner.documentMessage.caption ?? inner.documentMessage.fileName ?? '',
    };
  }
  return { messageType: 'text', body: '' };
}
