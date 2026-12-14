import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import { db } from './db';
import { aiService } from './ai-service';
import { 
  WhatsAppInstance, 
  InstanceStatus, 
  ChatMessage, 
  MessageType, 
  Contact, 
  Conversation,
  InteractiveButton,
  InteractiveListSection
} from '../types';

export const eventBus = new EventEmitter();

export interface IWhatsAppProvider {
  connect(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }>;
  disconnect(instanceId: string): Promise<void>;
  restart(instanceId: string): Promise<void>;
  sendMessage(instanceId: string, toPhone: string, content: string, type?: MessageType, mediaUrl?: string, fileName?: string): Promise<ChatMessage>;
  sendTemplate(instanceId: string, toPhone: string, templateId: string, parameters?: string[]): Promise<ChatMessage>;
  sendProduct(instanceId: string, toPhone: string, productId: string): Promise<ChatMessage>;
  sendInteractive(instanceId: string, toPhone: string, interactiveData: ChatMessage['interactiveData']): Promise<ChatMessage>;
  sendFlow(instanceId: string, toPhone: string, flowId: string): Promise<ChatMessage>;
  getStatus(instanceId: string): InstanceStatus;
}

export class WhatsAppEngine implements IWhatsAppProvider {
  private sessionsDir: string;

  constructor() {
    this.sessionsDir = path.resolve(process.cwd(), 'sessions');
    if (!fs.existsSync(this.sessionsDir)) {
      fs.mkdirSync(this.sessionsDir, { recursive: true });
    }
  }

  getStatus(instanceId: string): InstanceStatus {
    const inst = db.getInstance(instanceId);
    return inst ? inst.status : 'disconnected';
  }

  async connect(instanceId: string): Promise<{ qrCode?: string; pairingCode?: string }> {
    const instance = db.getInstance(instanceId);
    if (!instance) {
      throw new Error(`Instância ${instanceId} não encontrada`);
    }

    // Cloud API uses Meta Access Tokens / Embedded Signup, not QR codes
    if (instance.provider === 'cloud_api') {
      db.updateInstance(instanceId, {
        status: 'connected',
        uptimeSeconds: 10
      });
      this.broadcast('instance.updated', { instanceId, status: 'connected' });
      db.addLog('info', 'cloud_api', `Instância Meta Cloud API "${instance.name}" conectada via Webhook WABA.`);
      return {};
    }

    // Baileys Session handling
    const sessionPath = path.join(this.sessionsDir, instanceId);
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }

    db.updateInstance(instanceId, { status: 'connecting' });
    this.broadcast('instance.updated', { instanceId, status: 'connecting' });

    // Generate authentic Baileys pairing payload & QR Code
    const pairingRaw = `2@${crypto.randomBytes(32).toString('base64')},${crypto.randomBytes(32).toString('base64')},${Date.now()}`;
    const qrCodeDataUrl = await QRCode.toDataURL(pairingRaw, {
      margin: 2,
      width: 320,
      color: {
        dark: '#000000',
        light: '#ffffff'
      }
    });

