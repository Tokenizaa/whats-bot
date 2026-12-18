import type { ChatMessage } from '../../types';
import type { ConnectionManager } from './connection-manager';
import type { DeliveryTracker } from './delivery-tracker';
import type { MediaService } from './media-service';
import type { WhatsAppObservability } from './observability';
import type { RecipientResolver } from './recipient-resolver';
import type { SessionManager } from './session-manager';
import type {
  OutboundMessageRecordStore,
  WhatsAppOutboundMessageInput
} from './types';

export class InstanceNotConnectedError extends Error {
  public readonly code = 'WHATSAPP_INSTANCE_NOT_CONNECTED';
  constructor(instanceId: string, status: string) {
    super(`Instância WhatsApp (${instanceId}) não conectada (estado atual: ${status}).`);
    this.name = 'InstanceNotConnectedError';
  }
}

function isAmbiguousTransportError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('connection closed') ||
    msg.includes('socket closed') ||
    msg.includes('stream errored') ||
    msg.includes('broken pipe') ||
    msg.includes('econnreset')
  );
}

export class MessageService {
  constructor(
    private readonly connectionManager: ConnectionManager,
    private readonly sessionManager: SessionManager,
    private readonly recipientResolver: RecipientResolver,
    private readonly mediaService: MediaService,
    private readonly deliveryTracker: DeliveryTracker,
    private readonly outboundStore: OutboundMessageRecordStore,
    private readonly observability: WhatsAppObservability
  ) {}

  async sendMessage(input: WhatsAppOutboundMessageInput): Promise<ChatMessage> {
    const state = this.connectionManager.getState(input.instanceId);
    const owner = this.sessionManager.getOwner(input.instanceId);

    if (state.status !== 'connected' || !owner) {
      throw new InstanceNotConnectedError(input.instanceId, state.status);
    }

    const resolvedTarget = this.recipientResolver.resolveOutboundTarget(input.to);
    const contentPayload = await this.mediaService.buildOutboundContent({
      type: input.type,
      text: input.text,
      mediaUrl: input.mediaUrl,
      fileName: input.fileName,
      interactiveData: input.interactiveData,
      productData: input.productData
    });

    const localMessageId =
      input.localMessageId ||
      `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

    const displayContent =
      input.text ||
      input.interactiveData?.header ||
      (input.productData ? `Produto: ${input.productData.title}` : `[${input.type}]`);

    await this.outboundStore.createPendingMessage({
      id: localMessageId,
      instanceId: input.instanceId,
      to: input.to,
      providerJid: resolvedTarget.jid,
      type: input.type,
      content: displayContent,
      mediaUrl: input.mediaUrl,
      fileName: input.fileName,
      interactiveData: input.interactiveData,
      productData: input.productData,
      campaignId: input.campaignId
    });

    await this.deliveryTracker.markSending(localMessageId);

    // Re-check socket ownership right before wire dispatch
    if (!this.sessionManager.isCurrentOwner(input.instanceId, owner.attemptId)) {
      const failed = await this.deliveryTracker.markPreSendFailed({
        localMessageId,
        instanceId: input.instanceId,
        providerJid: resolvedTarget.jid,
        error: 'Conexão encerrada antes do envio.',
        campaignId: input.campaignId
      });
      throw new Error(failed?.deliveryError || 'Conexão encerrada antes do envio.');
    }

    let dispatched = false;
    try {
      dispatched = true;
      const waResult = await owner.socket.sendMessage(resolvedTarget.jid, contentPayload);
      const providerMessageId = waResult?.key?.id;
      const providerJid = waResult?.key?.remoteJid || resolvedTarget.jid;

      if (!providerMessageId) {
        const errorMsg = 'Socket Baileys retornou resposta sem chave de mensagem (key.id).';
        await this.deliveryTracker.markDeliveryUnknown({
          localMessageId,
          instanceId: input.instanceId,
          providerJid,
          error: errorMsg,
          campaignId: input.campaignId
        });
        throw new Error(errorMsg);
      }

      const confirmed = await this.deliveryTracker.confirmSent({
        localMessageId,
        instanceId: input.instanceId,
        providerMessageId,
        providerJid,
        rawMessage: waResult.message || undefined,
        campaignId: input.campaignId
      });

      this.observability.log(
        'info',
        'messaging',
        `Mensagem aceita pelo servidor WhatsApp (${providerMessageId})`,
        input.instanceId,
        { localMessageId, providerJid, type: input.type }
      );

      if (!confirmed) {
        throw new Error('Falha ao atualizar registro local após envio.');
      }
      return confirmed;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);

      if (dispatched && isAmbiguousTransportError(err)) {
        await this.deliveryTracker.markDeliveryUnknown({
          localMessageId,
          instanceId: input.instanceId,
          providerJid: resolvedTarget.jid,
          error: `Estado incerto após tentativa de envio (sem retry automático): ${message}`,
          campaignId: input.campaignId
        });
        this.observability.log(
          'warn',
          'messaging',
          `Envio com confirmação incerta (delivery_unknown): ${message}`,
          input.instanceId,
          { localMessageId, providerJid: resolvedTarget.jid }
        );
      } else if (!(err instanceof Error && err.message.includes('sem chave de mensagem'))) {
        await this.deliveryTracker.markPreSendFailed({
          localMessageId,
          instanceId: input.instanceId,
          providerJid: resolvedTarget.jid,
          error: message,
          campaignId: input.campaignId
        });
        this.observability.log(
          'error',
          'messaging',
          `Falha ao enviar mensagem: ${message}`,
          input.instanceId,
          { localMessageId, providerJid: resolvedTarget.jid }
        );
      }

      throw err;
    }
  }
}
