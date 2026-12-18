import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { db } from './src/server/db';
import { whatsappEngine, eventBus } from './src/server/whatsapp-engine';
import { aiService } from './src/server/ai-service';
import {
  requireAuth,
  requirePermission,
  rateLimit,
  hashPassword,
  verifyPassword,
  generateAccessToken,
  generateRefreshToken,
  verifyToken
} from './src/server/auth';
import { AuthUser, LoginRequest, RegisterRequest, AuthResponse, UserRole } from './src/types';
import { validatePublicHttpUrl } from './src/server/webhook-security';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// ==========================================
// SEGURANÇA: JWT_SECRET obrigatório em produção
// ==========================================
if (!process.env.JWT_SECRET && isProduction) {
  console.error('[SEGURANÇA] JWT_SECRET não definido. Defina a variável de ambiente JWT_SECRET antes de iniciar em produção.');
  process.exit(1);
}

// Valida força de senha mínima
function validatePasswordStrength(password: string): { valid: boolean; message?: string } {
  if (password.length < 8) {
    return { valid: false, message: 'A senha deve ter pelo menos 8 caracteres.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, message: 'A senha deve conter pelo menos uma letra maiúscula.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, message: 'A senha deve conter pelo menos uma letra minúscula.' };
  }
  if (!/[0-9]/.test(password)) {
    return { valid: false, message: 'A senha deve conter pelo menos um número.' };
  }
  return { valid: true };
}

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Request logging middleware (sem expor credenciais)
app.use((req, res, next) => {
  if (req.path.startsWith('/api') && !req.path.includes('/events') && !req.path.includes('/auth')) {
    console.log(`[API] ${req.method} ${req.path}`);
  }
  next();
});

