import {
  WAMessageStatus,
  type MessageUserReceiptUpdate,
  type WAMessageKey,
  type WAMessageUpdate,
  type proto
} from '@whiskeysockets/baileys';
import type { ChatMessage, MessageStatus } from '../../types';
import type { RecipientResolver } from './recipient-resolver';
import type { WhatsAppObservability } from './observability';
import type {
  DeliveryReceiptEvent,
  OutboundMessageRecordStore,
  ProviderMessagePersistence
} from './types';

const STATUS_RANK: Record<MessageStatus, number> = {
  pending: 1,
  sending: 2,
  delivery_unknown: 2.5,
  failed: 2.5,
  sent: 3,
  delivered: 4,
  read: 5
};

interface BufferedReceipt {
  status: MessageStatus;
  providerJid?: string;
  timestamp: string;
  error?: string;
  expiresAt: number;
}

export function mapBaileysStatusToMessageStatus(waStatus: number | null | undefined): MessageStatus | null {
  switch (waStatus) {
    case WAMessageStatus.ERROR:
      return 'failed';
    case WAMessageStatus.PENDING:
      return 'sending';
    case WAMessageStatus.SERVER_ACK:
      return 'sent';
    case WAMessageStatus.DELIVERY_ACK:
      return 'delivered';
    case WAMessageStatus.READ:
    case WAMessageStatus.PLAYED:
      return 'read';
    default:
      return null;
  }
}

export function shouldTransitionMessageStatus(current: MessageStatus, next: MessageStatus): boolean {
  if (current === next) return false;

  if (next === 'failed') {
    return current === 'pending' || current === 'sending' || current === 'delivery_unknown' || current === 'sent';
  }

  if (next === 'delivery_unknown') {
    return current === 'pending' || current === 'sending';
  }

  return STATUS_RANK[next] > STATUS_RANK[current];
}

export class DeliveryTracker {
  private readonly pendingReceipts = new Map<string, BufferedReceipt>();
  private readonly receiptListeners = new Set<(event: DeliveryReceiptEvent) => void>();

  constructor(
    private readonly outboundStore: OutboundMessageRecordStore,
    private readonly providerMessageStore: ProviderMessagePersistence,
    private readonly recipientResolver: RecipientResolver,
    private readonly observability: WhatsAppObservability
  ) {}

  onStatusUpdate(listener: (event: DeliveryReceiptEvent) => void): () => void {
    this.receiptListeners.add(listener);
    return () => this.receiptListeners.delete(listener);
  }

  private emitStatusUpdate(event: DeliveryReceiptEvent): void {
    for (const listener of this.receiptListeners) {
      listener(event);
    }
  }

  private bufferKey(instanceId: string, providerMessageId: string): string {
    return `${instanceId}:${providerMessageId}`;
  }

  private sweepExpiredBuffers(): void {
    const now = Date.now();
    for (const [key, entry] of this.pendingReceipts.entries()) {
      if (entry.expiresAt <= now) {
        this.pendingReceipts.delete(key);
      }
    }
  }

  async markSending(localMessageId: string): Promise<ChatMessage | null> {
    return this.outboundStore.updateMessageById(localMessageId, { status: 'sending' });
  }

  async confirmSent(params: {
    localMessageId: string;
    instanceId: string;
    providerMessageId: string;
    providerJid: string;
    rawMessage?: proto.IMessage | null;
    campaignId?: string;
  }): Promise<ChatMessage | null> {
    const { localMessageId, instanceId, providerMessageId, providerJid, rawMessage, campaignId } = params;

    if (rawMessage) {
      await this.providerMessageStore.saveProviderMessage({
        instanceId,
        providerMessageId,
        remoteJid: providerJid,
        fromMe: true,
        rawMessage
      });
    }

    const updated = await this.outboundStore.updateMessageById(localMessageId, {
      status: 'sent',
      providerMessageId,
      providerJid,
      deliveryError: undefined
    });

    this.observability.metrics.totalMessagesSent++;

    // Replay any early receipt that arrived while sendMessage was still returning
    this.sweepExpiredBuffers();
    const key = this.bufferKey(instanceId, providerMessageId);
    const buffered = this.pendingReceipts.get(key);
    if (buffered) {
      this.pendingReceipts.delete(key);
      if (
        updated &&
        (!buffered.providerJid ||
          !updated.providerJid ||
          this.recipientResolver.areEquivalent(updated.providerJid, buffered.providerJid)) &&
        shouldTransitionMessageStatus(updated.status, buffered.status)
      ) {
        const reconciled = await this.applyStatusToRecord(updated, buffered.status, buffered.timestamp, buffered.error);
        return reconciled;
      }
    }

    this.emitStatusUpdate({
      instanceId,
      localMessageId,
      providerMessageId,
      providerJid,
      status: updated?.status || 'sent',
      timestamp: new Date().toISOString(),
      campaignId: updated?.campaignId || campaignId
    });

    return updated;
  }

  async markPreSendFailed(params: {
    localMessageId: string;
    instanceId: string;
    providerJid: string;
    error: string;
    campaignId?: string;
  }): Promise<ChatMessage | null> {
    const { localMessageId, instanceId, providerJid, error, campaignId } = params;
    this.observability.metrics.totalMessagesFailed++;
    const updated = await this.outboundStore.updateMessageById(localMessageId, {
      status: 'failed',
      providerJid,
      deliveryError: error
    });

    this.emitStatusUpdate({
      instanceId,
      localMessageId,
      providerMessageId: updated?.providerMessageId || '',
      providerJid,
      status: 'failed',
      timestamp: new Date().toISOString(),
      error,
      campaignId: updated?.campaignId || campaignId
    });

    return updated;
  }

