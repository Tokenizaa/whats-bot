import { Router } from 'express';
import { requireAuth, requirePermission } from '../auth';
import type { CrmOrchestrator } from '../crm-orchestrator';
import type { db as DatabaseServiceInstance } from '../db';
import { ConnectionAttemptConflictError } from './session-manager';
import { InvalidRecipientError } from './recipient-resolver';
import { InstanceNotConnectedError } from './message-service';
import type { IWhatsAppProvider } from './types';

export interface WhatsAppApiAdapterDeps {
  provider: IWhatsAppProvider;
  db: typeof DatabaseServiceInstance;
  orchestrator: CrmOrchestrator;
}

export function createWhatsAppApiRouter(deps: WhatsAppApiAdapterDeps): Router {
  const { provider, db, orchestrator } = deps;
  const router = Router();

  const mergeInstanceWithRuntime = (instanceId: string) => {
    const record = db.getInstance(instanceId);
    if (!record) return null;
    const runtime = provider.getInstanceState(instanceId);
    return {
      ...record,
      status: runtime.status,
      qrCode: runtime.qrCode,
      qrExpiresAt: runtime.qrExpiresAt,
      pairingCode: runtime.pairingCode,
      pairingMethod: runtime.pairingMethod,
      phone: runtime.phone || record.phone,
      whatsappJid: runtime.whatsappJid || record.whatsappJid,
      profileName: runtime.profileName || record.profileName,
      failureReason: runtime.failureReason,
      errorCode: runtime.errorCode,
      reconnectAttempt: runtime.reconnectAttempt ?? 0,
      lastConnectedAt: runtime.lastConnectedAt || record.lastConnectedAt
    };
  };

  router.get('/instances', (_req, res) => {
    const merged = db
      .getInstances()
      .map((inst) => mergeInstanceWithRuntime(inst.id))
      .filter(Boolean);
    res.json(merged);
  });

  router.post('/instances', requirePermission('instances', 'write'), (req, res) => {
    try {
      const { name, phone } = req.body;
      if (!name || !String(name).trim()) {
        return res.status(400).json({ error: 'Nome da instância é obrigatório' });
      }
      const inst = db.createInstance({ name, provider: 'baileys', phone });
      res.status(201).json(mergeInstanceWithRuntime(inst.id) || inst);
    } catch (err: any) {
      const message = err.message || 'Falha ao criar instância';
      if (message.includes('Já existe uma instância') || message.includes('already exists')) {
        return res.status(409).json({ error: message });
      }
      if (message.includes('pelo menos 2 caracteres')) {
        return res.status(400).json({ error: message });
      }
      db.addLog('error', 'baileys', `Falha ao criar instância: ${message}`);
      return res.status(500).json({ error: message });
    }
  });

  router.get('/instances/:id', (req, res) => {
    const merged = mergeInstanceWithRuntime(req.params.id);
    if (!merged) return res.status(404).json({ error: 'Instância não encontrada' });
    res.json(merged);
  });

  router.get('/instances/:id/status', (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) return res.status(404).json({ error: 'Instância não encontrada' });
    const snapshot = provider.getInstanceState(req.params.id);
    res.json(snapshot);
  });

  const handleStartConnection = async (instanceId: string, res: any) => {
    const record = db.getInstance(instanceId);
    if (!record) {
      return res.status(404).json({ error: 'Instância não encontrada' });
    }

    const currentState = provider.getInstanceState(instanceId);
    if (currentState.status === 'connected') {
      return res.status(200).json({
        instanceId,
        status: 'connected',
        attemptId: currentState.attemptId
      });
    }

    try {
      const result = await provider.connect(instanceId);
      return res.status(202).json(result);
    } catch (err: any) {
      if (err instanceof ConnectionAttemptConflictError) {
        return res.status(409).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: err.message || 'Falha ao iniciar conexão Baileys' });
    }
  };

  router.get('/instances/:id/qrcode', requirePermission('instances', 'write'), (req, res) => {
    void handleStartConnection(req.params.id, res);
  });

  router.post('/instances/:id/connect', requirePermission('instances', 'write'), (req, res) => {
    void handleStartConnection(req.params.id, res);
  });

  router.post('/instances/:id/pairing-code', requirePermission('instances', 'write'), async (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) return res.status(404).json({ error: 'Instância não encontrada' });

    const phoneNumber = req.body?.phoneNumber || req.body?.phone;
    if (!phoneNumber) {
      return res.status(400).json({ error: 'phoneNumber é obrigatório para gerar código de pareamento.' });
    }

    try {
      const result = await provider.requestPairingCode(req.params.id, String(phoneNumber));
      return res.status(200).json(result);
    } catch (err: any) {
      const message = err?.message || 'Falha ao solicitar código de pareamento';
      const isConflict = message.includes('já está conectada') || message.includes('já possui credenciais');
      const isBadInput = message.includes('número de telefone válido');
      return res.status(isConflict ? 409 : isBadInput ? 400 : 500).json({
        error: message,
        code: isConflict ? 'PAIRING_CONFLICT' : isBadInput ? 'INVALID_PHONE_NUMBER' : 'PAIRING_CODE_FAILED'
      });
    }
  });

  router.post('/instances/:id/disconnect', requirePermission('instances', 'write'), async (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) return res.status(404).json({ error: 'Instância não encontrada' });
    try {
      const snapshot = await provider.disconnect(req.params.id);
      res.json({ message: 'Instância desconectada com sucesso', state: snapshot });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/instances/:id/restart', requirePermission('instances', 'write'), async (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) return res.status(404).json({ error: 'Instância não encontrada' });
    try {
      const result = await provider.restart(req.params.id);
      res.status(202).json({ message: 'Reinício da instância iniciado', ...result });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/instances/:id', requirePermission('instances', 'write'), async (req, res) => {
    try {
      if (!db.getInstance(req.params.id)) {
        return res.status(404).json({ error: 'Instância não encontrada' });
      }
      await provider.removeInstance(req.params.id);
      db.deleteProviderMessagesByInstance(req.params.id);
      const success = db.deleteInstance(req.params.id);
      if (!success) return res.status(404).json({ error: 'Instância não encontrada' });
      res.json({ message: 'Instância removida com sucesso' });
    } catch (err: any) {
      console.error(`[API] Failed to delete WhatsApp instance ${req.params.id}:`, err);
      res.status(500).json({ error: 'Falha ao encerrar e excluir a instância' });
    }
  });

  // --- Messages (Baileys) ---
  router.post('/messages/send', requirePermission('contacts', 'write'), async (req, res) => {
    try {
      const { instanceId, to, text, content, type, mediaUrl, fileName } = req.body;
      const messageContent = text || content;
      if (!instanceId || !to || (!messageContent && !mediaUrl)) {
        return res.status(400).json({ error: 'Campos instanceId, to e text/mediaUrl são obrigatórios' });
      }
      const msg = await provider.sendMessage({
        instanceId,
        to,
        text: messageContent || '',
        type: type || 'text',
        mediaUrl,
        fileName
      });
      res.status(201).json(msg);
    } catch (err: any) {
      const notConnected = err instanceof InstanceNotConnectedError;
      const invalidRecipient = err instanceof InvalidRecipientError;
      res.status(notConnected ? 409 : 400).json({
        error: err.message,
        code: notConnected
          ? 'WHATSAPP_INSTANCE_NOT_CONNECTED'
          : invalidRecipient
          ? 'INVALID_RECIPIENT'
          : 'MESSAGE_SEND_FAILED'
      });
    }
  });

  router.post('/messages/send-product', requirePermission('contacts', 'write'), async (req, res) => {
    try {
      const { instanceId, to, productId } = req.body;
      if (!instanceId || !to || !productId) {
        return res.status(400).json({ error: 'instanceId, to e productId são obrigatórios' });
      }
      const prod = db.getProduct(productId);
      if (!prod) {
        return res.status(404).json({ error: 'Produto não encontrado no catálogo' });
      }
      const msg = await provider.sendMessage({
        instanceId,
        to,
        type: 'product',
        text: `Produto: ${prod.title}`,
        productData: {
          productId: prod.id,
          title: prod.title,
          price: prod.price,
          currency: prod.currency,
          imageUrl: prod.imageUrl,
          description: prod.description
        }
      });
      res.status(201).json(msg);
    } catch (err: any) {
      const notConnected = err instanceof InstanceNotConnectedError;
      res.status(notConnected ? 409 : 400).json({
        error: err.message,
        code: notConnected ? 'WHATSAPP_INSTANCE_NOT_CONNECTED' : 'MESSAGE_SEND_FAILED'
      });
    }
  });

  router.post('/messages/send-interactive', requirePermission('contacts', 'write'), async (req, res) => {
    try {
      const { instanceId, to, interactiveData } = req.body;
      if (!instanceId || !to || !interactiveData) {
        return res.status(400).json({ error: 'instanceId, to e interactiveData são obrigatórios' });
      }
      const msg = await provider.sendMessage({
        instanceId,
        to,
        type: 'interactive',
        text: interactiveData.header || 'Escolha uma opção:',
        interactiveData
      });
      res.status(201).json(msg);
    } catch (err: any) {
      const notConnected = err instanceof InstanceNotConnectedError;
      res.status(notConnected ? 409 : 400).json({
        error: err.message,
        code: notConnected ? 'WHATSAPP_INSTANCE_NOT_CONNECTED' : 'MESSAGE_SEND_FAILED'
      });
    }
  });

  router.post('/messages/simulate-incoming', requireAuth(['super_admin', 'admin']), async (req, res) => {
    try {
      const { instanceId, from, name, content, type, mediaUrl } = req.body;
      if (!instanceId || !from || !content) {
        return res.status(400).json({ error: 'Campos instanceId, from e content são obrigatórios' });
      }
      const isLid = String(from).includes('@lid');
      const chatJid = String(from).includes('@') ? String(from) : `${String(from).replace(/\D/g, '')}@s.whatsapp.net`;
      const displayPhone = isLid ? `LID:${chatJid.split('@')[0]}` : chatJid.split('@')[0];

      const msg = await orchestrator.handleIncomingConversationMessage({
        instanceId,
        chatJid,
        senderPhone: isLid ? undefined : displayPhone,
        displayPhone,
        pushName: name || 'Contato Teste',
        content,
        type: type || 'text',
        mediaUrl
      });
      res.status(201).json(msg);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/messages/:conversationId', (req, res) => {
    const messages = db.getMessages(req.params.conversationId);
    res.json(messages);
  });

  return router;
}