// ==========================================
// REAL-TIME SERVER-SENT EVENTS (SSE)
// ==========================================
app.get('/api/events', async (req, res) => {
  // O EventSource nativo do navegador não suporta headers customizados.
  // O token de autenticação é passado via query string (?token=xxx).
  // Não logar o token para evitar vazamento em logs.
  const token = typeof req.query.token === 'string' ? req.query.token : undefined;

  if (!token) {
    return res.status(401).json({ error: 'Não autenticado', code: 'UNAUTHORIZED' });
  }

  // Valida o token JWT usando verifyToken do auth.ts
  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({ error: 'Token inválido ou expirado', code: 'UNAUTHORIZED' });
  }

  const user = db.getAuthUser(payload.sub);
  if (!user || user.status !== 'active') {
    return res.status(401).json({ error: 'Usuário inválido', code: 'UNAUTHORIZED' });
  }

  // Busca sessão ativa para o usuário
  const sessions = db.getAuthSessionsByUserId(payload.sub);
  const session = sessions.find(s => new Date(s.expiresAt) > new Date());
  if (!session) {
    return res.status(401).json({ error: 'Sessão expirada', code: 'UNAUTHORIZED' });
  }

  (req as any).auth = { user, session };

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
// AUTH STATUS (público - sem autenticação)
// ==========================================
// Usado pelo frontend para decidir entre tela de login e setup inicial.
app.get('/api/auth/status', (req, res) => {
  try {
    const needsSetup = !db.hasAnyAuthUser();
    res.json({ needsSetup });
  } catch (err: any) {
    console.error('[Auth] Status error:', err.message);
    // Em caso de erro, não interpretar como ausência de usuários.
    // Retornar needsSetup=false para não exibir setup incorretamente.
    res.status(500).json({ error: 'Erro interno do servidor', code: 'INTERNAL_ERROR' });
  }
});

// ==========================================
// AUTHENTICATION ENDPOINTS (públicos)
// ==========================================

// Setup do primeiro administrador (exigido quando não existe nenhum usuário auth)
app.post('/api/auth/setup-first-admin', rateLimit(5, 300000), async (req, res) => {
  try {
    if (db.hasAnyAuthUser()) {
      return res.status(403).json({ error: 'Administrador já configurado. Use /api/auth/login.' });
    }

    const { name, email, password } = req.body as { name?: string; email?: string; password?: string };
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Nome, email e senha são obrigatórios.' });
    }

    const strength = validatePasswordStrength(password);
    if (!strength.valid) {
      return res.status(400).json({ error: strength.message });
    }

    const existing = db.getAuthUserByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'Email já cadastrado.' });
    }

    const user = db.createAuthUser({ name, email, password, role: 'super_admin', mustChangePassword: false });
    db.addLog('info', 'auth', `Primeiro administrador configurado: ${user.email}`);

    const { passwordHash, ...userWithoutPassword } = user;
    res.status(201).json({
      message: 'Primeiro administrador configurado com sucesso.',
      user: userWithoutPassword
    });
  } catch (err: any) {
    console.error('[Auth] Setup first admin error:', err.message);
    res.status(500).json({ error: 'Erro interno do servidor' });
  }
});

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

    const session = db.createAuthSession(user.id, req.ip, req.get('user-agent'));
    const accessToken = generateAccessToken({ sub: user.id, email: user.email, role: user.role, sid: session.id });
    const refreshToken = session.refreshToken;

    db.updateAuthUserLastLogin(user.id);
    db.addLog('info', 'auth', `Login bem-sucedido: ${user.email} (${user.role})`);

    const { passwordHash, ...userWithoutPassword } = user;
    const response: AuthResponse = {
      user: userWithoutPassword as any,
      accessToken,
      refreshToken,
      expiresIn: 15 * 60
    };

    res.json(response);
  } catch (err: any) {
    console.error('[Auth] Login error:', err.message);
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

    const strength = validatePasswordStrength(password);
    if (!strength.valid) {
      return res.status(400).json({ error: strength.message });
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
    console.error('[Auth] Register error:', err.message);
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

    db.deleteAuthSession(session.token);
    const newSession = db.createAuthSession(user.id, req.ip, req.get('user-agent'));
    const accessToken = generateAccessToken({ sub: user.id, email: user.email, role: user.role, sid: newSession.id });

    const { passwordHash, ...userWithoutPassword } = user;
    res.json({
      user: userWithoutPassword,
      accessToken,
      refreshToken: newSession.refreshToken,
      expiresIn: 15 * 60
    });
  } catch (err: any) {
    console.error('[Auth] Refresh error:', err.message);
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
    console.error('[Auth] Logout error:', err.message);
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
    console.error('[Auth] Me error:', err.message);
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

    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      return res.status(400).json({ error: strength.message });
    }

    const valid = verifyPassword(currentPassword, auth.user.passwordHash);
    if (!valid) {
      return res.status(401).json({ error: 'Senha atual incorreta' });
    }

    const newHash = hashPassword(newPassword);
    db.updateAuthUser(auth.user.id, { passwordHash: newHash, mustChangePassword: false });
    db.addLog('info', 'auth', `Senha alterada: ${auth.user.email}`);
    res.json({ message: 'Senha alterada com sucesso' });
  } catch (err: any) {
    console.error('[Auth] Change password error:', err.message);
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
// PROTECTED API MIDDLEWARE (apenas rotas autenticadas)
// Todas as rotas /api abaixo exigem autenticação.
// ==========================================
app.use('/api', requireAuth(), (req, res, next) => {
  // Se não autenticado, 401
  if (!(req as any).auth) {
    return res.status(401).json({ error: 'Não autenticado', code: 'UNAUTHORIZED' });
  }
  next();
});

// ==========================================
// REST API ENDPOINTS (protegidos)
// ==========================================

// --- Instances (Baileys apenas) ---
app.get('/api/instances', (req, res) => {
  const instances = db.getInstances().map(instance => ({
    ...instance,
    status: whatsappEngine.getStatus(instance.id)
  }));
  res.json(instances);
});

app.post('/api/instances', requirePermission('instances', 'write'), (req, res) => {
  try {
    const { name, phone } = req.body;
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Nome da instância é obrigatório' });
    }
    const inst = db.createInstance({ name, provider: 'baileys', phone });
    res.status(201).json(inst);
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

app.get('/api/instances/:id', (req, res) => {
  const inst = db.getInstance(req.params.id);
  if (!inst) return res.status(404).json({ error: 'Instância não encontrada' });
  res.json({ ...inst, status: whatsappEngine.getStatus(inst.id) });
});

app.delete('/api/instances/:id', requirePermission('instances', 'write'), async (req, res) => {
  try {
    const instanceId = req.params.id;
    if (!db.getInstance(instanceId)) return res.status(404).json({ error: 'Instância não encontrada' });
    // Close Baileys socket and clean up auth files before deleting from database
    await whatsappEngine.unpair(instanceId);
    const success = db.deleteInstance(instanceId);
    if (!success) return res.status(404).json({ error: 'Instância não encontrada' });
    res.json({ message: 'Instância removida com sucesso' });
  } catch (err: any) {
    console.error(`[API] Failed to delete WhatsApp instance ${req.params.id}:`, err);
    res.status(500).json({ error: 'Falha ao encerrar e excluir a instância' });
  }
});

app.get('/api/instances/:id/qrcode', requirePermission('instances', 'write'), (req, res) => {
  startInstanceConnection(req.params.id, res);
});

// Connection is asynchronous: start the Baileys socket and return immediately.
// QR/open/error state is delivered through the existing SSE event stream.
const startInstanceConnection = (instanceId: string, res: any) => {
  if (!db.getInstance(instanceId)) {
    return res.status(404).json({ error: 'Instância não encontrada' });
  }
  if (whatsappEngine.getStatus(instanceId) === 'connected') {
    return res.status(200).json({ instanceId, status: 'connected' });
  }
  void whatsappEngine.connect(instanceId).catch((err: any) => {
    console.error(`[API] Baileys connection start failed for ${instanceId}:`, err);
  });
  return res.status(202).json({ instanceId, status: 'connecting' });
};

app.get('/api/instances/:id/qrcode', requirePermission('instances', 'write'), (req, res) => {
  startInstanceConnection(req.params.id, res);
});

app.post('/api/instances/:id/connect', requirePermission('instances', 'write'), (req, res) => {
  startInstanceConnection(req.params.id, res);
});

app.post('/api/instances/:id/confirm-pairing', requirePermission('instances', 'write'), async (req, res) => {
  try {
    const inst = await whatsappEngine.confirmPairing(req.params.id);
    res.json(inst);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/instances/:id/disconnect', requirePermission('instances', 'write'), async (req, res) => {
  try {
    // Desconectar explicitamente (desparear) - apaga credenciais
    await whatsappEngine.unpair(req.params.id);
    res.json({ message: 'Instância despareada com sucesso' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/instances/:id/restart', requirePermission('instances', 'write'), async (req, res) => {
  try {
    // Reiniciar socket preservando credenciais
    await whatsappEngine.restart(req.params.id);
    res.json({ message: 'Instância reiniciada com sucesso' });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// --- Messages (Baileys) ---
app.post('/api/messages/send', requirePermission('contacts', 'write'), async (req, res) => {
  try {
    const { instanceId, to, text, content, type, mediaUrl, fileName } = req.body;
    const messageContent = text || content;
    if (!instanceId || !to || (!messageContent && !mediaUrl)) {
      return res.status(400).json({ error: 'Campos instanceId, to e text/mediaUrl são obrigatórios' });
    }
    const msg = await whatsappEngine.sendMessage(instanceId, to, messageContent || '', type || 'text', mediaUrl, fileName);
    res.status(201).json(msg);
  } catch (err: any) {
    const notConnected = String(err.message || '').includes('não conectada') || String(err.message || '').includes('socket não está aberto') || err.message === 'Instância Baileys não conectada';
    res.status(notConnected ? 409 : 400).json({
      error: err.message,
      code: notConnected ? 'WHATSAPP_INSTANCE_NOT_CONNECTED' : 'MESSAGE_SEND_FAILED'
    });
  }
});

app.post('/api/messages/send-product', requirePermission('contacts', 'write'), async (req, res) => {
  try {
    const { instanceId, to, productId } = req.body;
    if (!instanceId || !to || !productId) {
      return res.status(400).json({ error: 'instanceId, to e productId são obrigatórios' });
    }
    const msg = await whatsappEngine.sendProduct(instanceId, to, productId);
    res.status(201).json(msg);
  } catch (err: any) {
    if (err.message === 'Instância Baileys não conectada') {
      return res.status(409).json({ error: err.message, code: 'INSTANCE_NOT_CONNECTED' });
    }
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/messages/send-interactive', requirePermission('contacts', 'write'), async (req, res) => {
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

app.post('/api/messages/simulate-incoming', requireAuth(['super_admin', 'admin']), async (req, res) => {
  try {
    const { instanceId, from, name, content, type, mediaUrl } = req.body;
    if (!instanceId || !from || !content) {
      return res.status(400).json({ error: 'Campos instanceId, from e content são obrigatórios' });
    }
    const msg = await whatsappEngine.receiveIncomingMessage(instanceId, from, name || 'Contato Teste', content, type || 'text', mediaUrl);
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

app.post('/api/catalog', requirePermission('catalog', 'write'), (req, res) => {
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

app.put('/api/catalog/:id', requirePermission('catalog', 'write'), (req, res) => {
  const updated = db.updateProduct(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Produto não encontrado' });
  whatsappEngine.broadcast('catalog.updated', updated);
  res.json(updated);
});

app.delete('/api/catalog/:id', requirePermission('catalog', 'write'), (req, res) => {
  const success = db.deleteProduct(req.params.id);
  if (!success) return res.status(404).json({ error: 'Produto não encontrado' });
  res.json({ message: 'Produto excluído do catálogo' });
});

// --- Campaigns (Baileys) ---
app.get('/api/campaigns', (req, res) => {
  res.json(db.getCampaigns());
});

app.post('/api/campaigns', requirePermission('campaigns', 'write'), (req, res) => {
  const { name, message, instanceId, targetTags } = req.body;
  if (!name || !message || !instanceId) {
    return res.status(400).json({ error: 'Nome, mensagem e instanceId são obrigatórios' });
  }
  const inst = db.getInstance(instanceId);
  if (!inst) return res.status(404).json({ error: 'Instância não encontrada' });

  const tags = Array.isArray(targetTags) ? targetTags : [];
  const contacts = db.getContacts().filter(c =>
    c.optInStatus === 'OPT_IN' && (tags.length === 0 || tags.some((tag: string) => c.tags.includes(tag)))
  );

  const camp = db.createCampaign({
    name,
    message,
    instanceId,
    status: 'scheduled',
    audienceCount: contacts.length,
    targetTags: tags
  });
  res.status(201).json(camp);
});

app.post('/api/campaigns/:id/start', requirePermission('campaigns', 'write'), async (req, res) => {
  const camp = db.getCampaigns().find(c => c.id === req.params.id);
  if (!camp) return res.status(404).json({ error: 'Campanha não encontrada' });
  if (camp.status === 'running' || camp.status === 'completed') {
    return res.status(409).json({ error: 'Esta campanha já foi iniciada ou concluída' });
  }
  if (whatsappEngine.getStatus(camp.instanceId) !== 'connected') {
    return res.status(409).json({ error: 'A instância WhatsApp da campanha não está conectada' });
  }

  db.updateCampaign(camp.id, { status: 'running' });
  whatsappEngine.broadcast('campaign.updated', { id: camp.id, status: 'running' });

  const tags: string[] = camp.targetTags || [];
  const contacts = db.getContacts().filter(c =>
    c.optInStatus === 'OPT_IN' && (tags.length === 0 || tags.some(tag => c.tags.includes(tag)))
  );
  let sent = 0;
  let failed = 0;

  for (const contact of contacts) {
    try {
      await whatsappEngine.sendMessage(camp.instanceId, contact.whatsappJid || contact.phone, camp.message, 'text');
      sent++;
    } catch (err) {
      failed++;
      db.addLog('error', 'campaign', `Falha no envio da campanha "${camp.name}" para o contato ${contact.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const updated = db.updateCampaign(camp.id, {
    status: 'completed',
    sentCount: sent,
    deliveredCount: 0,
    readCount: 0,
    failedCount: failed,
    audienceCount: contacts.length
  });
  whatsappEngine.broadcast('campaign.updated', updated);
  db.addLog('info', 'campaign', `Campanha "${camp.name}" concluída: ${sent} aceitas pelo socket, ${failed} falhas.`);

  res.json({ message: 'Disparo de campanha concluído', campaign: updated });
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

app.post('/api/conversations/:id/assign', requirePermission('contacts', 'write'), (req, res) => {
  const { agentId, agentName } = req.body;
  const updated = db.updateConversation(req.params.id, {
    assignedAgentId: agentId,
    assignedAgentName: agentName
  });
  if (!updated) return res.status(404).json({ error: 'Conversa não encontrada' });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/status', requirePermission('contacts', 'write'), (req, res) => {
  const { status } = req.body;
  const updated = db.updateConversation(req.params.id, { status });
  if (!updated) return res.status(404).json({ error: 'Conversa não encontrada' });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/read', requirePermission('contacts', 'write'), (req, res) => {
  const updated = db.updateConversation(req.params.id, { unreadCount: 0 });
  if (!updated) return res.status(404).json({ error: 'Conversa não encontrada' });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/favorite', requirePermission('contacts', 'write'), (req, res) => {
  const conv = db.getConversation(req.params.id);
  if (!conv) return res.status(404).json({ error: 'Conversa não encontrada' });
  const updated = db.updateConversation(req.params.id, { isFavorite: !conv.isFavorite });
  whatsappEngine.broadcast('conversation.updated', updated);
  res.json(updated);
});

app.post('/api/conversations/:id/archive', requirePermission('contacts', 'write'), (req, res) => {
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

app.post('/api/contacts', requirePermission('contacts', 'write'), (req, res) => {
  const { name, phone, email, company, tags, notes, source, optInStatus } = req.body;
  if (!name || !phone) {
    return res.status(400).json({ error: 'Nome e telefone são obrigatórios' });
  }
  const contact = db.createContact({ name, phone, email, company, tags, notes, source, optInStatus });
  whatsappEngine.broadcast('contact.created', contact);
  res.status(201).json(contact);
});

app.put('/api/contacts/:id', requirePermission('contacts', 'write'), (req, res) => {
  const updated = db.updateContact(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Contato não encontrado' });
  whatsappEngine.broadcast('contact.updated', updated);
  res.json(updated);
});

app.delete('/api/contacts/:id', requirePermission('contacts', 'write'), (req, res) => {
  const success = db.deleteContact(req.params.id);
  if (!success) return res.status(404).json({ error: 'Contato não encontrado' });
  res.json({ message: 'Contato excluído com sucesso' });
});

app.post('/api/contacts/import', requirePermission('contacts', 'write'), (req, res) => {
  const { contacts } = req.body;
  if (!Array.isArray(contacts)) {
    return res.status(400).json({ error: 'Lista de contatos inválida' });
  }
  const created: any[] = [];
  contacts.forEach((item: any) => {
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

app.post('/api/leads', requirePermission('leads', 'write'), (req, res) => {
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

app.put('/api/leads/:id', requirePermission('leads', 'write'), (req, res) => {
  const updated = db.updateLead(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Lead não encontrado' });
  whatsappEngine.broadcast('lead.updated', updated);
  res.json(updated);
});

app.post('/api/leads/:id/move', requirePermission('leads', 'write'), (req, res) => {
  const { stageId } = req.body;
  if (!stageId) return res.status(400).json({ error: 'stageId é obrigatório' });
  const lead = db.moveLeadStage(req.params.id, stageId);
  if (!lead) return res.status(404).json({ error: 'Lead não encontrado' });
  whatsappEngine.broadcast('lead.moved', lead);
  whatsappEngine.dispatchWebhooks('lead.moved', lead);
  res.json(lead);
});

app.delete('/api/leads/:id', requirePermission('leads', 'write'), (req, res) => {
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

app.post('/api/automations', requirePermission('automations', 'write'), (req, res) => {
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

app.put('/api/automations/:id', requirePermission('automations', 'write'), (req, res) => {
  const updated = db.updateAutomation(req.params.id, req.body);
  if (!updated) return res.status(404).json({ error: 'Regra de automação não encontrada' });
  res.json(updated);
});

app.delete('/api/automations/:id', requirePermission('automations', 'write'), (req, res) => {
  const success = db.deleteAutomation(req.params.id);
  if (!success) return res.status(404).json({ error: 'Regra de automação não encontrada' });
  res.json({ message: 'Automação excluída com sucesso' });
});

// --- Chatbot ---
app.get('/api/chatbot', (req, res) => {
  res.json(db.getChatbotConfig());
});

app.put('/api/chatbot', requirePermission('chatbot', 'write'), (req, res) => {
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

app.post('/api/webhooks', requirePermission('webhooks', 'write'), async (req, res) => {
  const { url, description, events, secret } = req.body;
  if (!url) return res.status(400).json({ error: 'URL é obrigatória' });
  try {
    await validatePublicHttpUrl(url);
  } catch (err: any) {
    return res.status(400).json({ error: err.message || 'URL de webhook inválida' });
  }
  const wh = db.createWebhook({
    url,
    description: description || '',
    events: events || ['*'],
    secret: secret || `whsec_${crypto.randomBytes(32).toString('hex')}`,
    isActive: true
  });
  res.status(201).json(wh);
});

app.delete('/api/webhooks/:id', requirePermission('webhooks', 'write'), (req, res) => {
  const success = db.deleteWebhook(req.params.id);
  if (!success) return res.status(404).json({ error: 'Webhook não encontrado' });
  res.json({ message: 'Webhook excluído com sucesso' });
});

app.post('/api/webhooks/:id/test', requirePermission('webhooks', 'write'), async (req, res) => {
  const wh = db.getWebhooks().find(w => w.id === req.params.id);
  if (!wh) return res.status(404).json({ error: 'Webhook não encontrado' });

  if (!wh.isActive) return res.status(409).json({ error: 'Ative o webhook antes de testar' });

  const results = await whatsappEngine.dispatchWebhooks('ping.test', {
    test: true,
    webhookId: wh.id,
    timestamp: new Date().toISOString(),
    message: 'Disparo de teste da plataforma WhatsBot'
  }, wh.id);
  const delivery = results[0];

  if (!delivery?.ok) {
    return res.status(502).json({
      error: 'O endpoint não confirmou o recebimento do teste',
      delivery: delivery || null
    });
  }

  res.json({ message: 'Webhook respondeu com sucesso', webhook: wh, delivery });
});

app.get('/api/webhooks/logs', (req, res) => {
  res.json(db.getWebhookLogs());
});

// --- Analytics ---
app.get('/api/analytics', (req, res) => {
  res.json(db.getAnalyticsSummary());
});

// --- Users & Team ---
app.get('/api/users', requirePermission('users', 'read'), (req, res) => {
  res.json(db.getUsers());
});

// --- API Keys ---
app.get('/api/apikeys', requirePermission('apikeys', 'read'), (req, res) => {
  res.json(db.getApiKeys());
});

app.post('/api/apikeys', requirePermission('apikeys', 'write'), (_req, res) => {
  res.status(501).json({
    error: 'Autenticação por API key ainda não está implementada. Use um JWT de sessão obtido em /api/auth/login.'
  });
});

app.delete('/api/apikeys/:id', requirePermission('apikeys', 'write'), (req, res) => {
  const success = db.deleteApiKey(req.params.id);
  if (!success) return res.status(404).json({ error: 'Chave não encontrada' });
  res.json({ message: 'Chave removida com sucesso' });
});

// --- Logs & Health ---
app.get('/api/logs', requireAuth(), (req, res) => {
  res.json(db.getLogs());
});

app.get('/api/system/sqlite-status', requireAuth(), (req, res) => {
  res.json(db.getSqliteDiagnostics());
});

app.post('/api/system/sqlite-reinstall', requireAuth(['super_admin']), (req, res) => {
  res.json(db.reinitializeSqlite());
});

app.get('/api/health', (req, res) => {
  const sqlite = db.getSqliteDiagnostics();
  // Count actual open Baileys sockets, not just database status
  const activeSessions = Array.from(whatsappEngine['baileysSessions'].values()).filter(s => s.isConnected).length;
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
      providers: ['baileys'],
      activeSessions: whatsappEngine.getActiveSessionCount()
    }
  });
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
