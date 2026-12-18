import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createAppContext, type AppContext } from './src/server/app-context.ts';
import type { LogLevel, UserDTO, UserRole } from './src/shared/contracts.ts';

declare global {
  namespace Express {
    interface Request {
      authUser?: UserDTO;
      authToken?: string;
    }
  }
}

export function createExpressApp(ctx: AppContext) {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = new Set(
    (process.env.CORS_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  );

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Vary', 'Origin');

    const origin = req.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization,Content-Type,X-Instance-Id,X-File-Name'
      );
      res.setHeader('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS' && origin && allowedOrigins.has(origin)) {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/api/media/upload', express.raw({ type: '*/*', limit: '16mb' }));
  app.use(express.json({ limit: '2mb' }));

  const extractBearer = (req: Request): string => {
    const authHeader = req.headers.authorization;
    if (authHeader && /^Bearer\s+/i.test(authHeader)) {
      return authHeader.replace(/^Bearer\s+/i, '').trim();
    }
    return '';
  };

  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearer(req);
    const user = ctx.identity.authenticateToken(token);
    if (!user) {
      res.status(401).json({ error: 'Não autenticado.' });
      return;
    }
    req.authUser = user;
    req.authToken = token;
    next();
  };

  const requireRole = (...roles: UserRole[]) => {
    return (req: Request, res: Response, next: NextFunction) => {
      if (!req.authUser || !roles.includes(req.authUser.role)) {
        res.status(403).json({ error: 'Permissão insuficiente.' });
        return;
      }
      next();
    };
  };

  // --- Health & Public Auth Bootstrap ---
  app.get('/api/health', (req, res) => {
    const token = extractBearer(req);
    const user = token ? ctx.identity.authenticateToken(token) : null;
    const report = ctx.operations.getHealthReport({
      activeWsClients: ctx.wsHub.getActiveClientCount(),
      activeSockets: ctx.motor.getActiveSocketCount(),
    });

    if (!user) {
      res.status(report.status === 'healthy' ? 200 : 503).json({
        status: report.status,
        timestamp: report.timestamp,
        uptimeSeconds: report.uptimeSeconds,
        databaseOk: report.database.ok,
      });
      return;
    }

    res.status(report.status === 'healthy' ? 200 : 503).json(report);
  });

  app.get('/api/auth/setup-status', (_req, res) => {
    res.json(ctx.identity.getSetupStatus());
  });

  app.post('/api/auth/setup-admin', async (req, res) => {
    try {
      const { name, email, password } = req.body ?? {};
      const session = await ctx.identity.bootstrapInitialAdmin({
        name: String(name ?? ''),
        email: String(email ?? ''),
        password: String(password ?? ''),
        userAgent: req.headers['user-agent'],
      });
      res.status(201).json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao configurar admin.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const { email, password } = req.body ?? {};
      const session = await ctx.identity.login({
        email: String(email ?? ''),
        password: String(password ?? ''),
        userAgent: req.headers['user-agent'],
      });
      res.json(session);
    } catch (err) {
      res.status(401).json({ error: err instanceof Error ? err.message : 'Falha de autenticação.' });
    }
  });

  app.post('/api/auth/logout', requireAuth, (req, res) => {
    if (req.authToken) {
      ctx.identity.logout(req.authToken);
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.authUser });
  });

  // --- Users & RBAC ---
  app.get('/api/users', requireAuth, requireRole('admin'), (_req, res) => {
    res.json({ users: ctx.identity.listUsers() });
  });

  app.post('/api/users', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const { name, email, password, role } = req.body ?? {};
      const user = await ctx.identity.createUser(req.authUser!, {
        name: String(name ?? ''),
        email: String(email ?? ''),
        password: String(password ?? ''),
        role: role as UserRole,
      });
      res.status(201).json({ user });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao criar usuário.' });
    }
  });

  app.patch('/api/users/:id', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const { name, role, isActive, password } = req.body ?? {};
      const user = await ctx.identity.updateUser(req.authUser!, String(req.params.id), {
        name: typeof name === 'string' ? name : undefined,
        role: role as UserRole | undefined,
        isActive: typeof isActive === 'boolean' ? isActive : undefined,
        password: typeof password === 'string' && password.length > 0 ? password : undefined,
      });
      res.json({ user });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao atualizar usuário.' });
    }
  });

  // --- Instances ---
  app.get('/api/instances', requireAuth, (req, res) => {
    res.json({ instances: ctx.instances.listInstancesForUser(req.authUser!) });
  });

  app.post('/api/instances', requireAuth, requireRole('admin', 'operator'), (req, res) => {
    try {
      const instance = ctx.instances.createInstance(req.authUser!, {
        name: String(req.body?.name ?? ''),
      });
      ctx.wsHub.broadcastForInstance(instance.id, { type: 'instance.updated', instance });
      res.status(201).json({ instance });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao criar instância.' });
    }
  });

  app.get('/api/instances/:id', requireAuth, (req, res) => {
    const id = String(req.params.id);
    if (!ctx.identity.canAccessInstance(req.authUser!, id, 'read')) {
      res.status(403).json({ error: 'Acesso negado à instância.' });
      return;
    }
    const instance = ctx.instances.getInstanceById(id);
    if (!instance) {
      res.status(404).json({ error: 'Instância não encontrada.' });
      return;
    }
    res.json({ instance });
  });

  app.post('/api/instances/:id/connect', requireAuth, async (req, res) => {
    try {
      const instance = await ctx.instances.connect(req.authUser!, String(req.params.id));
      res.json({ instance });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao conectar instância.';
      res.status(msg.includes('permissão') ? 403 : 400).json({ error: msg });
    }
  });

  app.post('/api/instances/:id/disconnect', requireAuth, async (req, res) => {
    try {
      const logout = Boolean(req.body?.logout);
      const instance = await ctx.instances.disconnect(req.authUser!, String(req.params.id), logout);
      res.json({ instance });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao desconectar instância.';
      res.status(msg.includes('permissão') ? 403 : 400).json({ error: msg });
    }
  });

  app.delete('/api/instances/:id', requireAuth, async (req, res) => {
    const id = String(req.params.id);
    try {
      if (!ctx.identity.canAccessInstance(req.authUser!, id, 'manage')) {
        res.status(403).json({ error: 'Sem permissão para excluir instância.' });
        return;
      }
      await ctx.instances.deleteInstance(req.authUser!, id);
      ctx.wsHub.broadcastForInstance(id, { type: 'instance.deleted', instanceId: id });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao excluir instância.' });
    }
  });

  app.get('/api/instances/:id/access', requireAuth, requireRole('admin'), (req, res) => {
    res.json({ access: ctx.instances.listInstanceAccess(String(req.params.id)) });
  });

  app.post('/api/instances/:id/access', requireAuth, requireRole('admin'), (req, res) => {
    try {
      const access = ctx.instances.grantInstanceAccess(
        req.authUser!,
        String(req.params.id),
        String(req.body?.userId ?? ''),
        req.body?.permission ?? 'send'
      );
      res.json({ access });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao conceder acesso.' });
    }
  });

  app.delete('/api/instances/:id/access/:userId', requireAuth, requireRole('admin'), (req, res) => {
    const access = ctx.instances.revokeInstanceAccess(
      req.authUser!,
      String(req.params.id),
      String(req.params.userId)
    );
    res.json({ access });
  });

  // --- Conversations & Messages ---
  app.get('/api/conversations', requireAuth, (req, res) => {
    const accessible = ctx.identity.listAccessibleInstanceIds(req.authUser!);
    const filterInstanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const targetIds = filterInstanceId
      ? accessible.filter((id) => id === filterInstanceId)
      : accessible;
    res.json({ conversations: ctx.messages.listConversations(targetIds, search) });
  });

  app.post('/api/conversations', requireAuth, (req, res) => {
    const instanceId = String(req.body?.instanceId ?? '');
    if (!ctx.identity.canAccessInstance(req.authUser!, instanceId, 'send')) {
      res.status(403).json({ error: 'Sem permissão para iniciar conversa nesta instância.' });
      return;
    }
    try {
      const conversation = ctx.messages.ensureConversation({
        instanceId,
        target: String(req.body?.target ?? ''),
        displayName: typeof req.body?.displayName === 'string' ? req.body.displayName : undefined,
      });
      res.status(201).json({ conversation });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao abrir conversa.' });
    }
  });

  app.post('/api/conversations/:id/read', requireAuth, (req, res) => {
    const conv = ctx.messages.getConversationById(String(req.params.id));
    if (!conv || !ctx.identity.canAccessInstance(req.authUser!, conv.instanceId, 'read')) {
      res.status(404).json({ error: 'Conversa não encontrada.' });
      return;
    }
    const updated = ctx.messages.markConversationRead(conv.id);
    res.json({ conversation: updated });
  });

  app.get('/api/conversations/:id/messages', requireAuth, (req, res) => {
    const conv = ctx.messages.getConversationById(String(req.params.id));
    if (!conv || !ctx.identity.canAccessInstance(req.authUser!, conv.instanceId, 'read')) {
      res.status(404).json({ error: 'Conversa não encontrada.' });
      return;
    }
    const limit = req.query.limit ? Number(req.query.limit) : 200;
    res.json({ messages: ctx.messages.listMessages(conv.id, limit) });
  });

  app.post('/api/messages/send', requireAuth, async (req, res) => {
    const instanceId = String(req.body?.instanceId ?? '');
    if (!ctx.identity.canAccessInstance(req.authUser!, instanceId, 'send')) {
      res.status(403).json({ error: 'Sem permissão para enviar nesta instância.' });
      return;
    }
    try {
      const message = await ctx.messages.sendOutbound(
        {
          instanceId,
          target: String(req.body?.target ?? ''),
          body: String(req.body?.body ?? ''),
          mediaId: typeof req.body?.mediaId === 'string' ? req.body.mediaId : null,
          conversationId:
            typeof req.body?.conversationId === 'string' ? req.body.conversationId : undefined,
        },
        (payload) => ctx.motor.sendViaInstance(payload)
      );
      res.status(message.state === 'failed' ? 502 : 201).json({ message });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao enviar mensagem.' });
    }
  });

  app.get('/api/messages/:id/transitions', requireAuth, (req, res) => {
    const msg = ctx.messages.getMessageById(String(req.params.id));
    if (!msg || !ctx.identity.canAccessInstance(req.authUser!, msg.instanceId, 'read')) {
      res.status(404).json({ error: 'Mensagem não encontrada.' });
      return;
    }
    res.json({ transitions: ctx.messages.getMessageTransitions(msg.id) });
  });

  // --- Media Upload & Download ---
  app.post('/api/media/upload', requireAuth, (req, res) => {
    const instanceId = String(req.headers['x-instance-id'] ?? '');
    if (!ctx.identity.canAccessInstance(req.authUser!, instanceId, 'send')) {
      res.status(403).json({ error: 'Sem permissão para enviar mídia nesta instância.' });
      return;
    }
    try {
      const rawBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const originalName = decodeURIComponent(String(req.headers['x-file-name'] ?? 'arquivo'));
      const mimeType = String(req.headers['content-type'] ?? 'application/octet-stream');
      const media = ctx.mediaStorage.saveBuffer({
        instanceId,
        buffer: rawBuffer,
        originalName,
        mimeType,
      });
      res.status(201).json({ media });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Falha no upload de mídia.' });
    }
  });

  app.get('/api/media/:id', requireAuth, (req, res) => {
    const loaded = ctx.mediaStorage.readMediaBytes(String(req.params.id));
    if (!loaded) {
      res.status(404).json({ error: 'Mídia não encontrada.' });
      return;
    }
    if (!ctx.identity.canAccessInstance(req.authUser!, loaded.meta.instanceId, 'read')) {
      res.status(403).json({ error: 'Acesso negado à mídia.' });
      return;
    }
    res.setHeader('Content-Type', loaded.meta.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${loaded.meta.originalName.replace(/"/g, '')}"`
    );
    res.send(loaded.buffer);
  });

  // --- Contacts ---
  app.get('/api/contacts', requireAuth, (req, res) => {
    const accessible = ctx.identity.listAccessibleInstanceIds(req.authUser!);
    const filterInstanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const targetIds = filterInstanceId
      ? accessible.filter((id) => id === filterInstanceId)
      : accessible;
    res.json({ contacts: ctx.contacts.listContacts(targetIds, search) });
  });

  app.post('/api/contacts', requireAuth, (req, res) => {
    const instanceId = String(req.body?.instanceId ?? '');
    if (!ctx.identity.canAccessInstance(req.authUser!, instanceId, 'send')) {
      res.status(403).json({ error: 'Sem permissão para criar contato nesta instância.' });
      return;
    }
    try {
      const contact = ctx.contacts.createOrUpdateManual({
        instanceId,
        target: String(req.body?.target ?? ''),
        displayName: typeof req.body?.displayName === 'string' ? req.body.displayName : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      ctx.wsHub.broadcastForInstance(instanceId, { type: 'contact.updated', contact });
      res.status(201).json({ contact });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao salvar contato.' });
    }
  });

  app.patch('/api/contacts/:id', requireAuth, (req, res) => {
    const existing = ctx.contacts.getContactById(String(req.params.id));
    if (!existing || !ctx.identity.canAccessInstance(req.authUser!, existing.instanceId, 'send')) {
      res.status(404).json({ error: 'Contato não encontrado.' });
      return;
    }
    try {
      const contact = ctx.contacts.updateContact(existing.id, {
        displayName: typeof req.body?.displayName === 'string' ? req.body.displayName : undefined,
        notes: req.body?.notes !== undefined ? (req.body.notes ? String(req.body.notes) : null) : undefined,
      });
      ctx.wsHub.broadcastForInstance(contact.instanceId, { type: 'contact.updated', contact });
      res.json({ contact });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao atualizar contato.' });
    }
  });

  // --- Operations: Metrics, Logs, Audit, Reports, Backups ---
  app.get('/api/operations/metrics', requireAuth, (req, res) => {
    const ids = ctx.identity.listAccessibleInstanceIds(req.authUser!);
    res.json({ metrics: ctx.operations.getMetrics(ids) });
  });

  app.get('/api/operations/logs', requireAuth, (req, res) => {
    const ids = ctx.identity.listAccessibleInstanceIds(req.authUser!);
    const instanceId = typeof req.query.instanceId === 'string' ? req.query.instanceId : undefined;
    if (instanceId && !ctx.identity.canAccessInstance(req.authUser!, instanceId, 'read')) {
      res.status(403).json({ error: 'Sem permissão para logs desta instância.' });
      return;
    }
    const level = typeof req.query.level === 'string' ? (req.query.level as LogLevel) : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 150;

    res.json({
      logs: ctx.operations.listSystemLogs({
        instanceIds: ids,
        isAdmin: req.authUser!.role === 'admin',
        instanceId,
        level,
        limit,
      }),
    });
  });

  app.get('/api/operations/audit', requireAuth, requireRole('admin'), (req, res) => {
    const limit = req.query.limit ? Number(req.query.limit) : 100;
    res.json({ audit: ctx.operations.listAuditLogs(limit) });
  });

  app.get('/api/operations/reports/csv', requireAuth, (req, res) => {
    const ids = ctx.identity.listAccessibleInstanceIds(req.authUser!);
    const csv = ctx.operations.exportTransitionsCsv(ids);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="waconnect-transitions.csv"');
    res.send(csv);
  });

  app.get('/api/operations/backups', requireAuth, requireRole('admin'), (_req, res) => {
    res.json({ backups: ctx.operations.listBackups() });
  });

  app.post('/api/operations/backups', requireAuth, requireRole('admin'), async (req, res) => {
    try {
      const backup = await ctx.operations.createBackup(req.authUser!);
      ctx.identity.writeAuditLog({
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'backup.created',
        targetType: 'backup',
        targetId: backup.id,
        details: { filename: backup.filename, sizeBytes: backup.sizeBytes },
      });
      res.status(201).json({ backup });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao criar backup.' });
    }
  });

  app.post('/api/operations/backups/:id/verify', requireAuth, requireRole('admin'), (req, res) => {
    const result = ctx.operations.verifyBackup(String(req.params.id));
    res.status(result.valid ? 200 : 400).json(result);
  });

  app.get('/api/operations/backups/:id/download', requireAuth, requireRole('admin'), (req, res) => {
    const found = ctx.operations.getBackupFilePath(String(req.params.id));
    if (!found) {
      res.status(404).json({ error: 'Backup não encontrado.' });
      return;
    }
    res.download(found.absPath, found.meta.filename);
  });

  return app;
}

async function startServer() {
  const ctx = createAppContext();
  const app = createExpressApp(ctx);
  const httpServer = http.createServer(app);
  ctx.wsHub.attach(httpServer);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    ctx.logger.info('server', `WA Connect iniciado na porta ${port}`, {
      context: { env: process.env.NODE_ENV ?? 'development' },
    });
    ctx.motor.recoverSessionsOnStartup().catch((err) => {
      ctx.logger.error('server', 'Falha na recuperação inicial das instâncias', {
        context: { error: err instanceof Error ? err.message : String(err) },
      });
    });
  });

  let shuttingDown = false;
  const handleSignal = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    ctx.logger.info('server', `Sinal ${signal} recebido, encerrando graciosamente`);
    await ctx.shutdown();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGINT', () => void handleSignal('SIGINT'));
  process.on('SIGTERM', () => void handleSignal('SIGTERM'));
}

const isEntrypoint = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isEntrypoint) {
  startServer().catch((err) => {
    console.error('Failed to start WA Connect server:', err);
    process.exit(1);
  });
}
