import { proto, type MessageUserReceiptUpdate, type WAMessageUpdate } from '@whiskeysockets/baileys';
import type { ChatMessage, MessageStatus } from '../../types';
import type { RecipientResolver } from './recipient-resolver';
import type { DeliveryReceiptEvent, OutboundMessageRecordStore } from './types';

const STATUS_RANK: Record<MessageStatus, number> = {
  pending: 0,
  sending: 1,
  failed: 1,
  delivery_unknown: 2,
  sent: 3,
  delivered: 4,
  read: 5
};

const MAX_BUFFERED_RECEIPTS = 500;

export function shouldTransitionMessageStatus(
  current: MessageStatus,
  next: MessageStatus
): boolean {
  if (current === next) return false;

  if (next === 'failed') {
    return current === 'pending' || current === 'sending' || current === 'delivery_unknown';
  }

  if (next === 'delivery_unknown') {
    return current === 'pending' || current === 'sending';
  }

  if (current === 'failed') {
    // Allow authentic socket ack/receipt updates if message was somehow delivered despite local error.
    return STATUS_RANK[next] >= STATUS_RANK.sent;
  }

  return STATUS_RANK[next] > STATUS_RANK[current];
}

export function mapBaileysStatusToMessageStatus(
  rawStatus: proto.WebMessageInfo.Status | number | null | undefined
): MessageStatus | null {
  switch (rawStatus) {
    case proto.WebMessageInfo.Status.ERROR:
      return 'failed';
    case proto.WebMessageInfo.Status.PENDING:
      return 'sending';
    case proto.WebMessageInfo.Status.SERVER_ACK:
      return 'sent';
    case proto.WebMessageInfo.Status.DELIVERY_ACK:
      return 'delivered';
    case proto.WebMessageInfo.Status.READ:
    case proto.WebMessageInfo.Status.PLAYED:
      return 'read';
    default:
      return null;
  }
}

interface BufferedReceiptEntry {
  status: MessageStatus;
  remoteJid?: string;
  deliveredAt?: string;
  readAt?: string;
  createdAt: number;
}

export class DeliveryTracker {
  private readonly earlyReceipts = new Map<string, BufferedReceiptEntry>();

  constructor(
    private readonly store: OutboundMessageRecordStore,
    private readonly resolver: RecipientResolver,
    private readonly onReceipt: (event: DeliveryReceiptEvent) => void
  ) {}

  private bufferKey(instanceId: string, providerMessageId: string): string {
    return `${instanceId}::${providerMessageId}`;
  }

  private storeEarlyReceipt(
    instanceId: string,
    providerMessageId: string,
    entry: BufferedReceiptEntry
  ): void {
    const key = this.bufferKey(instanceId, providerMessageId);
    const existing = this.earlyReceipts.get(key);
    if (!existing || shouldTransitionMessageStatus(existing.status, entry.status)) {
      this.earlyReceipts.set(key, {
        status: entry.status,
        remoteJid: entry.remoteJid ?? existing?.remoteJid,
        deliveredAt: entry.deliveredAt ?? existing?.deliveredAt,
        readAt: entry.readAt ?? existing?.readAt,
        createdAt: Date.now()
      });
    }

    if (this.earlyReceipts.size > MAX_BUFFERED_RECEIPTS) {
      const oldestKey = this.earlyReceipts.keys().next().value;
      if (oldestKey) {
        this.earlyReceipts.delete(oldestKey);
      }
    }
  }

  confirmSent(params: {
    instanceId: string;
    messageId: string;
    providerMessageId: string;
    providerJid: string;
  }): ChatMessage | null {
    const key = this.bufferKey(params.instanceId, params.providerMessageId);
    const buffered = this.earlyReceipts.get(key);
    this.earlyReceipts.delete(key);

    let targetStatus: MessageStatus = 'sent';
    let deliveredAt: string | undefined;
    let readAt: string | undefined;

    if (buffered && shouldTransitionMessageStatus('sent', buffered.status)) {
      targetStatus = buffered.status;
      deliveredAt = buffered.deliveredAt;
      readAt = buffered.readAt;
    }

    const updated = this.store.updateMessageById(params.messageId, {
      providerMessageId: params.providerMessageId,
      providerJid: params.providerJid,
      status: targetStatus,
      ...(deliveredAt ? { deliveredAt } : {}),
      ...(readAt ? { readAt } : {})
    });

    if (updated) {
      this.onReceipt({
        instanceId: params.instanceId,
        messageId: updated.id,
        providerMessageId: params.providerMessageId,
        providerJid: params.providerJid,
        status: updated.status,
        deliveredAt: updated.deliveredAt,
        readAt: updated.readAt,
        campaignId: updated.campaignId
      });
    }

    return updated;
  }

