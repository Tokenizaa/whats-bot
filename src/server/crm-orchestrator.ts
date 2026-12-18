import crypto from 'crypto';
import type { ChatMessage, Conversation, MessageType, WhatsAppInstance } from '../types';
import { aiService } from './ai-service';
import { db } from './db';
import { validatePublicHttpUrl } from './webhook-security';
import type { EventBus } from './whatsapp/observability';
import type {
  DeliveryReceiptEvent,
  InstanceStateSnapshot,
  IWhatsAppProvider,
  OutboundMessageRecordStore,
  ProviderLogEvent,
  ProviderMessagePersistence,
  WhatsAppInboundMessageEvent
} from './whatsapp/types';

export interface WebhookDeliveryResult {
  webhookId: string;
  url: string;
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  response: string;
}

export class WebhookDispatcher {
  constructor(private readonly database: typeof db = db) {}

  async dispatch(
    eventName: string,
    payload: unknown,
    targetWebhookId?: string
  ): Promise<WebhookDeliveryResult[]> {
    const endpoints = this.database.getWebhooks().filter((wh) =>
      wh.isActive &&
      (!targetWebhookId || wh.id === targetWebhookId) &&
      (wh.events.includes('*') || wh.events.includes(eventName))
    );

    const results: WebhookDeliveryResult[] = [];
    for (const endpoint of endpoints) {
      const started = Date.now();
      let statusCode = 0;
      let responseText = '';
      let ok = false;

      try {
        const validatedUrl = await validatePublicHttpUrl(endpoint.url);
        const body = JSON.stringify({
          event: eventName,
          timestamp: new Date().toISOString(),
          data: payload
        });
        const signature = crypto
          .createHmac('sha256', endpoint.secret)
          .update(body)
          .digest('hex');

        const res = await fetch(validatedUrl.toString(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-WhatsBot-Event': eventName,
            'X-WhatsBot-Signature': `sha256=${signature}`
          },
          body,
          signal: AbortSignal.timeout(10000)
        });

        statusCode = res.status;
        ok = res.ok;
        responseText = (await res.text().catch(() => '')).slice(0, 500);
      } catch (err) {
        statusCode = 0;
        ok = false;
        responseText = err instanceof Error ? err.message : String(err);
      }

      const latencyMs = Date.now() - started;
      this.database.updateWebhook(endpoint.id, {
        lastDeliveryStatus: statusCode,
        lastDeliveryAt: new Date().toISOString(),
        failureCount: ok ? 0 : endpoint.failureCount + 1
      });
      this.database.addWebhookLog({
        webhookId: endpoint.id,
        url: endpoint.url,
        event: eventName,
        statusCode,
        latencyMs,
        payload,
        response: responseText
      });

      results.push({
        webhookId: endpoint.id,
        url: endpoint.url,
        ok,
        statusCode,
        latencyMs,
        response: responseText
      });
    }

    return results;
  }
}

export function createDbOutboundStore(database: typeof db = db): OutboundMessageRecordStore {
  return {
    createPendingMessage: (input) => {
      let conv = database.findConversationByTarget(input.instanceId, input.providerJid) ||
        database.findConversationByTarget(input.instanceId, input.to);

      if (!conv) {
        const displayPhone = input.to.includes('@')
          ? input.to.split('@')[0]
          : input.to.replace(/\D/g, '') || input.to;
        const contact = database.findOrCreateContactByIdentity({
          chatJid: input.providerJid,
          senderPhone: input.providerJid.endsWith('@s.whatsapp.net')
            ? input.providerJid.split('@')[0]
            : undefined,
          displayPhone
        });
        conv = database.createOrGetConversation(input.instanceId, contact);
      }

      return database.addMessage({
        id: input.id,
        conversationId: conv.id,
        instanceId: input.instanceId,
        fromMe: true,
        senderPhone: 'me',
        type: input.type,
        content: input.content,
        mediaUrl: input.mediaUrl,
        fileName: input.fileName,
        status: 'pending',
        providerJid: input.providerJid,
        interactiveData: input.interactiveData,
        productData: input.productData,
        campaignId: input.campaignId
      });
    },
    updateMessageById: (id, updates) => database.updateMessageById(id, updates),
    updateMessageByProviderKey: (params) => database.updateMessageByProviderKey(params),
    findMessageByProviderKey: (params) => database.findMessageByProviderKey(params)
  };
}