  async markDeliveryUnknown(params: {
    localMessageId: string;
    instanceId: string;
    providerJid: string;
    error: string;
    campaignId?: string;
  }): Promise<ChatMessage | null> {
    const { localMessageId, instanceId, providerJid, error, campaignId } = params;
    this.observability.metrics.totalMessagesDeliveryUnknown++;
    const updated = await this.outboundStore.updateMessageById(localMessageId, {
      status: 'delivery_unknown',
      providerJid,
      deliveryError: error
    });

    this.emitStatusUpdate({
      instanceId,
      localMessageId,
      providerMessageId: updated?.providerMessageId || '',
      providerJid,
      status: 'delivery_unknown',
      timestamp: new Date().toISOString(),
      error,
      campaignId: updated?.campaignId || campaignId
    });

    return updated;
  }

  async handleMessagesUpdate(instanceId: string, updates: WAMessageUpdate[]): Promise<void> {
    for (const item of updates) {
      const providerMessageId = item.key?.id;
      if (!providerMessageId) continue;

      const mappedStatus = mapBaileysStatusToMessageStatus(item.update?.status);
      if (!mappedStatus) continue;

      await this.reconcileReceipt({
        instanceId,
        providerMessageId,
        providerJid: item.key?.remoteJid || undefined,
        status: mappedStatus,
        timestamp: new Date().toISOString()
      });
    }
  }

  async handleReceiptUpdates(instanceId: string, updates: MessageUserReceiptUpdate[]): Promise<void> {
    for (const item of updates) {
      const providerMessageId = item.key?.id;
      if (!providerMessageId) continue;

      const receipt = item.receipt;
      let status: MessageStatus | null = null;
      let timestampMs: number | undefined;

      if (receipt.playedTimestamp || receipt.readTimestamp) {
        status = 'read';
        timestampMs = Number(receipt.readTimestamp || receipt.playedTimestamp) * 1000;
      } else if (receipt.receiptTimestamp) {
        status = 'delivered';
        timestampMs = Number(receipt.receiptTimestamp) * 1000;
      }

      if (!status) continue;

      const isoTimestamp =
        timestampMs && Number.isFinite(timestampMs) && timestampMs > 0
          ? new Date(timestampMs).toISOString()
          : new Date().toISOString();

      await this.reconcileReceipt({
        instanceId,
        providerMessageId,
        providerJid: item.key?.remoteJid || receipt.userJid || undefined,
        status,
        timestamp: isoTimestamp
      });
    }
  }

  private async reconcileReceipt(params: {
    instanceId: string;
    providerMessageId: string;
    providerJid?: string;
    status: MessageStatus;
    timestamp: string;
    error?: string;
  }): Promise<void> {
    const { instanceId, providerMessageId, providerJid, status, timestamp, error } = params;
    this.observability.metrics.totalReceiptsProcessed++;

    const equivalentJids = providerJid
      ? this.recipientResolver.getEquivalentJids(providerJid)
      : undefined;

    const record = await this.outboundStore.findMessageByProviderKey({
      instanceId,
      providerMessageId,
      equivalentJids
    });

    if (!record) {
      this.sweepExpiredBuffers();
      const key = this.bufferKey(instanceId, providerMessageId);
      const prev = this.pendingReceipts.get(key);
      if (!prev || STATUS_RANK[status] > STATUS_RANK[prev.status]) {
        this.pendingReceipts.set(key, {
          status,
          providerJid,
          timestamp,
          error,
          expiresAt: Date.now() + 60_000
        });
      }
      return;
    }

    if (!shouldTransitionMessageStatus(record.status, status)) {
      return;
    }

    await this.applyStatusToRecord(record, status, timestamp, error);
  }

  private async applyStatusToRecord(
    record: ChatMessage,
    nextStatus: MessageStatus,
    timestamp: string,
    error?: string
  ): Promise<ChatMessage | null> {
    const updates: Partial<ChatMessage> = { status: nextStatus };
    if (nextStatus === 'delivered' && !record.deliveredAt) {
      updates.deliveredAt = timestamp;
    }
    if (nextStatus === 'read') {
      if (!record.deliveredAt) updates.deliveredAt = timestamp;
      if (!record.readAt) updates.readAt = timestamp;
    }
    if (nextStatus === 'failed' && error) {
      updates.deliveryError = error;
    }

    const updated = await this.outboundStore.updateMessageById(record.id, updates);

    this.emitStatusUpdate({
      instanceId: record.instanceId,
      localMessageId: record.id,
      providerMessageId: record.providerMessageId || '',
      providerJid: record.providerJid,
      status: nextStatus,
      timestamp,
      error,
      campaignId: record.campaignId
    });

    return updated;
  }

  async saveInboundRawMessage(params: {
    instanceId: string;
    providerMessageId: string;
    remoteJid: string;
    fromMe: boolean;
    rawMessage: proto.IMessage;
  }): Promise<void> {
    await this.providerMessageStore.saveProviderMessage(params);
  }

  async getMessage(instanceId: string, key: WAMessageKey): Promise<proto.IMessage | undefined> {
    return this.providerMessageStore.getProviderMessage(instanceId, key);
  }
}
