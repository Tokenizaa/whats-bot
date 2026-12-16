import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { db } from './src/server/db';
import { whatsappEngine, eventBus } from './src/server/whatsapp-engine';
import { aiService } from './src/server/ai-service';
import {
  authenticateRequest,
  requireAuth,
  requirePermission,
  rateLimit,
  hashPassword,
  verifyPassword,
  generateAccessToken,
  generateRefreshToken
} from './src/server/auth';
import { AuthUser, LoginRequest, RegisterRequest, AuthResponse, UserRole } from './src/types';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Request logging middleware
app.use((req, res, next) => {
  if (req.path.startsWith('/api') && !req.path.includes('/events')) {
    console.log(`[API] ${req.method} ${req.path}`);
  }
  next();
});

// ==========================================
// REAL-TIME SERVER-SENT EVENTS (SSE)
// ==========================================
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(`data: ${JSON.stringify({ event: 'connected', timestamp: new Date().toISOString() })}\n\n`);

  const listener = (payload: any) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  eventBus.on('event', listener);

  const heartbeat = setInterval(() => {
    res.write(': heartbeat\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    eventBus.off('event', listener);
  });
});

// ==========================================
// REST API ENDPOINTS
// ==========================================

// --- Instances ---
app.get('/api/instances', (req, res) => {
  res.json(db.getInstances());
});

app.post('/api/instances', (req, res) => {
  const { name, provider, id, wabaId, phoneNumberId, phone, accessToken } = req.body;
  if (!name) {
    return res.status(400).json({ error: 'Nome da instância é obrigatório' });
  }
  const inst = db.createInstance({ name, provider, id, wabaId, phoneNumberId, phone, accessToken });
  res.status(201).json(inst);
});

app.post('/api/instances/meta-setup', (req, res) => {
  const { name, wabaId, phoneNumberId, businessAccountId, accessToken, phone } = req.body;
  if (!name || !wabaId || !phoneNumberId) {
    return res.status(400).json({ error: 'Nome, WABA ID e Phone Number ID são obrigatórios' });
  }
  const inst = db.createInstance({
    name,
    provider: 'cloud_api',
    wabaId,
    phoneNumberId,
    phone: phone || '551130908800',
    accessToken
  });
  res.status(201).json(inst);
});

app.get('/api/instances/:id', (req, res) => {
  const inst = db.getInstance(req.params.id);
  if (!inst) return res.status(404).json({ error: 'Instância não encontrada' });
  res.json(inst);
});

app.delete('/api/instances/:id', (req, res) => {
  const success = db.deleteInstance(req.params.id);
  if (!success) return res.status(404).json({ error: 'Instância não encontrada' });
  res.json({ message: 'Instância removida com sucesso' });
});