export function createDbProviderMessagePersistence(
  database: typeof db = db
): ProviderMessagePersistence {
  return {
    saveProviderMessage: (params) => database.saveProviderMessage(params),
    getProviderMessage: (instanceId, key) => database.getProviderMessage(instanceId, key)
  };
}

export class CrmOrchestrator {
  private readonly webhookDispatcher: WebhookDispatcher;

  constructor(
    private readonly provider: IWhatsAppProvider,
    private readonly eventBus: EventBus,
    private readonly database: typeof db = db
  ) {
    this.webhookDispatcher = new WebhookDispatcher(this.database);
    this.provider.on('instance.state', (snapshot) => this.onInstanceState(snapshot));
    this.provider.on('message.inbound', (inbound) => void this.onInboundMessage(inbound));
    this.provider.on('message.status', (receipt) => this.onMessageStatus(receipt));
    this.provider.on('log', (entry) => this.onProviderLog(entry));
  }

  private onProviderLog(entry: ProviderLogEvent): void {
    this.database.addLog(entry.level, 'baileys', entry.message, entry.details);
  }

  private onInstanceState(snapshot: InstanceStateSnapshot): void {
    const existing = this.database.getInstance(snapshot.instanceId);
    if (!existing) return;

    const patch: Partial<WhatsAppInstance> = {
      status: snapshot.status,
      qrCode: snapshot.qrCode,
      qrExpiresAt: snapshot.qrExpiresAt,
      pairingCode: snapshot.pairingCode,
      pairingMethod: snapshot.pairingMethod,
      failureReason: snapshot.failureReason,
      errorCode: snapshot.errorCode,
      reconnectAttempt: snapshot.reconnectAttempt
    };
    if (snapshot.phone) patch.phone = snapshot.phone;
    if (snapshot.whatsappJid) patch.whatsappJid = snapshot.whatsappJid;
    if (snapshot.profileName) patch.profileName = snapshot.profileName;
    if (snapshot.lastConnectedAt) patch.lastConnectedAt = snapshot.lastConnectedAt;

    const updated = this.database.updateInstance(snapshot.instanceId, patch);
    if (updated) {
      this.eventBus.broadcast('instance.updated', updated);
    }

    if (snapshot.status === 'connected' || snapshot.status === 'logged_out' || snapshot.status === 'error') {
      void this.webhookDispatcher.dispatch(`instance.${snapshot.status}`, {
        instanceId: snapshot.instanceId,
        status: snapshot.status,
        phone: snapshot.phone,
        errorCode: snapshot.errorCode,
        failureReason: snapshot.failureReason
      });
    }
  }

  private onMessageStatus(receipt: DeliveryReceiptEvent): void {
    this.eventBus.broadcast('message.status_updated', receipt);

    if (receipt.campaignId) {
      const updatedCamp = this.database.recalculateCampaignStats(receipt.campaignId);
      if (updatedCamp) {
        this.eventBus.broadcast('campaign.updated', updatedCamp);
      }
    }
  }

  async onInboundMessage(inbound: WhatsAppInboundMessageEvent): Promise<ChatMessage> {
    return this.handleIncomingConversationMessage({
      instanceId: inbound.instanceId,
      providerMessageId: inbound.providerMessageId,
      chatJid: inbound.chatJid,
      senderPhone: inbound.senderPhone,
      displayPhone: inbound.displayPhone,
      pushName: inbound.pushName,
      content: inbound.content,
      type: inbound.type,
      mediaUrl: inbound.mediaUrl,
      fileName: inbound.fileName,
      timestamp: inbound.timestamp
    });
  }

