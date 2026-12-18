import crypto from 'crypto';
import type { ConnectionManager } from './connection-manager';
import type { DeliveryTracker } from './delivery-tracker';
import type { MediaService } from './media-service';
import type { WhatsAppObservability } from './observability';
import type { RecipientResolver } from './recipient-resolver';
import type {
  OutboundMessageRecordStore,
  ProviderMessagePersistence,
  WhatsAppOutboundMessageInput,
  WhatsAppSendResult
} from './types';

export class InstanceNotConnectedError extends Error {
  constructor(instanceId: string, currentStatus: string) {
    super(
      `Instância "${instanceId}" não está conectada ao WhatsApp (estado atual: ${currentStatus}).`
    );
    this.name = 'InstanceNotConnectedError';
  }
}

function isLikelyUncertainTransportError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; name?: unknown; message?: unknown; output?: { statusCode?: unknown } };
  const statusCode = record.output?.statusCode;
  if (statusCode === 408 || statusCode === 428 || statusCode === 503 || statusCode === 504) {
    return true;
  }

  const code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
  if (
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ECONNABORTED' ||
    code === 'UND_ERR_HEADERS_TIMEOUT'
  ) {
    return true;
  }

  const name = typeof record.name === 'string' ? record.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return true;
  }

  const msg = typeof record.message === 'string' ? record.message.toLowerCase() : '';
  return (
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('connection closed') ||
    msg.includes('socket closed') ||
    msg.includes('econnreset')
  );
}

export class MessageService {
  constructor(
    private readonly connectionManager: ConnectionManager,
    private readonly resolver: RecipientResolver,
    private readonly mediaService: MediaService,
    private readonly deliveryTracker: DeliveryTracker,
    private readonly outboundStore: OutboundMessageRecordStore,
    private readonly providerMessageStore: ProviderMessagePersistence,
    private readonly observability: WhatsAppObservability
  ) {}

  async sendMessage(input: WhatsAppOutboundMessageInput): Promise<WhatsAppSendResult> {
    const state = this.connectionManager.getInstanceState(input.instanceId);
    const socket = this.connectionManager.getConnectedSocket(input.instanceId);

    if (!socket || state.status !== 'connected') {
      throw new InstanceNotConnectedError(input.instanceId, state.status);
    }

    const resolved = this.resolver.resolveOutboundTarget(input.instanceId, input.to);
    const messageId = `msg_${crypto.randomUUID()}`;

    const pendingRecord = this.outboundStore.createPendingMessage({
      id: messageId,
      instanceId: input.instanceId,
      to: input.to,
      providerJid: resolved.targetJid,
      type: input.type,
      content:
        input.text?.trim() ||
        input.productData?.title ||
        input.interactiveData?.header ||
        `[${input.type}]`,
      mediaUrl: input.mediaUrl,
      fileName: input.fileName,
      campaignId: input.campaignId,
      interactiveData: input.interactiveData,
      productData: input.productData
    });

    this.outboundStore.updateMessageById(pendingRecord.id, { status: 'sending' });

    let builtPayload;
    try {
      builtPayload = await this.mediaService.buildOutboundContent(input);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const failed = this.deliveryTracker.markFailed({
        instanceId: input.instanceId,
        messageId: pendingRecord.id,
        providerJid: resolved.targetJid,
        reason
      });
      throw Object.assign(new Error(reason), { messageRecord: failed });
    }

    this.outboundStore.updateMessageById(pendingRecord.id, {
      content: builtPayload.summaryText
    });

    let sentResult;
    try {
      // Zero blind retries on sendMessage to avoid duplicate WhatsApp messages on uncertain transport failure.
      sentResult = await socket.sendMessage(resolved.targetJid, builtPayload.baileysContent);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      if (isLikelyUncertainTransportError(err)) {
        const unknown = this.deliveryTracker.markDeliveryUnknown({
          instanceId: input.instanceId,
          messageId: pendingRecord.id,
          providerJid: resolved.targetJid,
          reason
        });
        this.observability.warn(
          'Falha de transporte durante envio; marcado como delivery_unknown sem reenvio automático',
          input.instanceId,
          { messageId: pendingRecord.id, reason }
        );
        throw Object.assign(new Error(reason), { messageRecord: unknown });
      }

      const failed = this.deliveryTracker.markFailed({
        instanceId: input.instanceId,
        messageId: pendingRecord.id,
        providerJid: resolved.targetJid,
        reason
      });
      throw Object.assign(new Error(reason), { messageRecord: failed });
    }

    const providerMessageId = sentResult?.key?.id ?? `wa_${crypto.randomUUID()}`;
    const finalJid = sentResult?.key?.remoteJid || resolved.targetJid;

    if (sentResult?.message) {
      try {
        this.providerMessageStore.saveProviderMessage({
          instanceId: input.instanceId,
          providerMessageId,
          remoteJid: finalJid,
          fromMe: true,
          rawMessage: sentResult.message
        });
      } catch (err) {
        this.observability.warn('Falha ao persistir rawMessage outbound para retry', input.instanceId, {
          reason: err instanceof Error ? err.message : String(err)
        });
      }
    }

    const updated =
      this.deliveryTracker.confirmSent({
        instanceId: input.instanceId,
        messageId: pendingRecord.id,
        providerMessageId,
        providerJid: finalJid
      }) || {
        ...pendingRecord,
        providerMessageId,
        providerJid: finalJid,
        status: 'sent' as const
      };

    return {
      message: updated,
      providerMessageId,
      providerJid: finalJid
    };
  }
}
