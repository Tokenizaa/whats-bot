import { Router } from 'express';
import type { ChatMessage, MessageType, WhatsAppInstance } from '../../types';
import { requirePermission } from '../auth';
import type { CrmOrchestrator } from '../crm-orchestrator';
import type { db as dbModule } from '../db';
import { CorruptAuthStateError, InvalidInstanceIdError } from './auth-storage';
import { InstanceNotConnectedError } from './message-service';
import { InvalidRecipientError } from './recipient-resolver';
import { ConnectionAttemptConflictError } from './session-manager';
import type { InstanceStateSnapshot, IWhatsAppProvider } from './types';

export interface WhatsAppApiRouterDeps {
  provider: IWhatsAppProvider;
  db: typeof dbModule;
  orchestrator: CrmOrchestrator;
}

function mergeInstanceView(
  record: WhatsAppInstance,
  live?: InstanceStateSnapshot
): WhatsAppInstance {
  if (!live || live.attemptId === 0) {
    return record;
  }
  return {
    ...record,
    status: live.status,
    qrCode: live.qrCode,
    qrExpiresAt: live.qrExpiresAt,
    pairingCode: live.pairingCode,
    pairingMethod: live.pairingMethod,
    phone: live.phone || record.phone,
    whatsappJid: live.whatsappJid || record.whatsappJid,
    profileName: live.profileName || record.profileName,
    lastConnectedAt: live.lastConnectedAt || record.lastConnectedAt,
    failureReason: live.failureReason,
    errorCode: live.errorCode,
    reconnectAttempt: live.reconnectAttempt
  };
}

function mapErrorToHttp(err: unknown): { status: number; message: string; code?: string } {
  if (err instanceof InvalidInstanceIdError || err instanceof InvalidRecipientError) {
    return { status: 400, message: err.message, code: 'BAD_REQUEST' };
  }
  if (err instanceof ConnectionAttemptConflictError) {
    return { status: 409, message: err.message, code: 'CONNECT_IN_PROGRESS' };
  }
  if (err instanceof InstanceNotConnectedError) {
    return { status: 409, message: err.message, code: 'INSTANCE_NOT_CONNECTED' };
  }
  if (err instanceof CorruptAuthStateError) {
    return { status: 500, message: err.message, code: 'CORRUPT_AUTH_STATE' };
  }
  return {
    status: 500,
    message: err instanceof Error ? err.message : 'Erro interno no provedor WhatsApp.'
  };
}