  async handleIncomingConversationMessage(params: {
    instanceId: string;
    providerMessageId?: string;
    chatJid: string;
    senderPhone?: string;
    displayPhone: string;
    pushName?: string;
    content: string;
    type: MessageType;
    mediaUrl?: string;
    fileName?: string;
    timestamp?: string;
  }): Promise<ChatMessage> {
    const contact = this.database.findOrCreateContactByIdentity({
      chatJid: params.chatJid,
      senderPhone: params.senderPhone,
      displayPhone: params.displayPhone,
      pushName: params.pushName
    });

    const conv = this.database.createOrGetConversation(params.instanceId, contact);

    const saved = this.database.addMessage({
      conversationId: conv.id,
      instanceId: params.instanceId,
      fromMe: false,
      senderName: contact.name,
      senderPhone: params.senderPhone || params.displayPhone,
      type: params.type,
      content: params.content,
      mediaUrl: params.mediaUrl,
      fileName: params.fileName,
      status: 'delivered',
      providerMessageId: params.providerMessageId,
      providerJid: params.chatJid,
      timestamp: params.timestamp || new Date().toISOString()
    });

    this.eventBus.broadcast('message.received', { conversation: conv, message: saved });
    this.eventBus.broadcast('conversation.updated', conv);

    void this.webhookDispatcher.dispatch('message.received', {
      instanceId: params.instanceId,
      conversationId: conv.id,
      contact,
      message: saved
    });

    // Execute active automation rules & chatbot only when instance is actually connected
    if (this.provider.isConnected(params.instanceId)) {
      void this.runAutomationsAndChatbot(params.instanceId, conv, contact.id, params.content);
    }

    return saved;
  }

  private async runAutomationsAndChatbot(
    instanceId: string,
    conv: Conversation,
    contactId: string,
    content: string
  ): Promise<void> {
    const lower = content.toLowerCase();
    const automations = this.database.getAutomations().filter((a) => a.isActive);

    for (const rule of automations) {
      let matched = false;
      if (rule.trigger === 'message_received') {
        matched = true;
      } else if (rule.trigger === 'keyword_matched' && rule.triggerConfig.keyword) {
        matched = lower.includes(rule.triggerConfig.keyword.toLowerCase());
      }

      if (!matched) continue;

      this.database.updateAutomation(rule.id, {
        executionCount: rule.executionCount + 1,
        lastExecutedAt: new Date().toISOString()
      });

      for (const action of rule.actions) {
        if (action.type === 'add_tag' && action.config.tag) {
          const contact = this.database.getContact(contactId);
          if (contact && !contact.tags.includes(action.config.tag)) {
            this.database.updateContact(contact.id, { tags: [...contact.tags, action.config.tag] });
          }
        } else if (action.type === 'send_message' && action.config.message) {
          await this.provider
            .sendMessage({
              instanceId,
              to: conv.whatsappJid || conv.contactPhone,
              type: 'text',
              text: String(action.config.message)
            })
            .catch(() => undefined);
        } else if (action.type === 'trigger_webhook' && action.config.event) {
          void this.webhookDispatcher.dispatch(String(action.config.event), {
            instanceId,
            conversationId: conv.id,
            content
          });
        }
      }
    }

    const chatbot = this.database.getChatbotConfig();
    if (!chatbot.enabled) return;

    const menuOption = chatbot.menuOptions.find((opt) => opt.key.trim() === content.trim());
    if (menuOption) {
      await this.provider
        .sendMessage({
          instanceId,
          to: conv.whatsappJid || conv.contactPhone,
          type: 'text',
          text: menuOption.response
        })
        .catch(() => undefined);
      return;
    }

    if (chatbot.aiEnabled) {
      const history = this.database
        .getMessages(conv.id)
        .slice(-8)
        .map((m) => ({
          role: (m.fromMe ? 'model' : 'user') as 'user' | 'model',
          content: m.content
        }));
      const reply = await aiService.generateChatbotReply(content, history, chatbot.aiPrompt);
      if (reply) {
        await this.provider
          .sendMessage({
            instanceId,
            to: conv.whatsappJid || conv.contactPhone,
            type: 'text',
            text: reply
          })
          .catch(() => undefined);
      }
    }
  }

  dispatchWebhooks(eventName: string, payload: unknown, targetWebhookId?: string) {
    return this.webhookDispatcher.dispatch(eventName, payload, targetWebhookId);
  }
}