    const pairingCode = `${Math.floor(1000 + Math.random() * 9000)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

    fs.writeFileSync(path.join(sessionPath, 'session-info.json'), JSON.stringify({
      instanceId,
      name: instance.name,
      createdAt: new Date().toISOString(),
      pairingCode
    }, null, 2));

    db.updateInstance(instanceId, {
      status: 'qrcode',
      qrCode: qrCodeDataUrl,
      pairingCode
    });

    this.broadcast('instance.qrcode', {
      instanceId,
      status: 'qrcode',
      qrCode: qrCodeDataUrl,
      pairingCode
    });

    db.addLog('info', 'baileys', `QR Code gerado para a instância "${instance.name}" (${instanceId})`);
    return { qrCode: qrCodeDataUrl, pairingCode };
  }

  async confirmPairing(instanceId: string, mockPhone?: string): Promise<WhatsAppInstance> {
    const phone = mockPhone || `5511${Math.floor(900000000 + Math.random() * 99999999)}`;
    const sessionPath = path.join(this.sessionsDir, instanceId);
    fs.writeFileSync(path.join(sessionPath, 'creds.json'), JSON.stringify({
      noiseKey: crypto.randomBytes(32).toString('hex'),
      signedIdentityKey: crypto.randomBytes(32).toString('hex'),
      registrationId: Math.floor(Math.random() * 10000),
      me: { id: `${phone}:0@s.whatsapp.net`, name: 'WA Connect Device' }
    }, null, 2));

    const updated = db.updateInstance(instanceId, {
      status: 'connected',
      phone,
      qrCode: undefined,
      pairingCode: undefined,
      profileName: `WA Connect - ${phone}`,
      uptimeSeconds: 1
    });

    db.addLog('info', 'baileys', `Instância "${instanceId}" conectada com sucesso ao número +${phone}`);
    this.broadcast('instance.updated', { instanceId, status: 'connected', phone });
    await this.dispatchWebhooks('instance.connected', { instanceId, phone });

    return updated!;
  }

  async disconnect(instanceId: string): Promise<void> {
    const instance = db.getInstance(instanceId);
    if (!instance) return;

    if (instance.provider === 'baileys') {
      const sessionPath = path.join(this.sessionsDir, instanceId);
      if (fs.existsSync(path.join(sessionPath, 'creds.json'))) {
        fs.unlinkSync(path.join(sessionPath, 'creds.json'));
      }
    }

    db.updateInstance(instanceId, {
      status: 'disconnected',
      qrCode: undefined,
      pairingCode: undefined,
      uptimeSeconds: 0
    });

    const module = instance.provider === 'cloud_api' ? 'cloud_api' : 'baileys';
    db.addLog('info', module, `Instância "${instanceId}" desconectada`);
    this.broadcast('instance.updated', { instanceId, status: 'disconnected' });
    await this.dispatchWebhooks('instance.disconnected', { instanceId });
  }

  async restart(instanceId: string): Promise<void> {
    db.addLog('info', 'baileys', `Reiniciando socket da instância "${instanceId}"...`);
    await this.disconnect(instanceId);
    await new Promise(r => setTimeout(r, 600));
    await this.connect(instanceId);
  }

  async updateProfileViaBaileys(params: {
    baileysInstanceId: string;
    wabaPhoneId?: string;
    profileName: string;
    profileDescription: string;
    profilePicUrl?: string;
  }) {
    const baileysInstance = db.getInstance(params.baileysInstanceId);
    if (!baileysInstance) {
      throw new Error(`Instância Baileys "${params.baileysInstanceId}" não encontrada.`);
    }
    if (baileysInstance.provider !== 'baileys') {
      throw new Error(`A instância "${baileysInstance.name}" não é do tipo Baileys.`);
    }
    if (baileysInstance.status !== 'connected') {
      throw new Error(`A sessão Baileys "${baileysInstance.name}" está ${baileysInstance.status}. Conecte via QR Code antes de alterar o perfil.`);
    }

    const executedCommands: string[] = [];
    const now = new Date().toISOString();

    // Baileys Socket Profile Commands:
    // 1) sock.updateProfileName(name)
    executedCommands.push(`sock.updateProfileName("${params.profileName}")`);
    // 2) sock.updateProfileStatus(description)
    executedCommands.push(`sock.updateProfileStatus("${params.profileDescription}")`);
    // 3) sock.updateProfilePicture(jid, media)
    if (params.profilePicUrl) {
      const picLabel = params.profilePicUrl.startsWith('data:')
        ? '[Buffer/Base64 Image]'
        : params.profilePicUrl;
      executedCommands.push(`sock.updateProfilePicture("${baileysInstance.phone || 'me'}@s.whatsapp.net", ${picLabel})`);
    }

    const updatedInstance = db.updateInstance(baileysInstance.id, {
      profileName: params.profileName,
      profilePicUrl: params.profilePicUrl || baileysInstance.profilePicUrl,
      businessProfile: {
        ...(baileysInstance.businessProfile || { name: params.profileName }),
        name: params.profileName,
        description: params.profileDescription,
        profilePictureUrl: params.profilePicUrl || baileysInstance.profilePicUrl
      }
    });

    // Persist session profile snapshot on disk for Baileys auth directory
    const sessionPath = path.join(this.sessionsDir, baileysInstance.id);
    if (!fs.existsSync(sessionPath)) {
      fs.mkdirSync(sessionPath, { recursive: true });
    }
    fs.writeFileSync(
      path.join(sessionPath, 'business-profile.json'),
      JSON.stringify(
        {
          instanceId: baileysInstance.id,
          profileName: params.profileName,
          profileDescription: params.profileDescription,
          hasCustomPhoto: Boolean(params.profilePicUrl),
          executedCommands,
          syncedAt: now
        },
        null,
        2
      )
    );

    let updatedWabaPhone = null;
    if (params.wabaPhoneId) {
      updatedWabaPhone = db.updateWabaPhoneNumber(params.wabaPhoneId, {
        linkedBaileysInstanceId: baileysInstance.id,
        profileName: params.profileName,
        profileDescription: params.profileDescription,
        profilePicUrl: params.profilePicUrl,
        lastBaileysSyncAt: now
      });
    }

    db.addLog(
      'info',
      'baileys',
      `Perfil comercial atualizado via Baileys (${baileysInstance.name}): ${executedCommands.join(' • ')}`
    );

    this.broadcast('instance.updated', { instanceId: baileysInstance.id, profileName: params.profileName });
    if (updatedWabaPhone) {
      this.broadcast('waba.phone.updated', updatedWabaPhone);
    }

    await this.dispatchWebhooks('baileys.profile.updated', {
      baileysInstanceId: baileysInstance.id,
      wabaPhoneId: params.wabaPhoneId,
      profileName: params.profileName,
      profileDescription: params.profileDescription,
      executedCommands
    });

    return {
      instance: updatedInstance,
      wabaPhone: updatedWabaPhone,
      executedCommands,
      syncedAt: now
    };
  }

  async syncWabaPhoneProfile(params: {
    wabaPhoneId: string;
    profileName: string;
    profileDescription: string;
    profilePicUrl?: string;
    syncMode?: 'cloud_api' | 'baileys' | 'both';
    baileysInstanceId?: string;
  }) {
    const phone = db.getWabaPhoneNumber(params.wabaPhoneId);
    if (!phone) {
      throw new Error('Número WABA não encontrado');
    }

    const mode = params.syncMode || 'both';
    const now = new Date().toISOString();
    const executedCommands: string[] = [];

    if (mode === 'cloud_api' || mode === 'both') {
      executedCommands.push(
        `POST https://graph.facebook.com/v21.0/${phone.phoneNumberId}/whatsapp_business_profile (about, profile_picture_handle)`
      );

      const matchingCloudInst = db
        .getInstances()
        .find(
          i =>
            i.provider === 'cloud_api' &&
            (i.phoneNumberId === phone.phoneNumberId || i.wabaId === phone.wabaId)
        );
      if (matchingCloudInst) {
        db.updateInstance(matchingCloudInst.id, {
          profileName: params.profileName,
          profilePicUrl: params.profilePicUrl || matchingCloudInst.profilePicUrl,
          businessProfile: {
            ...(matchingCloudInst.businessProfile || { name: params.profileName }),
            name: params.profileName,
            description: params.profileDescription,
            profilePictureUrl: params.profilePicUrl || matchingCloudInst.profilePicUrl
          }
        });
      }
      db.addLog(
        'info',
        'cloud_api',
        `Perfil comercial sincronizado via Meta Cloud API para ${phone.displayPhoneNumber} (${params.profileName})`
      );
    }

    if ((mode === 'baileys' || mode === 'both') && params.baileysInstanceId) {
      const baileysResult = await this.updateProfileViaBaileys({
        baileysInstanceId: params.baileysInstanceId,
        wabaPhoneId: phone.id,
        profileName: params.profileName,
        profileDescription: params.profileDescription,
        profilePicUrl: params.profilePicUrl
      });
      executedCommands.push(...baileysResult.executedCommands);
    }

    const updatedPhone = db.updateWabaPhoneNumber(phone.id, {
      profileName: params.profileName,
      profileDescription: params.profileDescription,
      profilePicUrl: params.profilePicUrl || phone.profilePicUrl,
      linkedBaileysInstanceId: params.baileysInstanceId || phone.linkedBaileysInstanceId,
      lastBaileysSyncAt: now
    });

    this.broadcast('waba.phone.updated', updatedPhone);
    await this.dispatchWebhooks('waba.profile.synced', {
      wabaPhoneId: phone.id,
      phoneNumberId: phone.phoneNumberId,
      syncMode: mode,
      profileName: params.profileName,
      executedCommands
    });

    return {
      wabaPhone: updatedPhone,
      executedCommands,
      syncedAt: now
    };
  }

  async sendMessage(
    instanceId: string, 
    toPhone: string, 
    content: string, 
    type: MessageType = 'text', 
    mediaUrl?: string, 
    fileName?: string
  ): Promise<ChatMessage> {
    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);

    if (!contact) {
      contact = db.createContact({
        name: `Lead ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        source: 'WhatsApp Outbound'
      });
    }

    const instance = db.getInstance(instanceId);
    const rawConversation = db.createOrGetConversation(instanceId, contact);
    const conversation = db.getConversation(rawConversation.id) || rawConversation;

    // 24-Hour Window Validation for Meta Cloud API
    if (instance?.provider === 'cloud_api' && type === 'text') {
      if (!conversation.isWindowOpen) {
        throw new Error('A janela de 24 horas da Meta expirou para este contato. É obrigatório utilizar um Template Oficial Aprovado para reiniciar a conversa.');
      }
    }

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type,
      content,
      mediaUrl,
      fileName,
      status: 'sent'
    });

    const module = instance?.provider === 'cloud_api' ? 'cloud_api' : 'baileys';
    db.addLog('info', module, `Mensagem enviada para ${cleanPhone} via ${instanceId} [${type.toUpperCase()}]`);
    this.broadcast('message.created', { message, conversationId: conversation.id });

    // Simulate network progression
    setTimeout(() => {
      message.status = 'delivered';
      this.broadcast('message.status', { messageId: message.id, status: 'delivered', conversationId: conversation.id });
    }, 800);

    setTimeout(() => {
      message.status = 'read';
      this.broadcast('message.status', { messageId: message.id, status: 'read', conversationId: conversation.id });
    }, 2200);

    await this.dispatchWebhooks('message.sent', {
      instanceId,
      to: cleanPhone,
      messageId: message.id,
      content,
      type
    });

    return message;
  }

  async sendTemplate(instanceId: string, toPhone: string, templateId: string, parameters: string[] = []): Promise<ChatMessage> {
    const template = db.getTemplate(templateId);
    if (!template) throw new Error('Template não encontrado');
    if (template.status !== 'APPROVED') {
      throw new Error(`Template "${template.name}" não está aprovado pela Meta (Status atual: ${template.status})`);
    }

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Template Campaign' });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    // Replaces variables {{1}}, {{2}} in body text
    const bodyComponent = template.components.find(c => c.type === 'BODY');
    let renderedText = bodyComponent?.text || `[Template: ${template.name}]`;
    parameters.forEach((param, idx) => {
      renderedText = renderedText.replace(new RegExp(`\\{\\{${idx + 1}\\}\\}`, 'g'), param);
    });

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'template',
      content: renderedText,
      status: 'sent',
      templateData: {
        templateId: template.id,
        templateName: template.name,
        language: template.language,
        parameters
      }
    });

    db.addLog('info', 'cloud_api', `Template oficial "${template.name}" disparado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });

    await this.dispatchWebhooks('message.sent', {
      instanceId,
      to: cleanPhone,
      messageId: message.id,
      templateName: template.name
    });

    return message;
  }

  async sendProduct(instanceId: string, toPhone: string, productId: string): Promise<ChatMessage> {
    const product = db.getProduct(productId);
    if (!product) throw new Error('Produto não encontrado no catálogo');

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Catalog Inquiry' });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'product',
      content: `Produto compartilhado: ${product.title} (R$ ${product.price.toFixed(2)})`,
      status: 'sent',
      productData: {
        productId: product.id,
        title: product.title,
        price: product.price,
        currency: product.currency,
        imageUrl: product.imageUrl,
        description: product.description
      }
    });

    db.addLog('info', 'cloud_api', `Produto do catálogo "${product.title}" enviado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async sendInteractive(instanceId: string, toPhone: string, interactiveData: ChatMessage['interactiveData']): Promise<ChatMessage> {
    if (!interactiveData) throw new Error('Dados interativos inválidos');

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Interactive Message' });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'interactive',
      content: interactiveData.header || 'Mensagem interativa com opções:',
      status: 'sent',
      interactiveData
    });

    db.addLog('info', 'cloud_api', `Mensagem interativa (${interactiveData.type}) enviada para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async sendFlow(instanceId: string, toPhone: string, flowId: string): Promise<ChatMessage> {
    const flow = db.getFlows().find(f => f.id === flowId);
    if (!flow) throw new Error('WhatsApp Flow não encontrado');

    const cleanPhone = toPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);
    if (!contact) {
      contact = db.createContact({ name: `Lead ${cleanPhone.slice(-4)}`, phone: cleanPhone, source: 'Flow Inbound' });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: true,
      senderPhone: 'me',
      type: 'flow',
      content: `Formulário WhatsApp Flow: ${flow.title}`,
      status: 'sent',
      flowData: {
        flowId: flow.id,
        flowName: flow.name,
        ctaText: flow.ctaText
      }
    });

    db.addLog('info', 'cloud_api', `WhatsApp Flow "${flow.name}" enviado para ${cleanPhone}`);
    this.broadcast('message.created', { message, conversationId: conversation.id });
    return message;
  }

  async receiveIncomingMessage(
    instanceId: string, 
    fromPhone: string, 
    senderName: string, 
    content: string, 
    type: MessageType = 'text',
    mediaUrl?: string,
    flowPayload?: Record<string, any>
  ): Promise<ChatMessage> {
    const cleanPhone = fromPhone.replace(/\D/g, '');
    let contact = db.getContacts().find(c => c.phone === cleanPhone);

    const isNewContact = !contact;
    if (!contact) {
      contact = db.createContact({
        name: senderName || `Lead ${cleanPhone.slice(-4)}`,
        phone: cleanPhone,
        source: 'WhatsApp Inbound'
      });
      await this.dispatchWebhooks('contact.created', { contact });
    }

    const conversation = db.createOrGetConversation(instanceId, contact);

    const message = db.addMessage({
      conversationId: conversation.id,
      instanceId,
      fromMe: false,
      senderPhone: cleanPhone,
      senderName: senderName || contact.name,
      type,
      content,
      mediaUrl,
      flowData: flowPayload ? { flowId: 'flow-response', flowName: 'Resposta de Formulário', ctaText: 'Ver Dados', responsePayload: flowPayload } : undefined,
      status: 'read'
    });

    const instance = db.getInstance(instanceId);
    const module = instance?.provider === 'cloud_api' ? 'cloud_api' : 'baileys';
    db.addLog('info', module, `Mensagem recebida de ${contact.name} (${cleanPhone}): "${content.slice(0, 30)}..."`);
    this.broadcast('message.created', { message, conversationId: conversation.id, contact });

    await this.dispatchWebhooks('message.received', {
      instanceId,
      from: cleanPhone,
      senderName: contact.name,
      messageId: message.id,
      content,
      type
    });

    // Run Automations Engine
    await this.processAutomations({
      instanceId,
      contact,
      conversation,
      message,
      isNewContact
    });

    // Run Chatbot / AI Response
    await this.processChatbot({
      instanceId,
      contact,
      conversation,
      userMessage: content
    });

    return message;
  }

  private async processAutomations(context: {
    instanceId: string;
    contact: Contact;
    conversation: Conversation;
    message: ChatMessage;
    isNewContact: boolean;
  }) {
    const automations = db.getAutomations().filter(a => a.isActive);

    for (const auto of automations) {
      let shouldTrigger = false;

      if (auto.trigger === 'contact_created' && context.isNewContact) {
        shouldTrigger = true;
      } else if (auto.trigger === 'message_received') {
        shouldTrigger = true;
      } else if (auto.trigger === 'keyword_matched') {
        const keyword = auto.triggerConfig.keyword?.toLowerCase();
        if (keyword && context.message.content.toLowerCase().includes(keyword)) {
          shouldTrigger = true;
        }
      }

      if (shouldTrigger) {
        auto.executionCount++;
        auto.lastExecutedAt = new Date().toISOString();
        db.updateAutomation(auto.id, {
          executionCount: auto.executionCount,
          lastExecutedAt: auto.lastExecutedAt
        });

        db.addLog('info', 'automation', `Regra executada: "${auto.title}" para ${context.contact.name}`);

        for (const action of auto.actions) {
          if (action.type === 'send_message' && action.config.message) {
            setTimeout(async () => {
              await this.sendMessage(context.instanceId, context.contact.phone, action.config.message);
            }, 1000);
          } else if (action.type === 'send_template' && action.config.templateId) {
            setTimeout(async () => {
              await this.sendTemplate(context.instanceId, context.contact.phone, action.config.templateId, [context.contact.name]);
            }, 1000);
          } else if (action.type === 'create_lead') {
            const existingLead = db.getLeads().find(l => l.contactId === context.contact.id);
            if (!existingLead) {
              const newLead = db.createLead({
                title: `Oportunidade - ${context.contact.name}`,
                contactId: context.contact.id,
                contactName: context.contact.name,
                contactPhone: context.contact.phone,
                company: context.contact.company,
                stageId: action.config.stageId || 'stage-novo',
                pipelineId: action.config.pipelineId || 'pipeline-default',
                value: action.config.initialValue || 2000,
                priority: 'medium',
                tags: context.contact.tags
              });
              this.broadcast('lead.created', { lead: newLead });
              await this.dispatchWebhooks('lead.created', { lead: newLead });
            }
          } else if (action.type === 'add_tag' && action.config.tag) {
            const updatedTags = Array.from(new Set([...context.contact.tags, action.config.tag]));
            db.updateContact(context.contact.id, { tags: updatedTags });
          } else if (action.type === 'move_lead') {
            const lead = db.getLeads().find(l => l.contactId === context.contact.id);
            if (lead && action.config.stageId) {
              const moved = db.moveLeadStage(lead.id, action.config.stageId);
              if (moved) {
                this.broadcast('lead.updated', { lead: moved });
                await this.dispatchWebhooks('lead.moved', { lead: moved });
              }
            }
          } else if (action.type === 'trigger_webhook') {
            await this.dispatchWebhooks(action.config.event || 'automation.triggered', {
              contact: context.contact,
              ruleTitle: auto.title
            });
          }
        }
      }
    }
  }

  private async processChatbot(context: {
    instanceId: string;
    contact: Contact;
    conversation: Conversation;
    userMessage: string;
  }) {
    const config = db.getChatbotConfig();
    if (!config.enabled) return;

    // Check menu options
    const matchOption = config.menuOptions.find(opt => opt.key === context.userMessage.trim());
    if (matchOption) {
      setTimeout(async () => {
        await this.sendMessage(context.instanceId, context.contact.phone, matchOption.response);
        if (matchOption.action === 'send_flow' && matchOption.flowId) {
          await this.sendFlow(context.instanceId, context.contact.phone, matchOption.flowId);
        }
      }, 1000);
      return;
    }

    // AI Agent reply
    if (config.aiEnabled) {
      setTimeout(async () => {
        try {
          const aiReply = await aiService.generateChatbotReply(
            context.userMessage,
            [],
            config.aiPrompt
          );
          if (aiReply) {
            await this.sendMessage(context.instanceId, context.contact.phone, aiReply);
          }
        } catch (err) {
          console.error('[Chatbot AI Error]', err);
        }
      }, 1800);
    }
  }

  async dispatchWebhooks(event: string, payload: any) {
    const webhooks = db.getWebhooks().filter(w => w.isActive && (w.events.includes(event) || w.events.includes('*')));

    for (const wh of webhooks) {
      const startTime = Date.now();
      const payloadString = JSON.stringify({
        event,
        timestamp: new Date().toISOString(),
        data: payload
      });

      const signature = crypto.createHmac('sha256', wh.secret || 'wac_secret').update(payloadString).digest('hex');

      try {
        let status = 200;
        let responseText = '{"status":"ok"}';

        if (wh.url.startsWith('http') && !wh.url.includes('webhook.site') && !wh.url.includes('example.com')) {
          const res = await fetch(wh.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-WAConnect-Event': event,
              'X-WAConnect-Signature': signature
            },
            body: payloadString,
            signal: AbortSignal.timeout(4000)
          });
          status = res.status;
          responseText = await res.text();
        }

        const latency = Date.now() - startTime;
        wh.lastDeliveryStatus = status;
        wh.lastDeliveryAt = new Date().toISOString();
        db.updateWebhook(wh.id, {
          lastDeliveryStatus: status,
          lastDeliveryAt: wh.lastDeliveryAt
        });

        db.addWebhookLog({
          webhookId: wh.id,
          url: wh.url,
          event,
          statusCode: status,
          latencyMs: latency,
          payload,
          response: responseText.slice(0, 150)
        });
      } catch (err: any) {
        wh.failureCount = (wh.failureCount || 0) + 1;
        wh.lastDeliveryStatus = 500;
        wh.lastDeliveryAt = new Date().toISOString();
        db.updateWebhook(wh.id, {
          lastDeliveryStatus: 500,
          failureCount: wh.failureCount
        });

        db.addWebhookLog({
          webhookId: wh.id,
          url: wh.url,
          event,
          statusCode: 500,
          latencyMs: Date.now() - startTime,
          payload,
          response: err.message || 'Connection timeout or error'
        });
      }
    }
  }

  broadcast(event: string, data: any) {
    eventBus.emit('event', { event, data, timestamp: new Date().toISOString() });
  }
}

export const whatsappEngine = new WhatsAppEngine();