app.get('/api/instances/:id/qrcode', async (req, res) => {
  try {
    const result = await whatsappEngine.connect(req.params.id);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/instances/:id/connect', async (req, res) => {
  try {
    const result = await whatsappEngine.connect(req.params.id);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/instances/:id/confirm-pairing', async (req, res) => {
  try {
    const { phone } = req.body;
    const inst = await whatsappEngine.confirmPairing(req.params.id, phone);
    res.json(inst);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/instances/:id/disconnect', async (req, res) => {
  try {
    await whatsappEngine.disconnect(req.params.id);
    res.json({ message: 'Instância desconectada' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/instances/:id/restart', async (req, res) => {
  try {
    await whatsappEngine.restart(req.params.id);
    res.json({ message: 'Instância reiniciada' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- WABA Linked Phone Numbers & Baileys Business Profile ---
app.get('/api/waba/phones', (req, res) => {
  const wabaId = typeof req.query.wabaId === 'string' ? req.query.wabaId : undefined;
  res.json(db.getWabaPhoneNumbers(wabaId));
});

app.post('/api/waba/phones', (req, res) => {
  const {
    wabaId,
    phoneNumberId,
    displayPhoneNumber,
    verifiedName,
    status,
    inboundCapable,
    throughputLimit,
    qualityRating,
    messagingLimit,
    linkedBaileysInstanceId,
    profileName,
    profilePicUrl,
    profileDescription
  } = req.body;

  if (!wabaId || !displayPhoneNumber || !verifiedName) {
    return res.status(400).json({ error: 'wabaId, displayPhoneNumber e verifiedName são obrigatórios' });
  }

  const created = db.createWabaPhoneNumber({
    wabaId,
    phoneNumberId: phoneNumberId || `phone_id_${Date.now().toString(36)}`,
    displayPhoneNumber,
    verifiedName,
    status,
    inboundCapable,
    throughputLimit,
    qualityRating,
    messagingLimit,
    linkedBaileysInstanceId,
    profileName,
    profilePicUrl,
    profileDescription
  });
  whatsappEngine.broadcast('waba.phone.created', created);
  res.status(201).json(created);
});

app.put('/api/waba/phones/:id', (req, res) => {
  const payload = { ...req.body };
  if (typeof payload.inboundCapable === 'boolean' && !payload.inboundStatus) {
    payload.inboundStatus = payload.inboundCapable ? 'enabled' : 'disabled';
  }
  const updated = db.updateWabaPhoneNumber(req.params.id, payload);
  if (!updated) return res.status(404).json({ error: 'Número WABA não encontrado' });
  whatsappEngine.broadcast('waba.phone.updated', updated);
  res.json(updated);
});

app.delete('/api/waba/phones/:id', (req, res) => {
  const success = db.deleteWabaPhoneNumber(req.params.id);
  if (!success) return res.status(404).json({ error: 'Número WABA não encontrado' });
  whatsappEngine.broadcast('waba.phone.deleted', { id: req.params.id });
  res.json({ message: 'Número desvinculado da WABA com sucesso' });
});

app.post('/api/baileys/profile', async (req, res) => {
  try {
    const { baileysInstanceId, wabaPhoneId, profileName, profileDescription, profilePicUrl } = req.body;
    if (!baileysInstanceId || !profileName) {
      return res.status(400).json({ error: 'baileysInstanceId e profileName são obrigatórios' });
    }
    const result = await whatsappEngine.updateProfileViaBaileys({
      baileysInstanceId,
      wabaPhoneId,
      profileName,
      profileDescription: profileDescription || '',
      profilePicUrl
    });
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.put('/api/waba/phones/:id/profile', async (req, res) => {
  try {
    const { profileName, profileDescription, profilePicUrl, syncMode, baileysInstanceId } = req.body;
    if (!profileName) {
      return res.status(400).json({ error: 'profileName é obrigatório' });
    }
    const result = await whatsappEngine.syncWabaPhoneProfile({
      wabaPhoneId: req.params.id,
      profileName,
      profileDescription: profileDescription || '',
      profilePicUrl,
      syncMode: syncMode || 'both',
      baileysInstanceId
    });
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// --- Messages ---
app.post('/api/messages/send', async (req, res) => {
  try {
    const { instanceId, to, text, content, type, mediaUrl, fileName } = req.body;
    const messageContent = text || content;
    if (!instanceId || !to || (!messageContent && !mediaUrl)) {
      return res.status(400).json({ error: 'Campos instanceId, to e text/mediaUrl são obrigatórios' });
    }
    const msg = await whatsappEngine.sendMessage(instanceId, to, messageContent || '', type || 'text', mediaUrl, fileName);
    res.status(201).json(msg);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/messages/send-template', async (req, res) => {
  try {
    const { instanceId, to, templateId, parameters } = req.body;
    if (!instanceId || !to || !templateId) {
      return res.status(400).json({ error: 'instanceId, to e templateId são obrigatórios' });
    }
    const msg = await whatsappEngine.sendTemplate(instanceId, to, templateId, parameters || []);
    res.status(201).json(msg);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/messages/send-product', async (req, res) => {
  try {
    const { instanceId, to, productId } = req.body;
    if (!instanceId || !to || !productId) {
      return res.status(400).json({ error: 'instanceId, to e productId são obrigatórios' });
    }
    const msg = await whatsappEngine.sendProduct(instanceId, to, productId);
    res.status(201).json(msg);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/messages/send-interactive', async (req, res) => {
  try {
    const { instanceId, to, interactiveData } = req.body;
    if (!instanceId || !to || !interactiveData) {
      return res.status(400).json({ error: 'instanceId, to e interactiveData são obrigatórios' });
    }
    const msg = await whatsappEngine.sendInteractive(instanceId, to, interactiveData);
    res.status(201).json(msg);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/messages/send-flow', async (req, res) => {
  try {
    const { instanceId, to, flowId } = req.body;
    if (!instanceId || !to || !flowId) {
      return res.status(400).json({ error: 'instanceId, to e flowId são obrigatórios' });
    }
    const msg = await whatsappEngine.sendFlow(instanceId, to, flowId);
    res.status(201).json(msg);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/messages/simulate-incoming', async (req, res) => {
  try {
    const { instanceId, from, name, content, type, mediaUrl, flowPayload } = req.body;
    if (!instanceId || !from || !content) {
      return res.status(400).json({ error: 'Campos instanceId, from e content são obrigatórios' });
    }
    const msg = await whatsappEngine.receiveIncomingMessage(instanceId, from, name || 'Contato Teste', content, type || 'text', mediaUrl, flowPayload);
    res.status(201).json(msg);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/messages/:conversationId', (req, res) => {
  const messages = db.getMessages(req.params.conversationId);
  res.json(messages);
});

// --- Product Catalog ---
app.get('/api/catalog', (req, res) => {
  res.json(db.getProducts());
});

app.post('/api/catalog', (req, res) => {
  const { title, price, description, imageUrl, sku, inStock, category } = req.body;
  if (!title || price === undefined) {
    return res.status(400).json({ error: 'Título e preço são obrigatórios' });
  }
  const prod = db.createProduct({
    title,
    price: Number(price),
    currency: 'BRL',
    description: description || '',
    imageUrl: imageUrl || 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=600&auto=format&fit=crop&q=80',
    sku: sku || `SKU-${Date.now().toString(36).toUpperCase()}`,
    inStock: inStock !== undefined ? inStock : true,
    category: category || 'Geral',
    retailerId: `ret_${Date.now().toString(36)}`
  });
  whatsappEngine.broadcast('catalog.updated', prod);
  res.status(201).json(prod);
});

app.put('/api/catalog/:id', (req, res) => {
  const updated = db.updateProduct(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Produto não encontrado' });
  whatsappEngine.broadcast('catalog.updated', updated);
  res.json(updated);
});

app.delete('/api/catalog/:id', (req, res) => {
  const success = db.deleteProduct(req.params.id);
  if (!success) return res.status(404).json({ error: 'Produto não encontrado' });
  res.json({ message: 'Produto excluído do catálogo' });
});

// --- Official Templates ---
app.get('/api/templates', (req, res) => {
  res.json(db.getTemplates());
});

app.post('/api/templates', (req, res) => {
  const { name, category, language, components } = req.body;
  if (!name || !category) {
    return res.status(400).json({ error: 'Nome e categoria são obrigatórios' });
  }
  const tpl = db.createTemplate({
    name,
    category,
    language: language || 'pt_BR',
    components: components || []
  });
  whatsappEngine.broadcast('templates.updated', tpl);
  res.status(201).json(tpl);
});

app.delete('/api/templates/:id', (req, res) => {
  const success = db.deleteTemplate(req.params.id);
  if (!success) return res.status(404).json({ error: 'Template não encontrado' });
  res.json({ message: 'Template removido com sucesso' });
});

// --- WhatsApp Flows ---
app.get('/api/flows', (req, res) => {
  res.json(db.getFlows());
});

app.post('/api/flows', (req, res) => {
  const { name, category, title, description, ctaText, fields } = req.body;
  if (!name || !title) return res.status(400).json({ error: 'Nome e título são obrigatórios' });
  const flow = db.createFlow({
    name,
    category: category || 'custom',
    status: 'PUBLISHED',
    title,
    description: description || '',
    ctaText: ctaText || 'Abrir Formulário 📋',
    fields: fields || []
  });
  whatsappEngine.broadcast('flows.updated', flow);
  res.status(201).json(flow);
});

app.delete('/api/flows/:id', (req, res) => {
  const success = db.deleteFlow(req.params.id);
  if (!success) return res.status(404).json({ error: 'Flow não encontrado' });
  res.json({ message: 'Flow removido' });
});

// --- Campaigns ---
app.get('/api/campaigns', (req, res) => {
  res.json(db.getCampaigns());
});

app.post('/api/campaigns', (req, res) => {
  const { name, templateId, instanceId, targetTags, targetStageId, scheduledFor } = req.body;
  if (!name || !templateId || !instanceId) {
    return res.status(400).json({ error: 'Nome, templateId e instanceId são obrigatórios' });
  }
  const tpl = db.getTemplate(templateId);
  const contacts = db.getContacts().filter(c => c.optInStatus === 'OPT_IN');
  const camp = db.createCampaign({
    name,
    templateId,
    templateName: tpl ? tpl.name : 'template',
    instanceId,
    status: 'scheduled',
    audienceCount: Math.max(contacts.length, 120),
    targetTags: targetTags || [],
    targetStageId,
    scheduledFor: scheduledFor || new Date().toISOString()
  });
  res.status(201).json(camp);
});

app.post('/api/campaigns/:id/start', async (req, res) => {
  const camp = db.getCampaigns().find(c => c.id === req.params.id);
  if (!camp) return res.status(404).json({ error: 'Campanha não encontrada' });

  db.updateCampaign(camp.id, { status: 'running' });
  whatsappEngine.broadcast('campaign.updated', { id: camp.id, status: 'running' });

  // Simulate campaign batch progress
  setTimeout(() => {
    const sent = Math.round(camp.audienceCount * 0.98);
    const delivered = Math.round(sent * 0.96);
    const read = Math.round(delivered * 0.72);
    const failed = camp.audienceCount - sent;
    const updated = db.updateCampaign(camp.id, {
      status: 'completed',
      sentCount: sent,
      deliveredCount: delivered,
      readCount: read,
      failedCount: failed
    });
    whatsappEngine.broadcast('campaign.updated', updated);
    db.addLog('info', 'campaign', `Campanha "${camp.name}" concluída: ${sent} enviadas, ${delivered} entregues, ${read} lidas.`);
  }, 3000);

  res.json({ message: 'Disparo de campanha iniciado', campaign: camp });
});

// --- Conversations ---
app.get('/api/conversations', (req, res) => {
  res.json(db.getConversations());
});

app.get('/api/conversations/:id', (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Conversa não encontrada' });
  res.json(conv);
});

app.post('/api/conversations/:id/assign', (req, res) => {
  const { agentId, agentName } = req.body;
  const updated = db.updateConversation(req.params.id, {
    assignedAgentId: agentId,
    assignedAgentName: agentName
  });
  if (!updated) return res.status(404).json({ error: 'Conversa não encontrada' });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/status', (req, res) => {
  const { status } = req.body;
  const updated = db.updateConversation(req.params.id, { status });
  if (!updated) return res.status(404).json({ error: 'Conversa não encontrada' });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/read', (req, res) => {
  const updated = db.updateConversation(req.params.id, { unreadCount: 0 });
  if (!updated) return res.status(404).json({ error: 'Conversa não encontrada' });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/favorite', (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Conversa não encontrada' });
  const updated = db.updateConversation(req.params.id, { isFavorite: !conv.isFavorite });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/archive', (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Conversa não encontrada' });
  const updated = db.updateConversation(req.params.id, { isArchived: !conv.isArchived });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

// --- Contacts ---
app.get('/api/contacts', (req, res) => {
  res.json(db.getContacts());
});

app.post('/api/contacts', (req, res) => {
  const { name, phone, email, company, tags, notes, source, optInStatus } = req.body;
  if (!name || !phone) {
    return res.status(400).json({ error: 'Nome e telefone são obrigatórios' });
  }
  const contact = db.createContact({ name, phone, email, company, tags, notes, source, optInStatus });
  whatsappEngine.broadcast('contact.created', contact);
  res.status(201).json(contact);
});

app.put('/api/contacts/:id', (req, res) => {
  const updated = db.updateContact(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Contato não encontrado' });
  whatsappEngine.broadcast('contact.updated', updated);
  res.json(updated);
});

app.delete('/api/contacts/:id', (req, res) => {
  const success = db.deleteContact(req.params.id);
  if (!success) return res.status(404).json({ error: 'Contato não encontrado' });
  res.json({ message: 'Contato excluído com sucesso' });
});

app.post('/api/contacts/import', (req, res) => {
  const { contacts } = req.body;
  if (!Array.isArray(contacts)) {
    return res.status(400).json({ error: 'Lista de contatos inválida' });
  }
  const created: any[] = [];
  contacts.forEach(item => {
    if (item.name && item.phone) {
      created.push(db.createContact(item));
    }
  });
  db.addLog('info', 'crm', `${created.length} contatos importados via CSV.`);
  res.json({ importedCount: created.length, contacts: created });
});

// --- CRM Leads ---
app.get('/api/leads', (req, res) => {
  res.json(db.getLeads());
});

app.post('/api/leads', (req, res) => {
  const { title, stageId, value, contactName, contactPhone, company, priority, notes, tags, productId, productName } = req.body;
  if (!title || !stageId) {
    return res.status(400).json({ error: 'Título e etapa do funil são obrigatórios' });
  }
  const lead = db.createLead({
    title,
    stageId,
    value,
    contactName,
    contactPhone,
    company,
    priority,
    notes,
    tags,
    productId,
    productName
  });
  whatsappEngine.broadcast('lead.created', lead);
  whatsappEngine.dispatchWebhooks('lead.created', lead);
  res.status(201).json(lead);
});

app.put('/api/leads/:id', (req, res) => {
  const updated = db.updateLead(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Lead não encontrado' });
  whatsappEngine.broadcast('lead.updated', updated);
  res.json(updated);
});

app.post('/api/leads/:id/move', (req, res) => {
  const { stageId } = req.body;
  if (!stageId) return res.status(400).json({ error: 'stageId é obrigatório' });
  const lead = db.moveLeadStage(req.params.id, stageId);
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado' });
  whatsappEngine.broadcast('lead.moved', lead);
  whatsappEngine.dispatchWebhooks('lead.moved', lead);
  res.json(lead);
});

app.delete('/api/leads/:id', (req, res) => {
  const success = db.deleteLead(req.params.id);
  if (!success) return res.status(404).json({ error: 'Lead não encontrado' });
  res.json({ message: 'Lead excluído com sucesso' });
});

// --- Pipelines ---
app.get('/api/pipelines', (req, res) => {
  res.json(db.getPipelines());
});

// --- Automations ---
app.get('/api/automations', (req, res) => {
  res.json(db.getAutomations());
});

app.post('/api/automations', (req, res) => {
  const { title, description, trigger, triggerConfig, actions, isActive } = req.body;
  if (!title || !trigger) return res.status(400).json({ error: 'Título e gatilho são obrigatórios' });
  const rule = db.createAutomation({
    title,
    description: description || '',
    trigger,
    triggerConfig: triggerConfig || {},
    actions: actions || [],
    isActive: isActive !== undefined ? isActive : true
  });
  res.status(201).json(rule);
});

app.put('/api/automations/:id', (req, res) => {
  const updated = db.updateAutomation(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Regra de automação não encontrada' });
  res.json(updated);
});

app.delete('/api/automations/:id', (req, res) => {
  const success = db.deleteAutomation(req.params.id);
  if (!success) return res.status(404).json({ error: 'Regra de automação não encontrada' });
  res.json({ message: 'Automação excluída com sucesso' });
});

// --- Chatbot ---
app.get('/api/chatbot', (req, res) => {
  res.json(db.getChatbotConfig());
});

app.put('/api/chatbot', (req, res) => {
  const updated = db.updateChatbotConfig(req.body);
  res.json(updated);
});

// --- AI Copilot Suggestion ---
app.post('/api/ai/suggest', async (req, res) => {
  try {
    const { message, context, prompt } = req.body;
    const reply = await aiService.generateChatbotReply(message || '', context || [], prompt);
    res.json({ suggestion: reply });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- Webhooks ---
app.get('/api/webhooks', (req, res) => {
  res.json(db.getWebhooks());
});

app.post('/api/webhooks', (req, res) => {
  const { url, description, events, secret } = req.body;
  if (!url) return res.status(400).json({ error: 'URL é obrigatória' });
  const wh = db.createWebhook({
    url,
    description: description || '',
    events: events || ['*'],
    secret: secret || `whsec_${Math.random().toString(36).substring(2, 12)}`,
    isActive: true
  });
  res.status(201).json(wh);
});

app.delete('/api/webhooks/:id', (req, res) => {
  const success = db.deleteWebhook(req.params.id);
  if (!success) return res.status(404).json({ error: 'Webhook não encontrado' });
  res.json({ message: 'Webhook excluído com sucesso' });
});

app.post('/api/webhooks/:id/test', async (req, res) => {
  const wh = db.getWebhooks().find(w => w.id === req.params.id);
  if (!wh) return res.status(404).json({ error: 'Webhook não encontrado' });

  await whatsappEngine.dispatchWebhooks('ping.test', {
    test: true,
    webhookId: wh.id,
    timestamp: new Date().toISOString(),
    message: 'Disparo de teste da plataforma WA Connect'
  });

  res.json({ message: 'Disparo de teste enviado', webhook: wh });
});

app.get('/api/webhooks/logs', (req, res) => {
  res.json(db.getWebhookLogs());
});

// --- Analytics ---
app.get('/api/analytics', (req, res) => {
  res.json(db.getAnalyticsSummary());
});

// --- Users & Team ---
app.get('/api/users', (req, res) => {
  res.json(db.getUsers());
});

// --- API Keys ---
app.get('/api/apikeys', (req, res) => {
  res.json(db.getApiKeys());
});

app.post('/api/apikeys', (req, res) => {
  const { name, permissions } = req.body;
  if (!name) return res.status(400).json({ error: 'Nome da chave é obrigatório' });
  const result = db.createApiKey(name, permissions || ['*']);
  res.status(201).json(result);
});

app.delete('/api/apikeys/:id', (req, res) => {
  const success = db.deleteApiKey(req.params.id);
  if (!success) return res.status(404).json({ error: 'Chave não encontrada' });
  res.json({ message: 'Chave removida com sucesso' });
});

// --- Logs & Health ---
app.get('/api/logs', (req, res) => {
  res.json(db.getLogs());
});

app.get('/api/system/sqlite-status', (req, res) => {
  res.json(db.getSqliteDiagnostics());
});

app.post('/api/system/sqlite-reinstall', (req, res) => {
  res.json(db.reinitializeSqlite());
});

app.get('/api/health', (req, res) => {
  const sqlite = db.getSqliteDiagnostics();
  res.json({
    status: 'healthy',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    memory: process.memoryUsage(),
    database: {
      engine: sqlite.sqliteEngine,
      version: sqlite.sqliteVersion,
      osType: sqlite.osType,
      osLabel: sqlite.osLabel,
      journalMode: sqlite.journalMode,
      dbPath: sqlite.dbPath
    },
    engine: {
      providers: ['baileys', 'cloud_api'],
      activeSessions: db.getInstances().filter(i => i.status === 'connected').length
    }
  });
});

// ==========================================
// AUTHENTICATION ENDPOINTS
// ==========================================

// Login
app.post('/api/auth/login', rateLimit(10, 60000), async (req, res) => {
  try {
    const { email, password } = req.body as LoginRequest;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email e senha são obrigatórios' });
    }

    const user = db.verifyPassword(email, password);
    if (!user) {
      db.addLog('warn', 'auth', `Tentativa de login falhou para ${email}`);
      return res.status(401).json({ error: 'Credenciais inválidas' });
    }

    // Create session (without auto-save)
    const session = db.createAuthSessionNoSave(user.id, req.ip, req.get('user-agent'));
    const accessToken = generateAccessToken({ sub: user.id, email: user.email, role: user.role });
    const refreshToken = session.refreshToken;

    // Update last login (without auto-save)
    db.updateAuthUserLastLoginNoSave(user.id);

    // Add log (without auto-save)
    db.addLogNoSave('info', 'auth', `Login bem-sucedido: ${user.email} (${user.role})`);

    // Single save for all operations
    db.persist();

    const { passwordHash, ...userWithoutPassword } = user;
    const response: AuthResponse = {
      user: userWithoutPassword as any,
      accessToken,
      refreshToken,
      expiresIn: 15 * 60
    };

    res.json(response);
  } catch (err: any) {
    console.error('[Auth] Login error:', err);
    res.status(500).json({ error: 'Erro interno do servidor' });
  }
});

// Register (super_admin only)
app.post('/api/auth/register', requireAuth(['super_admin']), async (req, res) => {
  try {
    const { name, email, password, role } = req.body as RegisterRequest;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Nome, email e senha são obrigatórios' });
    }

    const existing = db.getAuthUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'Email já cadastrado' });
    }

    const validRoles: UserRole[] = ['super_admin', 'admin', 'supervisor', 'agent'];
    const userRole = role && validRoles.includes(role) ? role : 'agent';

    const user = db.createAuthUser({ name, email, password, role: userRole });
    db.addLog('info', 'auth', `Usuário criado: ${user.email} (${user.role}) por ${(req as any).auth.user.email}`);

    const { passwordHash, ...userWithoutPassword } = user;
    res.status(201).json(userWithoutPassword);
  } catch (err: any) {
    console.error('[Auth] Register error:', err);
    res.status(500).json({ error: 'Erro interno do servidor' });
  }
});

// Refresh token
app.post('/api/auth/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      return res.status(400).json({ error: 'Refresh token é obrigatório' });
    }

    const session = db.getAuthSessionByRefreshToken(refreshToken);
    if (!session) {
      return res.status(401).json({ error: 'Refresh token inválido ou expirado' });
    }

    const user = db.getAuthUser(session.userId);
    if (!user || user.status !== 'active') {
      return res.status(401).json({ error: 'Usuário inválido' });
    }

    // Delete old session and create new one
    db.deleteAuthSession(session.token);
    const newSession = db.createAuthSession(user.id, req.ip, req.get('user-agent'));
    const accessToken = generateAccessToken({ sub: user.id, email: user.email, role: user.role });

    const { passwordHash, ...userWithoutPassword } = user;
    res.json({
      user: userWithoutPassword,
      accessToken,
      refreshToken: newSession.refreshToken,
      expiresIn: 15 * 60
    });
  } catch (err: any) {
    console.error('[Auth] Refresh error:', err);
    res.status(500).json({ error: 'Erro interno do servidor' });
  }
});

// Logout
app.post('/api/auth/logout', requireAuth(), async (req, res) => {
  try {
    const auth = (req as any).auth;
    db.deleteAuthSession(auth.session.token);
    db.addLog('info', 'auth', `Logout: ${auth.user.email}`);
    res.json({ message: 'Logout realizado com sucesso' });
  } catch (err: any) {
    console.error('[Auth] Logout error:', err);
    res.status(500).json({ error: 'Erro interno do servidor' });
  }
});

// Get current user
app.get('/api/auth/me', requireAuth(), async (req, res) => {
  try {
    const auth = (req as any).auth;
    const { passwordHash, ...userWithoutPassword } = auth.user;
    res.json({ user: userWithoutPassword, session: { expiresAt: auth.session.expiresAt } });
  } catch (err: any) {
    console.error('[Auth] Me error:', err);
    res.status(500).json({ error: 'Erro interno do servidor' });
  }
});

// Change password
app.post('/api/auth/change-password', requireAuth(), async (req, res) => {
  try {
    const auth = (req as any).auth;
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Senha atual e nova senha são obrigatórias' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'A nova senha deve ter pelo menos 8 caracteres' });
    }

    const valid = verifyPassword(currentPassword, auth.user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'Senha atual incorreta' });
    }

    const newHash = hashPassword(newPassword);
    db.updateAuthUser(auth.user.id, { passwordHash: newHash });
    db.addLog('info', 'auth', `Senha alterada: ${auth.user.email}`);
    res.json({ message: 'Senha alterada com sucesso' });
  } catch (err: any) {
    console.error('[Auth] Change password error:', err);
    res.status(500).json({ error: 'Erro interno do servidor' });
  }
});

// List users (admin+)
app.get('/api/auth/users', requireAuth(['super_admin', 'admin']), (req, res) => {
  const users = db.getAuthUsers().map(u => {
    const { passwordHash, ...userWithoutPassword } = u;
    return userWithoutPassword;
  });
  res.json(users);
});

// Update user (super_admin only)
app.put('/api/auth/users/:id', requireAuth(['super_admin']), (req, res) => {
  const { name, email, role, status, avatar } = req.body;
  const updated = db.updateAuthUser(req.params.id, { name, email, role, status, avatar });
  if (!updated) return res.status(404).json({ error: 'Usuário não encontrado' });
  const { passwordHash, ...userWithoutPassword } = updated;
  db.addLog('info', 'auth', `Usuário atualizado: ${updated.email} por ${(req as any).auth.user.email}`);
  res.json(userWithoutPassword);
});

// Delete user (super_admin only)
app.delete('/api/auth/users/:id', requireAuth(['super_admin']), (req, res) => {
  if (req.params.id === (req as any).auth.user.id) {
    return res.status(400).json({ error: 'Não pode excluir a si mesmo' });
  }
  const success = db.deleteAuthUser(req.params.id);
  if (!success) return res.status(404).json({ error: 'Usuário não encontrado' });
  db.addLog('info', 'auth', `Usuário excluído: ${req.params.id} por ${(req as any).auth.user.email}`);
  res.json({ message: 'Usuário excluído com sucesso' });
});

// Clean expired sessions
app.post('/api/auth/clean-sessions', requireAuth(['super_admin', 'admin']), (req, res) => {
  const count = db.deleteExpiredAuthSessions();
  res.json({ cleaned: count });
});

// ==========================================
// PROTECTED API MIDDLEWARE
// ==========================================
// Apply authentication to all /api/* routes except auth and public endpoints
const publicApiPaths = [
  '/api/health',
  '/api/events',
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/refresh',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/change-password',
  '/api/auth/users',
  '/api/webhook/meta'  // Meta webhook endpoint
];

app.use('/api', (req, res, next) => {
  if (publicApiPaths.some(p => req.path.startsWith(p))) {
    return next();
  }
  // Apply auth middleware
  requireAuth()(req, res, next);
});

// ==========================================
// VITE DEV SERVER OR STATIC ASSETS
// ==========================================
async function startServer() {
  if (!isProduction) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });

    app.use(vite.middlewares);

    app.use('*', async (req, res, next) => {
      const url = req.originalUrl;
      try {
        let template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e: any) {
        vite.ssrFixStacktrace(e);
        next(e);
      }
    });
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[WA Connect] Server running on http://0.0.0.0:${PORT} in ${isProduction ? 'production' : 'development'} mode`);
  });
}

startServer().catch(err => {
  console.error('[WA Connect] Startup failed:', err);
});