export function createWhatsAppApiRouter(deps: WhatsAppApiRouterDeps): Router {
  const router = Router();
  const { provider, db, orchestrator } = deps;

  router.get('/instances', requirePermission('instances', 'read'), (_req, res) => {
    const liveMap = new Map(
      provider.getAllInstanceStates().map((snap) => [snap.instanceId, snap])
    );
    const list = db.getInstances().map((inst) => mergeInstanceView(inst, liveMap.get(inst.id)));
    res.json(list);
  });

  router.post('/instances', requirePermission('instances', 'write'), (req, res) => {
    const { name, phone } = req.body as { name?: string; phone?: string };
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Nome da instância é obrigatório.' });
    }
    try {
      const created = db.createInstance({
        name: name.trim(),
        provider: 'baileys',
        phone: phone?.trim() || undefined
      });
      return res.status(201).json(created);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao criar instância.';
      const status = msg.includes('Já existe') ? 409 : 400;
      return res.status(status).json({ error: msg });
    }
  });

  router.get('/instances/:id', requirePermission('instances', 'read'), (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) {
      return res.status(404).json({ error: 'Instância não encontrada.' });
    }
    res.json(mergeInstanceView(record, provider.getInstanceState(record.id)));
  });

  router.get('/instances/:id/status', requirePermission('instances', 'read'), (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) {
      return res.status(404).json({ error: 'Instância não encontrada.' });
    }
    res.json(mergeInstanceView(record, provider.getInstanceState(record.id)));
  });

  router.get('/instances/:id/qrcode', requirePermission('instances', 'read'), (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) {
      return res.status(404).json({ error: 'Instância não encontrada.' });
    }
    const merged = mergeInstanceView(record, provider.getInstanceState(record.id));
    res.json({
      instanceId: merged.id,
      status: merged.status,
      qrCode: merged.qrCode || null,
      qrExpiresAt: merged.qrExpiresAt || null,
      pairingCode: merged.pairingCode || null
    });
  });

  router.post('/instances/:id/connect', requirePermission('instances', 'write'), async (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) {
      return res.status(404).json({ error: 'Instância não encontrada.' });
    }
    try {
      const result = await provider.connect(record.id);
      return res.status(202).json(result);
    } catch (err) {
      const mapped = mapErrorToHttp(err);
      return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
    }
  });

  router.post(
    '/instances/:id/pairing-code',
    requirePermission('instances', 'write'),
    async (req, res) => {
      const record = db.getInstance(req.params.id);
      if (!record) {
        return res.status(404).json({ error: 'Instância não encontrada.' });
      }
      const { phoneNumber } = req.body as { phoneNumber?: string };
      if (!phoneNumber || typeof phoneNumber !== 'string') {
        return res.status(400).json({ error: 'Número de telefone (phoneNumber) é obrigatório.' });
      }
      try {
        const result = await provider.requestPairingCode(record.id, phoneNumber);
        return res.status(200).json(result);
      } catch (err) {
        const mapped = mapErrorToHttp(err);
        return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
      }
    }
  );

  router.post(
    '/instances/:id/disconnect',
    requirePermission('instances', 'write'),
    async (req, res) => {
      const record = db.getInstance(req.params.id);
      if (!record) {
        return res.status(404).json({ error: 'Instância não encontrada.' });
      }
      try {
        await provider.disconnect(record.id);
        return res.status(200).json({ instanceId: record.id, status: 'disconnected' });
      } catch (err) {
        const mapped = mapErrorToHttp(err);
        return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
      }
    }
  );

  router.post(
    '/instances/:id/restart',
    requirePermission('instances', 'write'),
    async (req, res) => {
      const record = db.getInstance(req.params.id);
      if (!record) {
        return res.status(404).json({ error: 'Instância não encontrada.' });
      }
      try {
        const result = await provider.restart(record.id);
        return res.status(202).json(result);
      } catch (err) {
        const mapped = mapErrorToHttp(err);
        return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
      }
    }
  );

  router.delete('/instances/:id', requirePermission('instances', 'write'), async (req, res) => {
    const record = db.getInstance(req.params.id);
    if (!record) {
      return res.status(404).json({ error: 'Instância não encontrada.' });
    }
    try {
      await provider.removeInstance(record.id);
      db.deleteInstance(record.id);
      return res.status(200).json({ message: 'Instância removida com sucesso.' });
    } catch (err) {
      const mapped = mapErrorToHttp(err);
      return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
    }
  });

  router.post('/messages/send', requirePermission('messages', 'write'), async (req, res) => {
    const { instanceId, to, text, type, mediaUrl, fileName } = req.body as {
      instanceId?: string;
      to?: string;
      text?: string;
      type?: MessageType;
      mediaUrl?: string;
      fileName?: string;
    };

    if (!instanceId || !to) {
      return res.status(400).json({ error: 'instanceId e destinatário (to) são obrigatórios.' });
    }
    const inst = db.getInstance(instanceId);
    if (!inst) {
      return res.status(404).json({ error: 'Instância não encontrada.' });
    }

    try {
      const sent = await provider.sendMessage({
        instanceId,
        to,
        type: type || 'text',
        text,
        mediaUrl,
        fileName
      });
      return res.status(201).json(sent.message);
    } catch (err) {
      const mapped = mapErrorToHttp(err);
      return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
    }
  });

  router.post('/messages/send-product', requirePermission('messages', 'write'), async (req, res) => {
    const { instanceId, to, productId } = req.body as {
      instanceId?: string;
      to?: string;
      productId?: string;
    };

    if (!instanceId || !to || !productId) {
      return res.status(400).json({ error: 'instanceId, to e productId são obrigatórios.' });
    }
    const product = db.getProducts().find((p) => p.id === productId);
    if (!product) {
      return res.status(404).json({ error: 'Produto não encontrado.' });
    }

    try {
      const sent = await provider.sendMessage({
        instanceId,
        to,
        type: 'product',
        productData: {
          productId: product.id,
          title: product.title,
          price: product.price,
          currency: product.currency,
          imageUrl: product.imageUrl,
          description: product.description
        }
      });
      return res.status(201).json(sent.message);
    } catch (err) {
      const mapped = mapErrorToHttp(err);
      return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
    }
  });

  router.post(
    '/messages/send-interactive',
    requirePermission('messages', 'write'),
    async (req, res) => {
      const { instanceId, to, interactiveData } = req.body as {
        instanceId?: string;
        to?: string;
        interactiveData?: ChatMessage['interactiveData'];
      };

      if (!instanceId || !to || !interactiveData) {
        return res
          .status(400)
          .json({ error: 'instanceId, to e interactiveData são obrigatórios.' });
      }

      try {
        const sent = await provider.sendMessage({
          instanceId,
          to,
          type: 'interactive',
          text: interactiveData.header || 'Selecione uma opção',
          interactiveData
        });
        return res.status(201).json(sent.message);
      } catch (err) {
        const mapped = mapErrorToHttp(err);
        return res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
      }
    }
  );

  router.post(
    '/messages/simulate-incoming',
    requirePermission('messages', 'write'),
    async (req, res) => {
      const { instanceId, from, name, content, type, mediaUrl } = req.body as {
        instanceId?: string;
        from?: string;
        name?: string;
        content?: string;
        type?: MessageType;
        mediaUrl?: string;
      };

      if (!instanceId || !from || !content) {
        return res.status(400).json({ error: 'instanceId, from e content são obrigatórios.' });
      }
      const inst = db.getInstance(instanceId);
      if (!inst) {
        return res.status(404).json({ error: 'Instância não encontrada.' });
      }

      const digits = from.replace(/\D/g, '');
      const chatJid = from.includes('@') ? from : `${digits}@s.whatsapp.net`;
      const saved = await orchestrator.handleIncomingConversationMessage({
        instanceId,
        chatJid,
        senderPhone: digits || undefined,
        displayPhone: digits || from,
        pushName: name,
        content,
        type: type || 'text',
        mediaUrl
      });

      return res.status(201).json(saved);
    }
  );

  router.get('/messages/:conversationId', requirePermission('messages', 'read'), (req, res) => {
    const messages = db.getMessages(req.params.conversationId);
    res.json(messages);
  });

  return router;
}
