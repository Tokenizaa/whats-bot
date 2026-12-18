import type { BaileysEventMap } from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import type { InstanceAuthHandle } from './auth-storage';
import type { DeliveryTracker } from './delivery-tracker';
import type { MediaService } from './media-service';
import type { WhatsAppObservability } from './observability';
import { isIgnoredWhatsAppJid, type RecipientResolver } from './recipient-resolver';
import type { SessionManager } from './session-manager';
import type {
  BaileysSocketAdapter,
  LidMappingEvent,
  PartialConnectionUpdate,
  ProviderMessagePersistence,
  WhatsAppInboundMessageEvent
} from './types';

export interface EventProcessorCallbacks {
  isCurrentAttempt: () => boolean;
  onConnectionUpdate: (update: PartialConnectionUpdate, qrDataUrl?: string) => Promise<void> | void;
  onInboundMessage: (event: WhatsAppInboundMessageEvent) => void;
  onLidMapped: (event: LidMappingEvent) => void;
}

export class EventProcessor {
  constructor(
    private readonly sessionManager: SessionManager,
    private readonly resolver: RecipientResolver,
    private readonly mediaService: MediaService,
    private readonly deliveryTracker: DeliveryTracker,
    private readonly providerMessageStore: ProviderMessagePersistence,
    private readonly observability: WhatsAppObservability
  ) {}

  attach(params: {
    instanceId: string;
    attemptId: number;
    socket: BaileysSocketAdapter;
    authHandle: InstanceAuthHandle;
    callbacks: EventProcessorCallbacks;
  }): () => void {
    const { instanceId, attemptId, socket, authHandle, callbacks } = params;

    return socket.ev.process(async (events: Partial<BaileysEventMap>) => {
      if (!callbacks.isCurrentAttempt() || !this.sessionManager.isCurrentOwner(instanceId, attemptId)) {
        this.observability.info('Evento ignorado de tentativa obsoleta', instanceId, { attemptId });
        return;
      }

      if (events['creds.update']) {
        Object.assign(authHandle.state.creds, events['creds.update']);
        await authHandle.saveCreds();
      }

      if (events['lid-mapping.update']) {
        const mapped = this.resolver.registerMapping(
          instanceId,
          events['lid-mapping.update'].lid,
          events['lid-mapping.update'].pn
        );
        if (mapped) {
          callbacks.onLidMapped({ instanceId, ...mapped });
        }
      }

      if (events['messaging-history.set']) {
        const history = events['messaging-history.set'];
        for (const mapping of history.lidPnMappings ?? []) {
          const mapped = this.resolver.registerMapping(instanceId, mapping.lid, mapping.pn);
          if (mapped) {
            callbacks.onLidMapped({ instanceId, ...mapped });
          }
        }
        for (const contact of history.contacts ?? []) {
          if (contact.lid && contact.phoneNumber) {
            const mapped = this.resolver.registerMapping(instanceId, contact.lid, contact.phoneNumber);
            if (mapped) {
              callbacks.onLidMapped({ instanceId, ...mapped });
            }
          }
        }
      }

      const contactPatches = [
        ...(events['contacts.upsert'] ?? []),
        ...(events['contacts.update'] ?? [])
      ];
      for (const contact of contactPatches) {
        const lidCandidate = contact.lid || (contact.id?.endsWith('@lid') ? contact.id : undefined);
        const pnCandidate =
          contact.phoneNumber || (contact.id?.endsWith('@s.whatsapp.net') ? contact.id : undefined);
        if (lidCandidate && pnCandidate) {
          const mapped = this.resolver.registerMapping(instanceId, lidCandidate, pnCandidate);
          if (mapped) {
            callbacks.onLidMapped({ instanceId, ...mapped });
          }
        }
      }

      if (events['connection.update']) {
        const update = events['connection.update'];
        if (update.qr || update.connection === 'open') {
          this.sessionManager.markSocketReadyForPairing(instanceId, attemptId);
        }

        let qrDataUrl: string | undefined;
        if (update.qr) {
          try {
            qrDataUrl = await QRCode.toDataURL(update.qr, { width: 320, margin: 2 });
          } catch (err) {
            this.observability.warn('Falha ao renderizar QR Code em Data URL', instanceId, {
              reason: err instanceof Error ? err.message : String(err)
            });
          }
        }

        await callbacks.onConnectionUpdate(update, qrDataUrl);
      }

      if (events['messages.upsert']) {
        const upsert = events['messages.upsert'];
        if (upsert.type === 'notify') {
          for (const msg of upsert.messages) {
            if (!msg.key || msg.key.fromMe) continue;
            if (!msg.key.remoteJid || isIgnoredWhatsAppJid(msg.key.remoteJid)) continue;

            const learned = this.resolver.learnFromMessageKey(instanceId, msg.key);
            for (const pair of learned) {
              callbacks.onLidMapped({ instanceId, ...pair });
            }

            if (msg.key.id && msg.message) {
              try {
                this.providerMessageStore.saveProviderMessage({
                  instanceId,
                  providerMessageId: msg.key.id,
                  remoteJid: msg.key.remoteJid,
                  fromMe: false,
                  rawMessage: msg.message
                });
              } catch (err) {
                this.observability.warn('Falha ao persistir rawMessage inbound', instanceId, {
                  reason: err instanceof Error ? err.message : String(err)
                });
              }
            }

            const identity = this.resolver.resolveInboundIdentity(instanceId, msg.key);
            if (!identity) continue;

            const extracted = this.mediaService.extractInboundPayload(msg);
            if (!extracted) continue;

            const tsSeconds =
              typeof msg.messageTimestamp === 'number'
                ? msg.messageTimestamp
                : msg.messageTimestamp && typeof msg.messageTimestamp === 'object' && 'toNumber' in msg.messageTimestamp
                  ? Number((msg.messageTimestamp as { toNumber(): number }).toNumber())
                  : undefined;

            const timestamp = tsSeconds
              ? new Date(tsSeconds * 1000).toISOString()
              : new Date().toISOString();

            callbacks.onInboundMessage({
              instanceId,
              providerMessageId: msg.key.id ?? undefined,
              chatJid: identity.chatJid,
              senderPhone: identity.senderPhone,
              displayPhone: identity.displayPhone,
              pushName: msg.pushName ?? undefined,
              content: extracted.content,
              type: extracted.type,
              mediaUrl: extracted.mediaUrl,
              fileName: extracted.fileName,
              timestamp,
              rawKey: msg.key
            });
          }
        }
      }

      if (events['messages.update']) {
        this.deliveryTracker.handleMessageUpdates(instanceId, events['messages.update']);
      }

      if (events['message-receipt.update']) {
        this.deliveryTracker.handleReceiptUpdates(instanceId, events['message-receipt.update']);
      }
    });
  }
}