  markDeliveryUnknown(params: {
    instanceId: string;
    messageId: string;
    providerJid: string;
    reason: string;
  }): ChatMessage | null {
    const updated = this.store.updateMessageById(params.messageId, {
      status: 'delivery_unknown',
      providerJid: params.providerJid,
      deliveryError: params.reason
    });

    if (updated) {
      this.onReceipt({
        instanceId: params.instanceId,
        messageId: updated.id,
        providerJid: params.providerJid,
        status: updated.status,
        deliveryError: params.reason,
        campaignId: updated.campaignId
      });
    }

    return updated;
  }

  markFailed(params: {
    instanceId: string;
    messageId: string;
    providerJid: string;
    reason: string;
  }): ChatMessage | null {
    const updated = this.store.updateMessageById(params.messageId, {
      status: 'failed',
      providerJid: params.providerJid,
      deliveryError: params.reason
    });

    if (updated) {
      this.onReceipt({
        instanceId: params.instanceId,
        messageId: updated.id,
        providerJid: params.providerJid,
        status: updated.status,
        deliveryError: params.reason,
        campaignId: updated.campaignId
      });
    }

    return updated;
  }

  handleMessageUpdates(instanceId: string, updates: WAMessageUpdate[]): void {
    for (const item of updates) {
      const providerMessageId = item.key?.id;
      if (!providerMessageId) continue;
      if (item.key?.fromMe === false) continue;

      const mappedStatus = mapBaileysStatusToMessageStatus(item.update?.status);
      if (!mappedStatus) continue;

      const now = new Date().toISOString();
      this.applyStatusTransition({
        instanceId,
        providerMessageId,
        remoteJid: item.key.remoteJid ?? undefined,
        nextStatus: mappedStatus,
        deliveredAt: mappedStatus === 'delivered' || mappedStatus === 'read' ? now : undefined,
        readAt: mappedStatus === 'read' ? now : undefined
      });
    }
  }

  handleReceiptUpdates(instanceId: string, receipts: MessageUserReceiptUpdate[]): void {
    for (const item of receipts) {
      const providerMessageId = item.key?.id;
      if (!providerMessageId) continue;

      const receipt = item.receipt;
      const readTs = receipt.readTimestamp ?? receipt.playedTimestamp;
      const deliveryTs = receipt.receiptTimestamp;

      let nextStatus: MessageStatus | null = null;
      if (readTs) {
        nextStatus = 'read';
      } else if (deliveryTs) {
        nextStatus = 'delivered';
      }

      if (!nextStatus) continue;

      const deliveredAt = deliveryTs
        ? new Date(Number(deliveryTs) * 1000).toISOString()
        : nextStatus === 'read'
          ? new Date().toISOString()
          : undefined;
      const readAt = readTs ? new Date(Number(readTs) * 1000).toISOString() : undefined;

      this.applyStatusTransition({
        instanceId,
        providerMessageId,
        remoteJid: item.key.remoteJid ?? undefined,
        nextStatus,
        deliveredAt,
        readAt
      });
    }
  }

  private applyStatusTransition(params: {
    instanceId: string;
    providerMessageId: string;
    remoteJid?: string;
    nextStatus: MessageStatus;
    deliveredAt?: string;
    readAt?: string;
  }): void {
    const alternativeJids = params.remoteJid
      ? this.resolver.getEquivalentJids(params.instanceId, params.remoteJid)
      : undefined;

    const existing = this.store.findMessageByProviderKey({
      instanceId: params.instanceId,
      providerMessageId: params.providerMessageId,
      providerJid: params.remoteJid,
      alternativeJids
    });

    if (!existing) {
      this.storeEarlyReceipt(params.instanceId, params.providerMessageId, {
        status: params.nextStatus,
        remoteJid: params.remoteJid,
        deliveredAt: params.deliveredAt,
        readAt: params.readAt,
        createdAt: Date.now()
      });
      return;
    }

    if (!shouldTransitionMessageStatus(existing.status, params.nextStatus)) {
      return;
    }

    const updates: Partial<ChatMessage> = {
      status: params.nextStatus
    };
    if (params.deliveredAt && !existing.deliveredAt) {
      updates.deliveredAt = params.deliveredAt;
    }
    if (params.readAt && !existing.readAt) {
      updates.readAt = params.readAt;
    }

    const updated = this.store.updateMessageByProviderKey({
      instanceId: params.instanceId,
      providerMessageId: params.providerMessageId,
      providerJid: params.remoteJid,
      alternativeJids,
      updates
    });

    if (updated) {
      this.onReceipt({
        instanceId: params.instanceId,
        messageId: updated.id,
        providerMessageId: params.providerMessageId,
        providerJid: updated.providerJid || params.remoteJid,
        status: updated.status,
        deliveredAt: updated.deliveredAt,
        readAt: updated.readAt,
        campaignId: updated.campaignId
      });
    }
  }
}
