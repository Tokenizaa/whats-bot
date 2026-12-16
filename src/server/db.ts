import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  initializeSqliteEngine,
  buildSqliteDiagnostics,
  applySqliteSchema,
  PlatformDetectionResult
} from './sqlite-bootstrap';
import {
  WhatsAppInstance,
  Contact,
  Conversation,
  ChatMessage,
  Lead,
  Pipeline,
  AutomationRule,
  ChatbotConfig,
  WebhookEndpoint,
  WebhookLog,
  SystemUser,
  ApiKey,
  SystemLogEntry,
  AnalyticsSummary,
  ProductItem,
  WhatsAppTemplate,
  WhatsAppFlow,
  Campaign,
  BusinessProfile,
  WabaPhoneNumber,
  SqliteEnvironmentInfo,
  AuthUser,
  AuthSession,
  UserRole
} from '../types';

interface DatabaseSchema {
  instances: WhatsAppInstance[];
  wabaPhoneNumbers: WabaPhoneNumber[];
  contacts: Contact[];
  conversations: Conversation[];
  messages: ChatMessage[];
  pipelines: Pipeline[];
  leads: Lead[];
  automations: AutomationRule[];
  chatbot: ChatbotConfig;
  webhooks: WebhookEndpoint[];
  webhookLogs: WebhookLog[];
  users: SystemUser[];
  authUsers: AuthUser[];
  authSessions: AuthSession[];
  apiKeys: ApiKey[];
  logs: SystemLogEntry[];
  products: ProductItem[];
  templates: WhatsAppTemplate[];
  flows: WhatsAppFlow[];
  campaigns: Campaign[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const LEGACY_JSON_FILE = path.join(DATA_DIR, 'waconnect_db.json');

const INITIAL_PIPELINE: Pipeline = {
  id: 'pipeline-default',
  name: 'Funil Comercial Padrão',
  isDefault: true,
  stages: [
    { id: 'stage-novo', title: 'Novo Lead', color: '#6366F1', order: 0 },
    { id: 'stage-primeiro-contato', title: 'Primeiro Contato', color: '#3B82F6', order: 1 },
    { id: 'stage-negociacao', title: 'Em Negociação', color: '#F59E0B', order: 2 },
    { id: 'stage-aguardando', title: 'Aguardando Resposta', color: '#EC4899', order: 3 },
    { id: 'stage-proposta', title: 'Proposta Enviada', color: '#8B5CF6', order: 4 },
    { id: 'stage-fechado', title: 'Fechado Ganho', color: '#10B981', order: 5 },
    { id: 'stage-perdido', title: 'Perdido', color: '#EF4444', order: 6 },
  ]
};

const INITIAL_USERS: SystemUser[] = [
  { id: 'user-1', name: 'Carlos Silveira', email: 'carlos@empresa.com.br', role: 'super_admin', status: 'active', avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80' },
  { id: 'user-2', name: 'Marina Fontes', email: 'marina@empresa.com.br', role: 'admin', status: 'active', avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80' },
  { id: 'user-3', name: 'Lucas Prado', email: 'lucas@empresa.com.br', role: 'supervisor', status: 'active', avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80' },
  { id: 'user-4', name: 'Beatriz Lima', email: 'beatriz@empresa.com.br', role: 'agent', status: 'active', avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=150&auto=format&fit=crop&q=80' }
];

// Password hashing utilities (PBKDF2 with SHA-256)
const SALT_LENGTH = 32;
const HASH_LENGTH = 64;
const ITERATIONS = 100000;

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(SALT_LENGTH);
  const hash = crypto.pbkdf2Sync(password, salt, ITERATIONS, HASH_LENGTH, 'sha256');
  return `${ITERATIONS}:${salt.toString('hex')}:${hash.toString('hex')}`;
}

function verifyPassword(password: string, hashedPassword: string): boolean {
  const [iterations, saltHex, hashHex] = hashedPassword.split(':');
  const salt = Buffer.from(saltHex, 'hex');
  const hash = crypto.pbkdf2Sync(password, salt, parseInt(iterations), HASH_LENGTH, 'sha256');
  return hash.toString('hex') === hashHex;
}

// Initial auth users with hashed passwords (default password: "admin123" for all)
const DEFAULT_PASSWORD_HASH = hashPassword('admin123');

const INITIAL_AUTH_USERS: AuthUser[] = [
  {
    id: 'auth-user-1',
    name: 'Carlos Silveira',
    email: 'carlos@empresa.com.br',
    role: 'super_admin',
    status: 'active',
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    passwordHash: DEFAULT_PASSWORD_HASH,
    createdAt: '2026-10-15T08:00:00Z',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'auth-user-2',
    name: 'Marina Fontes',
    email: 'marina@empresa.com.br',
    role: 'admin',
    status: 'active',
    avatar: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80',
    passwordHash: DEFAULT_PASSWORD_HASH,
    createdAt: '2026-10-15T08:00:00Z',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'auth-user-3',
    name: 'Lucas Prado',
    email: 'lucas@empresa.com.br',
    role: 'supervisor',
    status: 'active',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
    passwordHash: DEFAULT_PASSWORD_HASH,
    createdAt: '2026-10-15T08:00:00Z',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'auth-user-4',
    name: 'Beatriz Lima',
    email: 'beatriz@empresa.com.br',
    role: 'agent',
    status: 'active',
    avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=150&auto=format&fit=crop&q=80',
    passwordHash: DEFAULT_PASSWORD_HASH,
    createdAt: '2026-10-15T08:00:00Z',
    updatedAt: new Date().toISOString()
  }
];

const INITIAL_INSTANCES: WhatsAppInstance[] = [
  {
    id: 'inst-cloud-oficial',
    name: 'WABA Oficial - Meta Cloud API',
    provider: 'cloud_api',
    phone: '551130908800',
    status: 'connected',
    profileName: 'WA Connect Soluções Corporativas',
    profilePicUrl: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=150&auto=format&fit=crop&q=80',
    batteryLevel: 100,
    uptimeSeconds: 259200,
    createdAt: '2026-10-15T08:00:00Z',
    updatedAt: new Date().toISOString(),
    messagesSent: 18450,
    messagesReceived: 14220,
    wabaId: 'waba_102938475620192',
    phoneNumberId: 'phone_id_998877665544',
    businessAccountId: 'meta_b_88229911',
    accessTokenMasked: 'EAAG982...b91a',
    qualityRating: 'GREEN',
    messagingLimit: 'TIER_10K',
    verifiedName: 'WA Connect Soluções Ltda',
    isOfficialVerified: true,
    businessProfile: {
      name: 'WA Connect Soluções Corporativas',
      description: 'Plataforma oficial WhatsApp Business Cloud API, CRM Kanban e Automações Enterprise.',
      category: 'SOFTWARE',
      address: 'Av. Paulista, 1000 - Bela Vista, São Paulo - SP, 01310-100',
      email: 'contato@waconnect.com.br',
      website: 'https://waconnect.com.br',
      businessHours: 'Segunda a Sexta: 09:00 - 18:00'
    }
  },
  {
    id: 'inst-vendas',
    name: 'Vendas Matriz - WhatsApp Web (Baileys)',
    provider: 'baileys',
    phone: '5511988223344',
    status: 'connected',
    profileName: 'WA Connect Comercial',
    profilePicUrl: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80',
    batteryLevel: 94,
    uptimeSeconds: 86420,
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: new Date().toISOString(),
    messagesSent: 1420,
    messagesReceived: 1890
  },
  {
    id: 'inst-suporte',
    name: 'Suporte N1 & SAC (Baileys)',
    provider: 'baileys',
    phone: '5511977112233',
    status: 'connected',
    profileName: 'Central de Suporte',
    profilePicUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    batteryLevel: 88,
    uptimeSeconds: 43200,
    createdAt: '2026-11-02T10:00:00Z',
    updatedAt: new Date().toISOString(),
    messagesSent: 840,
    messagesReceived: 1120
  }
];

const INITIAL_PRODUCTS: ProductItem[] = [
  {
    id: 'prod-saas-enterprise',
    title: 'Plano WA Connect Enterprise Anual',
    price: 997.00,
    currency: 'BRL',
    description: 'Acesso completo ao motor Cloud API + Baileys, instâncias ilimitadas, CRM Kanban, Webhooks e suporte 24/7.',
    imageUrl: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=600&auto=format&fit=crop&q=80',
    sku: 'WAC-ENT-ANUAL',
    inStock: true,
    category: 'Software SaaS',
    retailerId: 'ret_001'
  },
  {
    id: 'prod-onboarding-setup',
    title: 'Setup & Onboarding Guiado com Especialista',
    price: 1500.00,
    currency: 'BRL',
    description: 'Configuração completa de WABA Meta, aprovação de templates, importação de contatos e treinamento da equipe de vendas.',
    imageUrl: 'https://images.unsplash.com/photo-1551836022-d5d88e9218df?w=600&auto=format&fit=crop&q=80',
    sku: 'WAC-SETUP-01',
    inStock: true,
    category: 'Serviços Profissionais',
    retailerId: 'ret_002'
  },
  {
    id: 'prod-chatbot-ia',
    title: 'Módulo Chatbot Inteligente com Gemini AI',
    price: 349.00,
    currency: 'BRL',
    description: 'Atendimento automatizado 24h com inteligência artificial generativa, qualificação de leads e integração com CRM.',
    imageUrl: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=600&auto=format&fit=crop&q=80',
    sku: 'WAC-AI-BOT',
    inStock: true,
    category: 'Módulos Adicionais',
    retailerId: 'ret_003'
  },
  {
    id: 'prod-api-credits',
    title: 'Pacote 10.000 Mensagens Cloud API Meta',
    price: 490.00,
    currency: 'BRL',
    description: 'Créditos para disparos de templates oficiais de marketing e utilidade com alta taxa de entrega e zero bloqueios.',
    imageUrl: 'https://images.unsplash.com/photo-1556742049-0a67e557224e?w=600&auto=format&fit=crop&q=80',
    sku: 'WAC-META-10K',
    inStock: true,
    category: 'Créditos Meta',
    retailerId: 'ret_004'
  }
];

const INITIAL_TEMPLATES: WhatsAppTemplate[] = [
  {
    id: 'tpl-boas-vindas',
    name: 'boas_vindas_comercial',
    category: 'MARKETING',
    language: 'pt_BR',
    status: 'APPROVED',
    qualityRating: 'HIGH',
    lastUpdated: '2026-11-01T12:00:00Z',
    components: [
      {
        type: 'HEADER',
        format: 'TEXT',
        text: 'Bem-vindo à WA Connect!'
      },
      {
        type: 'BODY',
        text: 'Olá {{1}}, obrigado pelo interesse em nossas soluções corporativas de WhatsApp Business e CRM. Preparamos uma demonstração exclusiva para você.'
      },
      {
        type: 'FOOTER',
        text: 'Responda com uma das opções abaixo:'
      },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Quero Demonstração' },
          { type: 'QUICK_REPLY', text: 'Ver Catálogo' },
          { type: 'URL', text: 'Acessar Plataforma', url: 'https://waconnect.com.br' }
        ]
      }
    ]
  },
  {
    id: 'tpl-proposta-comercial',
    name: 'proposta_comercial_atualizada',
    category: 'UTILITY',
    language: 'pt_BR',
    status: 'APPROVED',
    qualityRating: 'HIGH',
    lastUpdated: '2026-11-03T15:30:00Z',
    components: [
      {
        type: 'HEADER',
        format: 'DOCUMENT',
        text: 'Proposta Comercial - WA Connect'
      },
      {
        type: 'BODY',
        text: 'Olá {{1}}, conforme combinamos, sua proposta para {{2}} no valor de {{3}} está disponível para download no documento acima.'
      },
      {
        type: 'FOOTER',
        text: 'Proposta válida por 5 dias úteis.'
      },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Aprovar Proposta' },
          { type: 'QUICK_REPLY', text: 'Falar com Consultor' }
        ]
      }
    ]
  },
  {
    id: 'tpl-cobranca-pix',
    name: 'lembrete_fatura_pix',
    category: 'UTILITY',
    language: 'pt_BR',
    status: 'APPROVED',
    qualityRating: 'HIGH',
    lastUpdated: '2026-11-05T09:00:00Z',
    components: [
      {
        type: 'HEADER',
        format: 'TEXT',
        text: 'Aviso de Fatura Gerada'
      },
      {
        type: 'BODY',
        text: 'Olá {{1}}, sua fatura referente ao serviço {{2}} no valor de {{3}} vence em {{4}}. Copie o código PIX abaixo para pagar com rapidez.'
      },
      {
        type: 'FOOTER',
        text: 'Identificação automática sem envio de comprovante.'
      },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Copiar Chave PIX' },
          { type: 'QUICK_REPLY', text: 'Já Efetuei o Pagamento' }
        ]
      }
    ]
  },
  {
    id: 'tpl-auth-2fa',
    name: 'codigo_autenticacao',
    category: 'AUTHENTICATION',
    language: 'pt_BR',
    status: 'APPROVED',
    qualityRating: 'HIGH',
    lastUpdated: '2026-10-20T10:00:00Z',
    components: [
      {
        type: 'BODY',
        text: 'Seu código de verificação para acesso seguro à WA Connect é: *{{1}}*. Válido por 10 minutos. Não compartilhe este código.'
      },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'Copiar Código' }
        ]
      }
    ]
  }
];

const INITIAL_FLOWS: WhatsAppFlow[] = [
  {
    id: 'flow-agendamento',
    name: 'Agendamento de Demonstração VIP',
    category: 'appointment',
    status: 'PUBLISHED',
    ctaText: 'Agendar Horário 📅',
    title: 'Agende sua Demonstração WA Connect',
    description: 'Escolha a data, horário e informe o número de atendentes da sua empresa.',
    createdAt: '2026-11-01T10:00:00Z',
    fields: [
      { id: 'f_empresa', label: 'Nome da sua Empresa', type: 'text', required: true, placeholder: 'Ex: ACME Corp' },
      { id: 'f_atendentes', label: 'Quantidade de Atendentes', type: 'dropdown', required: true, options: ['1 a 3 atendentes', '4 a 10 atendentes', '11 a 30 atendentes', 'Mais de 30'] },
      { id: 'f_data', label: 'Melhor Data para Demonstração', type: 'date', required: true },
      { id: 'f_periodo', label: 'Turno Preferido', type: 'radio', required: true, options: ['Manhã (09h - 12h)', 'Tarde (14h - 18h)'] }
    ]
  },
  {
    id: 'flow-orcamento',
    name: 'Solicitação de Orçamento Rápido',
    category: 'lead_generation',
    status: 'PUBLISHED',
    ctaText: 'Simular Orçamento 💰',
    title: 'Simulador de Orçamento Corporativo',
    description: 'Selecione os módulos necessários para receber uma cotação instantânea.',
    createdAt: '2026-11-04T14:00:00Z',
    fields: [
      { id: 'f_tipo_conexao', label: 'Tipo de Conexão WhatsApp Desejada', type: 'radio', required: true, options: ['Meta Cloud API Oficial (Sem bloqueios)', 'Baileys WhatsApp Web (QR Code)', 'Híbrido (Ambos)'] },
      { id: 'f_volume_mensagens', label: 'Volume Mensal Estimado de Mensagens', type: 'dropdown', required: true, options: ['Até 5.000 / mês', '5.000 a 25.000 / mês', 'Mais de 50.000 / mês'] },
      { id: 'f_crm_integrado', label: 'Deseja migrar leads para o CRM Kanban?', type: 'radio', required: true, options: ['Sim, com funil completo', 'Não, apenas atendimento'] }
    ]
  }
];

const INITIAL_CAMPAIGNS: Campaign[] = [
  {
    id: 'camp-black-friday',
    name: 'Disparo de Oferta Especial Cloud API',
    templateId: 'tpl-boas-vindas',
    templateName: 'boas_vindas_comercial',
    instanceId: 'inst-cloud-oficial',
    status: 'completed',
    audienceCount: 1250,
    sentCount: 1250,
    deliveredCount: 1210,
    readCount: 940,
    failedCount: 40,
    targetTags: ['Decisor', 'Enterprise'],
    targetStageId: 'stage-negociacao',
    scheduledFor: '2026-11-08T10:00:00Z',
    createdAt: '2026-11-07T18:00:00Z'
  },
  {
    id: 'camp-reativacao',
    name: 'Reativação de Leads em Espera',
    templateId: 'tpl-proposta-comercial',
    templateName: 'proposta_comercial_atualizada',
    instanceId: 'inst-cloud-oficial',
    status: 'running',
    audienceCount: 480,
    sentCount: 320,
    deliveredCount: 310,
    readCount: 220,
    failedCount: 10,
    targetTags: ['Proposta Enviada'],
    targetStageId: 'stage-aguardando',
    createdAt: '2026-11-10T08:00:00Z'
  }
];

const INITIAL_CONTACTS: Contact[] = [
  {
    id: 'cont-1',
    name: 'Juliana Mendes',
    phone: '5511998877665',
    email: 'juliana@techsolutions.com.br',
    company: 'Tech Solutions Brasil',
    avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    tags: ['Decisor', 'Enterprise', 'Quente'],
    notes: 'Interessada no plano Enterprise com 10 instâncias e integração com ERP.',
    source: 'WhatsApp Inbound',
    assignedAgentId: 'user-2',
    optInStatus: 'OPT_IN',
    optInDate: '2026-11-08T10:20:00Z',
    optInSource: 'Opt-in WhatsApp Inbound',
    createdAt: '2026-11-08T10:20:00Z',
    lastInteractionAt: new Date().toISOString()
  },
  {
    id: 'cont-2',
    name: 'Rodrigo Albuquerque',
    phone: '5521987654321',
    email: 'rodrigo@albuquerque.adv.br',
    company: 'Albuquerque Advocacia',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
    tags: ['Jurídico', 'Proposta Enviada'],
    notes: 'Pediu desconto de 10% no pagamento semestral.',
    source: 'Website Form',
    assignedAgentId: 'user-4',
    optInStatus: 'OPT_IN',
    optInDate: '2026-11-07T14:10:00Z',
    optInSource: 'Website Opt-in Form',
    createdAt: '2026-11-07T14:10:00Z',
    lastInteractionAt: new Date(Date.now() - 3600000 * 2).toISOString()
  },
  {
    id: 'cont-3',
    name: 'Camila Rocha',
    phone: '5531991234567',
    email: 'camila@rochamarketing.com',
    company: 'Rocha Growth Mídia',
    avatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=150&auto=format&fit=crop&q=80',
    tags: ['Agência', 'Lead Novo'],
    notes: 'Quer automatizar agendamentos de reuniões com clientes.',
    source: 'Instagram Ads',
    assignedAgentId: 'user-4',
    optInStatus: 'OPT_IN',
    createdAt: '2026-11-09T09:00:00Z',
    lastInteractionAt: new Date(Date.now() - 3600000 * 5).toISOString()
  },
  {
    id: 'cont-4',
    name: 'Felipe Santana',
    phone: '5541988990011',
    email: 'felipe@curitibalog.com.br',
    company: 'Curitiba Logística',
    avatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80',
    tags: ['Logística', 'Em Negociação'],
    notes: 'Precisa disparar notificações de rastreamento via Webhook.',
    source: 'Indicação',
    assignedAgentId: 'user-2',
    optInStatus: 'OPT_IN',
    createdAt: '2026-11-06T11:45:00Z',
    lastInteractionAt: new Date(Date.now() - 3600000 * 12).toISOString()
  },
  {
    id: 'cont-5',
    name: 'Mariana Duarte',
    phone: '5519971223344',
    email: 'mariana@duartejoias.com.br',
    company: 'Duarte Joalheria',
    avatar: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150&auto=format&fit=crop&q=80',
    tags: ['E-commerce', 'Fechado'],
    notes: 'Cliente fechou o plano Pro anual. Onboarding agendado.',
    source: 'Google Search',
    assignedAgentId: 'user-1',
    optInStatus: 'OPT_IN',
    createdAt: '2026-11-03T16:30:00Z',
    lastInteractionAt: new Date(Date.now() - 3600000 * 24).toISOString()
  }
];

const INITIAL_CONVERSATIONS: Conversation[] = [
  {
    id: 'conv-1',
    instanceId: 'inst-cloud-oficial',
    contactId: 'cont-1',
    contactName: 'Juliana Mendes',
    contactPhone: '5511998877665',
    contactAvatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    lastMessage: 'Perfeito! Poderiam me enviar o contrato atualizado para assinatura?',
    lastMessageTimestamp: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    unreadCount: 1,
    status: 'open',
    assignedAgentId: 'user-2',
    assignedAgentName: 'Marina Fontes',
    isFavorite: true,
    tags: ['Enterprise', 'Quente'],
    lastCustomerMessageAt: new Date(Date.now() - 1000 * 60 * 12).toISOString(),
    windowExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 23.8).toISOString(),
    isWindowOpen: true
  },
  {
    id: 'conv-2',
    instanceId: 'inst-vendas',
    contactId: 'cont-2',
    contactName: 'Rodrigo Albuquerque',
    contactPhone: '5521987654321',
    contactAvatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
    lastMessage: 'Recebi a proposta. Estamos analisando com os outros sócios.',
    lastMessageTimestamp: new Date(Date.now() - 1000 * 60 * 85).toISOString(),
    unreadCount: 0,
    status: 'open',
    assignedAgentId: 'user-4',
    assignedAgentName: 'Beatriz Lima',
    isFavorite: false,
    tags: ['Proposta Enviada'],
    lastCustomerMessageAt: new Date(Date.now() - 1000 * 60 * 85).toISOString(),
    windowExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 22.5).toISOString(),
    isWindowOpen: true
  },
  {
    id: 'conv-3',
    instanceId: 'inst-suporte',
    contactId: 'cont-3',
    contactName: 'Camila Rocha',
    contactPhone: '5531991234567',
    contactAvatar: 'https://images.unsplash.com/photo-1517841905240-472988babdf9?w=150&auto=format&fit=crop&q=80',
    lastMessage: 'Gostaria de saber como funciona a API oficial da Meta sem bloqueio.',
    lastMessageTimestamp: new Date(Date.now() - 1000 * 60 * 180).toISOString(),
    unreadCount: 2,
    status: 'pending',
    assignedAgentId: 'user-4',
    assignedAgentName: 'Beatriz Lima',
    isFavorite: false,
    tags: ['Lead Novo'],
    lastCustomerMessageAt: new Date(Date.now() - 1000 * 60 * 180).toISOString(),
    windowExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 21).toISOString(),
    isWindowOpen: true
  },
  {
    id: 'conv-4',
    instanceId: 'inst-cloud-oficial',
    contactId: 'cont-4',
    contactName: 'Felipe Santana',
    contactPhone: '5541988990011',
    contactAvatar: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80',
    lastMessage: 'Última mensagem enviada há mais de 24h.',
    lastMessageTimestamp: new Date(Date.now() - 1000 * 60 * 60 * 26).toISOString(),
    unreadCount: 0,
    status: 'open',
    assignedAgentId: 'user-2',
    assignedAgentName: 'Marina Fontes',
    isFavorite: false,
    tags: ['Logística'],
    lastCustomerMessageAt: new Date(Date.now() - 1000 * 60 * 60 * 26).toISOString(),
    windowExpiresAt: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
    isWindowOpen: false // Janela de 24h fechada! Exige Template Oficial
  }
];

const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'msg-1',
    conversationId: 'conv-1',
    instanceId: 'inst-cloud-oficial',
    fromMe: false,
    senderPhone: '5511998877665',
    senderName: 'Juliana Mendes',
    type: 'text',
    content: 'Olá! Conheci a WA Connect através de uma recomendação. Queremos integrar a Cloud API da Meta com nosso ERP.',
    status: 'read',
    timestamp: new Date(Date.now() - 1000 * 60 * 60 * 3).toISOString()
  },
  {
    id: 'msg-2',
    conversationId: 'conv-1',
    instanceId: 'inst-cloud-oficial',
    fromMe: true,
    senderPhone: 'me',
    type: 'template',
    content: 'Template: boas_vindas_comercial enviado com sucesso.',
    templateData: {
      templateId: 'tpl-boas-vindas',
      templateName: 'boas_vindas_comercial',
      language: 'pt_BR',
      parameters: ['Juliana Mendes']
    },
    status: 'read',
    timestamp: new Date(Date.now() - 1000 * 60 * 60 * 2.8).toISOString()
  },
  {
    id: 'msg-3',
    conversationId: 'conv-1',
    instanceId: 'inst-cloud-oficial',
    fromMe: true,
    senderPhone: 'me',
    type: 'product',
    content: 'Produto compartilhado: Plano WA Connect Enterprise Anual (R$ 997,00)',
    productData: {
      productId: 'prod-saas-enterprise',
      title: 'Plano WA Connect Enterprise Anual',
      price: 997.00,
      currency: 'BRL',
      imageUrl: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=600&auto=format&fit=crop&q=80',
      description: 'Acesso completo ao motor Cloud API + Baileys, instâncias ilimitadas, CRM Kanban e Webhooks.'
    },
    status: 'read',
    timestamp: new Date(Date.now() - 1000 * 60 * 60 * 2.5).toISOString()
  },
  {
    id: 'msg-4',
    conversationId: 'conv-1',
    instanceId: 'inst-cloud-oficial',
    fromMe: false,
    senderPhone: '5511998877665',
    senderName: 'Juliana Mendes',
    type: 'text',
    content: 'Perfeito! Poderiam me enviar o contrato atualizado para assinatura?',
    status: 'delivered',
    timestamp: new Date(Date.now() - 1000 * 60 * 12).toISOString()
  }
];

const INITIAL_LEADS: Lead[] = [
  {
    id: 'lead-1',
    title: 'Plano Enterprise - 10 Instâncias',
    contactId: 'cont-1',
    contactName: 'Juliana Mendes',
    contactPhone: '5511998877665',
    contactEmail: 'juliana@techsolutions.com.br',
    company: 'Tech Solutions Brasil',
    stageId: 'stage-proposta',
    pipelineId: 'pipeline-default',
    value: 12500,
    priority: 'high',
    assignedAgentId: 'user-2',
    assignedAgentName: 'Marina Fontes',
    returnDate: '2026-11-12',
    tags: ['Enterprise', 'Quente'],
    notes: 'Contrato pronto para envio, fechamento previsto para esta semana.',
    productId: 'prod-saas-enterprise',
    productName: 'Plano WA Connect Enterprise Anual',
    createdAt: '2026-11-08T10:30:00Z',
    updatedAt: new Date().toISOString(),
    lastInteractionAt: new Date().toISOString()
  },
  {
    id: 'lead-2',
    title: 'Automação Jurídica - 2 Números',
    contactId: 'cont-2',
    contactName: 'Rodrigo Albuquerque',
    contactPhone: '5521987654321',
    contactEmail: 'rodrigo@albuquerque.adv.br',
    company: 'Albuquerque Advocacia',
    stageId: 'stage-negociacao',
    pipelineId: 'pipeline-default',
    value: 4800,
    priority: 'medium',
    assignedAgentId: 'user-4',
    assignedAgentName: 'Beatriz Lima',
    returnDate: '2026-11-14',
    tags: ['Jurídico', 'Proposta Enviada'],
    notes: 'Negociação de condições de parcelamento.',
    createdAt: '2026-11-07T14:20:00Z',
    updatedAt: new Date().toISOString(),
    lastInteractionAt: new Date().toISOString()
  },
  {
    id: 'lead-3',
    title: 'Growth Marketing - Agência Agendamentos',
    contactId: 'cont-3',
    contactName: 'Camila Rocha',
    contactPhone: '5531991234567',
    contactEmail: 'camila@rochamarketing.com',
    company: 'Rocha Growth Mídia',
    stageId: 'stage-novo',
    pipelineId: 'pipeline-default',
    value: 3200,
    priority: 'high',
    assignedAgentId: 'user-4',
    assignedAgentName: 'Beatriz Lima',
    returnDate: '2026-11-11',
    tags: ['Agência', 'Inbound'],
    notes: 'Interesse imediato em chatbot e funil de vendas.',
    createdAt: '2026-11-09T09:10:00Z',
    updatedAt: new Date().toISOString(),
    lastInteractionAt: new Date().toISOString()
  },
  {
    id: 'lead-4',
    title: 'Logística Disparos Webhook',
    contactId: 'cont-4',
    contactName: 'Felipe Santana',
    contactPhone: '5541988990011',
    company: 'Curitiba Logística',
    stageId: 'stage-primeiro-contato',
    pipelineId: 'pipeline-default',
    value: 6500,
    priority: 'medium',
    assignedAgentId: 'user-2',
    assignedAgentName: 'Marina Fontes',
    returnDate: '2026-11-15',
    tags: ['Logística', 'API'],
    notes: 'Aguardando validação técnica pelo time de dev do cliente.',
    createdAt: '2026-11-06T12:00:00Z',
    updatedAt: new Date().toISOString(),
    lastInteractionAt: new Date().toISOString()
  },
  {
    id: 'lead-5',
    title: 'E-commerce Joalheria Anual',
    contactId: 'cont-5',
    contactName: 'Mariana Duarte',
    contactPhone: '5519971223344',
    company: 'Duarte Joalheria',
    stageId: 'stage-fechado',
    pipelineId: 'pipeline-default',
    value: 8900,
    priority: 'high',
    assignedAgentId: 'user-1',
    assignedAgentName: 'Carlos Silveira',
    tags: ['E-commerce', 'Contrato Assinado'],
    notes: 'Pagamento anual confirmado via PIX.',
    createdAt: '2026-11-03T17:00:00Z',
    updatedAt: new Date().toISOString(),
    lastInteractionAt: new Date().toISOString()
  }
];

const INITIAL_AUTOMATIONS: AutomationRule[] = [
  {
    id: 'auto-1',
    title: 'Boas-vindas para novos contatos',
    description: 'Envia template de boas-vindas e cria card no Kanban na etapa "Novo Lead"',
    isActive: true,
    trigger: 'contact_created',
    triggerConfig: {},
    actions: [
      { type: 'send_template', config: { templateId: 'tpl-boas-vindas' } },
      { type: 'create_lead', config: { pipelineId: 'pipeline-default', stageId: 'stage-novo', initialValue: 2500 } }
    ],
    executionCount: 247,
    lastExecutedAt: new Date(Date.now() - 1000 * 60 * 15).toISOString()
  },
  {
    id: 'auto-2',
    title: 'Palavra-chave #PROPOSTA',
    description: 'Quando o cliente digitar #proposta, enviar proposta comercial e mover lead',
    isActive: true,
    trigger: 'keyword_matched',
    triggerConfig: { keyword: '#proposta' },
    actions: [
      { type: 'move_lead', config: { stageId: 'stage-proposta' } },
      { type: 'add_tag', config: { tag: 'Proposta Solicitada' } }
    ],
    executionCount: 89,
    lastExecutedAt: new Date(Date.now() - 1000 * 60 * 120).toISOString()
  },
  {
    id: 'auto-3',
    title: 'Sincronização com Webhook Externo ao Ganhar Negócio',
    description: 'Dispara evento webhook quando o lead é movido para Fechado Ganho',
    isActive: true,
    trigger: 'lead_stage_changed',
    triggerConfig: { stageId: 'stage-fechado' },
    actions: [
      { type: 'trigger_webhook', config: { event: 'lead.won' } }
    ],
    executionCount: 32,
    lastExecutedAt: new Date(Date.now() - 1000 * 60 * 60 * 24).toISOString()
  }
];

const INITIAL_CHATBOT: ChatbotConfig = {
  enabled: true,
  aiEnabled: true,
  aiModel: 'gemini-2.5-flash',
  aiPrompt: 'Você é a Sofia, consultora virtual especialista da WA Connect. Seja cordial, profissional, ágil e responda em português brasileiro de forma concisa. Temos suporte tanto à Cloud API oficial da Meta quanto a conexões Baileys. Se o cliente solicitar agendamento, indique nosso Flow de agendamento.',
  welcomeMessage: 'Olá! Bem-vindo à WA Connect. Como podemos te ajudar hoje?\n\n1️⃣ Conhecer Catálogo de Planos\n2️⃣ Agendar Demonstração Oficial Meta Cloud API\n3️⃣ Falar com um Atendente Humano\n4️⃣ Suporte Técnico',
  outOfOfficeMessage: 'Nosso horário de atendimento comercial é de segunda a sexta, das 09h às 18h. Deixe sua mensagem ou preencha nosso formulário interativo!',
  businessHours: {
    enabled: true,
    start: '09:00',
    end: '18:00',
    workDays: [1, 2, 3, 4, 5]
  },
  menuOptions: [
    {
      id: 'opt-1',
      key: '1',
      title: 'Planos e Catálogo',
      response: 'Nossos planos iniciam em R$ 197/mês no modelo Baileys e R$ 497/mês no modelo Meta Cloud API Oficial com WABA verificada. Deseja que eu envie o catálogo de produtos no chat?'
    },
    {
      id: 'opt-2',
      key: '2',
      title: 'Agendar Demonstração',
      response: 'Perfeito! Por favor, toque no formulário abaixo para escolher a data e horário ideal para seu time.',
      action: 'send_flow',
      flowId: 'flow-agendamento'
    },
    {
      id: 'opt-3',
      key: '3',
      title: 'Falar com Atendente',
      response: 'Com certeza! Estou transferindo seu atendimento para nossa equipe agora mesmo.',
      action: 'human_transfer'
    },
    {
      id: 'opt-4',
      key: '4',
      title: 'Suporte Técnico',
      response: 'Para suporte da sua WABA Meta Cloud API ou instância Baileys, informe o ID da sua instância.'
    }
  ]
};

const INITIAL_WEBHOOKS: WebhookEndpoint[] = [
  {
    id: 'wh-1',
    url: 'https://webhook.site/waconnect-crm-listener',
    description: 'Integração de Leads com ERP Central',
    events: ['message.received', 'lead.created', 'lead.moved', 'lead.won'],
    secret: 'whsec_982bf7e82194c71e29a9b0c7',
    isActive: true,
    createdAt: '2026-11-01T10:00:00Z',
    lastDeliveryStatus: 200,
    lastDeliveryAt: new Date(Date.now() - 1000 * 60 * 15).toISOString(),
    failureCount: 0
  }
];

const INITIAL_API_KEYS: ApiKey[] = [
  {
    id: 'key-1',
    name: 'Produção ERP Backend',
    prefix: 'wac_live_89a',
    keyMasked: 'wac_live_89a********************3d1f',
    permissions: ['messages:send', 'contacts:read', 'contacts:write', 'leads:write'],
    createdAt: '2026-11-01T11:00:00Z',
    lastUsedAt: new Date().toISOString()
  }
];

const INITIAL_LOGS: SystemLogEntry[] = [
  {
    id: 'log-1',
    level: 'info',
    module: 'cloud_api',
    message: 'WABA Meta Oficial conectada com sucesso (Tier: 10k msgs/dia, Qualidade: GREEN).',
    timestamp: new Date(Date.now() - 1000 * 60 * 240).toISOString()
  },
  {
    id: 'log-2',
    level: 'info',
    module: 'baileys',
    message: 'Instância "Vendas Matriz" autenticada com sucesso no Baileys socket.',
    timestamp: new Date(Date.now() - 1000 * 60 * 180).toISOString()
  },
  {
    id: 'log-3',
    level: 'info',
    module: 'campaign',
    message: 'Campanha "Disparo de Oferta Especial Cloud API" concluída com 96.8% de entrega.',
    timestamp: new Date(Date.now() - 1000 * 60 * 120).toISOString()
  }
];

const INITIAL_WABA_PHONES: WabaPhoneNumber[] = [
  {
    id: 'waba-num-1',
    wabaId: 'waba_102938475620192',
    phoneNumberId: 'phone_id_998877665544',
    displayPhoneNumber: '+55 11 3090-8800',
    verifiedName: 'WA Connect Soluções Ltda',
    status: 'active',
    inboundCapable: true,
    inboundStatus: 'enabled',
    inboundWebhookUrl: '/webhook/meta',
    throughputLimit: '250 msgs/s',
    qualityRating: 'GREEN',
    messagingLimit: 'TIER_10K',
    linkedBaileysInstanceId: 'inst-vendas',
    profileName: 'WA Connect Comercial',
    profilePicUrl: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=150&auto=format&fit=crop&q=80',
    profileDescription: 'Atendimento comercial oficial WA Connect • Seg a Sex das 09h às 18h.',
    lastBaileysSyncAt: new Date(Date.now() - 1000 * 60 * 45).toISOString(),
    createdAt: '2026-10-15T08:00:00Z',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'waba-num-2',
    wabaId: 'waba_102938475620192',
    phoneNumberId: 'phone_id_998877665545',
    displayPhoneNumber: '+55 11 3090-8810',
    verifiedName: 'WA Connect Suporte N1',
    status: 'active',
    inboundCapable: true,
    inboundStatus: 'enabled',
    inboundWebhookUrl: '/webhook/meta',
    throughputLimit: '80 msgs/s',
    qualityRating: 'GREEN',
    messagingLimit: 'TIER_1K',
    linkedBaileysInstanceId: 'inst-suporte',
    profileName: 'Central de Suporte',
    profilePicUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
    profileDescription: 'Suporte técnico especializado e acompanhamento de chamados.',
    lastBaileysSyncAt: new Date(Date.now() - 1000 * 60 * 180).toISOString(),
    createdAt: '2026-10-20T09:00:00Z',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'waba-num-3',
    wabaId: 'waba_102938475620192',
    phoneNumberId: 'phone_id_998877665546',
    displayPhoneNumber: '+55 11 3090-8899',
    verifiedName: 'WA Connect Notificações',
    status: 'inactive',
    inboundCapable: false,
    inboundStatus: 'disabled',
    throughputLimit: '80 msgs/s',
    qualityRating: 'YELLOW',
    messagingLimit: 'TIER_1K',
    linkedBaileysInstanceId: 'inst-vendas',
    profileName: 'WA Connect Alertas',
    profilePicUrl: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80',
    profileDescription: 'Canal exclusivo para envio de notificações transacionais e faturas.',
    createdAt: '2026-11-01T14:00:00Z',
    updatedAt: new Date().toISOString()
  }
];

class DatabaseService {
  private data: DatabaseSchema;
  private sqliteDb: DatabaseSync;
  private sqlitePath: string;
  private envInfo: PlatformDetectionResult;

  constructor() {
    const engine = initializeSqliteEngine(DATA_DIR, 'waconnect.sqlite');
    this.sqliteDb = engine.sqliteDb;
    this.sqlitePath = engine.dbPath;
    this.envInfo = engine.env;
    this.data = this.loadData();
  }

  private readJsonRows<T>(tableName: string): T[] {
    const rows = this.sqliteDb.prepare(`SELECT data_json FROM ${tableName}`).all() as { data_json: string }[];
    return rows.map((r) => JSON.parse(r.data_json) as T);
  }

  private loadData(): DatabaseSchema {
    try {
      const existingInstances = this.readJsonRows<WhatsAppInstance>('instances');
      if (existingInstances.length > 0) {
        const chatbotRows = this.sqliteDb
          .prepare(`SELECT data_json FROM chatbot_config WHERE id = 'default'`)
          .get() as { data_json: string } | undefined;

        const wabaPhones = this.readJsonRows<WabaPhoneNumber>('waba_phone_numbers');
        const loaded: DatabaseSchema = {
          instances: existingInstances,
          wabaPhoneNumbers: wabaPhones.length > 0 ? wabaPhones : INITIAL_WABA_PHONES,
          contacts: this.readJsonRows<Contact>('contacts'),
          conversations: this.readJsonRows<Conversation>('conversations'),
          messages: this.readJsonRows<ChatMessage>('messages'),
          pipelines: this.readJsonRows<Pipeline>('pipelines'),
          leads: this.readJsonRows<Lead>('leads'),
          automations: this.readJsonRows<AutomationRule>('automations'),
          chatbot: chatbotRows ? (JSON.parse(chatbotRows.data_json) as ChatbotConfig) : INITIAL_CHATBOT,
          webhooks: this.readJsonRows<WebhookEndpoint>('webhooks'),
          webhookLogs: this.readJsonRows<WebhookLog>('webhook_logs'),
          users: this.readJsonRows<SystemUser>('users'),
          authUsers: this.readJsonRows<AuthUser>('auth_users'),
          authSessions: this.readJsonRows<AuthSession>('auth_sessions'),
          apiKeys: this.readJsonRows<ApiKey>('api_keys'),
          logs: this.readJsonRows<SystemLogEntry>('system_logs'),
          products: this.readJsonRows<ProductItem>('products'),
          templates: this.readJsonRows<WhatsAppTemplate>('templates'),
          flows: this.readJsonRows<WhatsAppFlow>('flows'),
          campaigns: this.readJsonRows<Campaign>('campaigns')
        };

        if (wabaPhones.length === 0) {
          this.syncAllToSqlite(loaded);
        }
        return loaded;
      }
    } catch (err) {
      console.error('[SQLite] Failed reading tables, falling back to migration/seeds:', err);
    }

    // Attempt automatic migration from legacy JSON file if present
    let initialData: DatabaseSchema | null = null;
    try {
      if (fs.existsSync(LEGACY_JSON_FILE)) {
        const fileContent = fs.readFileSync(LEGACY_JSON_FILE, 'utf-8');
        const parsed = JSON.parse(fileContent);
        const migratedInstances: WhatsAppInstance[] = (parsed.instances || INITIAL_INSTANCES).map((inst: any) => ({
          ...inst,
          provider: inst.provider || 'baileys',
          uptimeSeconds: inst.uptimeSeconds ?? 0,
          messagesSent: inst.messagesSent ?? 0,
          messagesReceived: inst.messagesReceived ?? 0,
          createdAt: inst.createdAt || new Date().toISOString(),
          updatedAt: inst.updatedAt || new Date().toISOString()
        }));

        if (!migratedInstances.some(i => i.provider === 'cloud_api')) {
          migratedInstances.unshift(INITIAL_INSTANCES[0]);
        }

        const migratedContacts: Contact[] = (parsed.contacts || INITIAL_CONTACTS).map((c: any) => ({
          ...c,
          optInStatus: c.optInStatus || 'OPT_IN',
          tags: c.tags || [],
          source: c.source || 'WhatsApp',
          createdAt: c.createdAt || new Date().toISOString(),
          lastInteractionAt: c.lastInteractionAt || new Date().toISOString()
        }));

        const migratedConversations: Conversation[] = (parsed.conversations || INITIAL_CONVERSATIONS).map((conv: any) => ({
          ...conv,
          tags: conv.tags || [],
          isWindowOpen: conv.isWindowOpen ?? true
        }));

        initialData = {
          instances: migratedInstances,
          wabaPhoneNumbers: parsed.wabaPhoneNumbers || INITIAL_WABA_PHONES,
          contacts: migratedContacts,
          conversations: migratedConversations,
          messages: parsed.messages || INITIAL_MESSAGES,
          pipelines: parsed.pipelines || [INITIAL_PIPELINE],
          leads: parsed.leads || INITIAL_LEADS,
          automations: parsed.automations || INITIAL_AUTOMATIONS,
          chatbot: parsed.chatbot || INITIAL_CHATBOT,
          webhooks: parsed.webhooks || INITIAL_WEBHOOKS,
          webhookLogs: parsed.webhookLogs || [],
          users: parsed.users || INITIAL_USERS,
          authUsers: parsed.authUsers || INITIAL_AUTH_USERS,
          authSessions: parsed.authSessions || [],
          apiKeys: parsed.apiKeys || INITIAL_API_KEYS,
          logs: parsed.logs || INITIAL_LOGS,
          products: parsed.products || INITIAL_PRODUCTS,
          templates: parsed.templates || INITIAL_TEMPLATES,
          flows: parsed.flows || INITIAL_FLOWS,
          campaigns: parsed.campaigns || INITIAL_CAMPAIGNS
        };
        console.log('[SQLite] Dados existentes de waconnect_db.json migrados automaticamente para SQLite.');
      }
    } catch (err) {
      console.error('[SQLite] Legacy JSON migration warning:', err);
    }

    if (!initialData) {
      initialData = {
        instances: INITIAL_INSTANCES,
        wabaPhoneNumbers: INITIAL_WABA_PHONES,
        contacts: INITIAL_CONTACTS,
        conversations: INITIAL_CONVERSATIONS,
        messages: INITIAL_MESSAGES,
        pipelines: [INITIAL_PIPELINE],
        leads: INITIAL_LEADS,
        automations: INITIAL_AUTOMATIONS,
        chatbot: INITIAL_CHATBOT,
        webhooks: INITIAL_WEBHOOKS,
        webhookLogs: [],
        users: INITIAL_USERS,
        authUsers: INITIAL_AUTH_USERS,
        authSessions: [],
        apiKeys: INITIAL_API_KEYS,
        logs: INITIAL_LOGS,
        products: INITIAL_PRODUCTS,
        templates: INITIAL_TEMPLATES,
        flows: INITIAL_FLOWS,
        campaigns: INITIAL_CAMPAIGNS
      };
    }

    this.syncAllToSqlite(initialData);
    return initialData;
  }

  private saveData() {
    this.syncAllToSqlite(this.data);
  }

  private syncAllToSqlite(data: DatabaseSchema) {
    try {
      this.sqliteDb.exec('BEGIN IMMEDIATE');

      this.sqliteDb.exec(`
        DELETE FROM instances;
        DELETE FROM waba_phone_numbers;
        DELETE FROM contacts;
        DELETE FROM conversations;
        DELETE FROM messages;
        DELETE FROM pipelines;
        DELETE FROM leads;
        DELETE FROM automations;
        DELETE FROM chatbot_config;
        DELETE FROM webhooks;
        DELETE FROM webhook_logs;
        DELETE FROM users;
        DELETE FROM auth_users;
        DELETE FROM auth_sessions;
        DELETE FROM api_keys;
        DELETE FROM system_logs;
        DELETE FROM products;
        DELETE FROM templates;
        DELETE FROM flows;
        DELETE FROM campaigns;
      `);

      const insInstance = this.sqliteDb.prepare(`
        INSERT INTO instances (id, name, provider, phone, status, waba_id, phone_number_id, is_official_verified, quality_rating, messaging_limit, profile_name, profile_pic_url, data_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const i of data.instances) {
        insInstance.run(
          i.id,
          i.name || 'Instância WhatsApp',
          i.provider || 'baileys',
          i.phone ?? null,
          i.status || 'disconnected',
          i.wabaId ?? null,
          i.phoneNumberId ?? null,
          i.isOfficialVerified ? 1 : 0,
          i.qualityRating ?? null,
          i.messagingLimit ?? null,
          i.profileName ?? null,
          i.profilePicUrl ?? null,
          JSON.stringify(i),
          i.createdAt || new Date().toISOString(),
          i.updatedAt || new Date().toISOString()
        );
      }

      const insWabaPhone = this.sqliteDb.prepare(`
        INSERT INTO waba_phone_numbers (id, waba_id, phone_number_id, display_phone_number, verified_name, status, inbound_capable, inbound_status, throughput_limit, quality_rating, messaging_limit, linked_baileys_instance_id, profile_name, profile_pic_url, profile_description, last_baileys_sync_at, data_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of data.wabaPhoneNumbers) {
        insWabaPhone.run(
          p.id,
          p.wabaId,
          p.phoneNumberId,
          p.displayPhoneNumber,
          p.verifiedName,
          p.status || 'active',
          p.inboundCapable ? 1 : 0,
          p.inboundStatus || 'enabled',
          p.throughputLimit || '80 msgs/s',
          p.qualityRating || 'GREEN',
          p.messagingLimit || 'TIER_1K',
          p.linkedBaileysInstanceId ?? null,
          p.profileName || p.verifiedName,
          p.profilePicUrl ?? null,
          p.profileDescription ?? null,
          p.lastBaileysSyncAt ?? null,
          JSON.stringify(p),
          p.createdAt || new Date().toISOString(),
          p.updatedAt || new Date().toISOString()
        );
      }

      const insContact = this.sqliteDb.prepare(`
        INSERT INTO contacts (id, name, phone, email, company, opt_in_status, data_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of data.contacts) {
        insContact.run(
          c.id,
          c.name || 'Contato',
          c.phone || '',
          c.email ?? null,
          c.company ?? null,
          c.optInStatus || 'OPT_IN',
          JSON.stringify(c),
          c.createdAt || new Date().toISOString()
        );
      }

      const insConv = this.sqliteDb.prepare(`
        INSERT INTO conversations (id, instance_id, contact_id, contact_phone, status, is_window_open, data_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const conv of data.conversations) {
        insConv.run(
          conv.id,
          conv.instanceId || '',
          conv.contactId || '',
          conv.contactPhone || '',
          conv.status || 'open',
          conv.isWindowOpen ? 1 : 0,
          JSON.stringify(conv),
          conv.lastMessageTimestamp || new Date().toISOString()
        );
      }

      const insMsg = this.sqliteDb.prepare(`
        INSERT INTO messages (id, conversation_id, instance_id, from_me, type, content, status, timestamp, data_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of data.messages) {
        insMsg.run(
          m.id,
          m.conversationId || '',
          m.instanceId || '',
          m.fromMe ? 1 : 0,
          m.type || 'text',
          m.content || '',
          m.status || 'sent',
          m.timestamp || new Date().toISOString(),
          JSON.stringify(m)
        );
      }

      const insPipe = this.sqliteDb.prepare(`INSERT INTO pipelines (id, name, is_default, data_json) VALUES (?, ?, ?, ?)`);
      for (const p of data.pipelines) {
        insPipe.run(p.id, p.name || 'Funil', p.isDefault ? 1 : 0, JSON.stringify(p));
      }

      const insLead = this.sqliteDb.prepare(`
        INSERT INTO leads (id, title, contact_id, stage_id, value, priority, data_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const l of data.leads) {
        insLead.run(
          l.id,
          l.title || 'Lead',
          l.contactId || '',
          l.stageId || 'stage-novo',
          l.value || 0,
          l.priority || 'medium',
          JSON.stringify(l),
          l.updatedAt || new Date().toISOString()
        );
      }

      const insAuto = this.sqliteDb.prepare(`
        INSERT INTO automations (id, title, is_active, trigger_type, execution_count, data_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const a of data.automations) {
        insAuto.run(a.id, a.title || 'Automação', a.isActive ? 1 : 0, a.trigger || 'message_received', a.executionCount || 0, JSON.stringify(a));
      }

      this.sqliteDb
        .prepare(`INSERT INTO chatbot_config (id, data_json, updated_at) VALUES ('default', ?, ?)`)
        .run(JSON.stringify(data.chatbot), new Date().toISOString());

      const insWh = this.sqliteDb.prepare(`INSERT INTO webhooks (id, url, is_active, data_json) VALUES (?, ?, ?, ?)`);
      for (const w of data.webhooks) {
        insWh.run(w.id, w.url || '', w.isActive ? 1 : 0, JSON.stringify(w));
      }

      const insWhLog = this.sqliteDb.prepare(`
        INSERT INTO webhook_logs (id, webhook_id, event, status_code, timestamp, data_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const wl of data.webhookLogs) {
        insWhLog.run(wl.id, wl.webhookId || '', wl.event || '', wl.statusCode ?? 200, wl.timestamp || new Date().toISOString(), JSON.stringify(wl));
      }

      const insUser = this.sqliteDb.prepare(`INSERT INTO users (id, name, email, role, status, data_json) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const u of data.users) {
        insUser.run(u.id, u.name || '', u.email || '', u.role || 'agent', u.status || 'active', JSON.stringify(u));
      }

      const insAuthUser = this.sqliteDb.prepare(`
        INSERT INTO auth_users (id, name, email, role, status, avatar, password_hash, last_login_at, data_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const u of data.authUsers) {
        insAuthUser.run(
          u.id,
          u.name || '',
          u.email || '',
          u.role || 'agent',
          u.status || 'active',
          u.avatar ?? null,
          u.passwordHash || '',
          u.lastLoginAt ?? null,
          JSON.stringify(u),
          u.createdAt || new Date().toISOString(),
          u.updatedAt || new Date().toISOString()
        );
      }

      const insAuthSession = this.sqliteDb.prepare(`
        INSERT INTO auth_sessions (id, user_id, token, refresh_token, expires_at, data_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of data.authSessions) {
        insAuthSession.run(
          s.id,
          s.userId,
          s.token,
          s.refreshToken,
          s.expiresAt,
          JSON.stringify(s),
          s.createdAt || new Date().toISOString()
        );
      }

      const insKey = this.sqliteDb.prepare(`INSERT INTO api_keys (id, name, prefix, key_masked, data_json) VALUES (?, ?, ?, ?, ?)`);
      for (const k of data.apiKeys) {
        insKey.run(k.id, k.name || '', k.prefix || '', k.keyMasked || '', JSON.stringify(k));
      }

      const insLog = this.sqliteDb.prepare(`INSERT INTO system_logs (id, level, module, message, timestamp, data_json) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const lg of data.logs) {
        insLog.run(lg.id, lg.level || 'info', lg.module || 'crm', lg.message || '', lg.timestamp || new Date().toISOString(), JSON.stringify(lg));
      }

      const insProd = this.sqliteDb.prepare(`INSERT INTO products (id, title, sku, price, in_stock, data_json) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const pr of data.products) {
        insProd.run(pr.id, pr.title || '', pr.sku || '', pr.price ?? 0, pr.inStock ? 1 : 0, JSON.stringify(pr));
      }

      const insTpl = this.sqliteDb.prepare(`INSERT INTO templates (id, name, category, status, data_json) VALUES (?, ?, ?, ?, ?)`);
      for (const t of data.templates) {
        insTpl.run(t.id, t.name || '', t.category || 'UTILITY', t.status || 'APPROVED', JSON.stringify(t));
      }

      const insFlow = this.sqliteDb.prepare(`INSERT INTO flows (id, name, category, status, data_json) VALUES (?, ?, ?, ?, ?)`);
      for (const f of data.flows) {
        insFlow.run(f.id, f.name || '', f.category || 'custom', f.status || 'PUBLISHED', JSON.stringify(f));
      }

      const insCamp = this.sqliteDb.prepare(`INSERT INTO campaigns (id, name, status, instance_id, data_json) VALUES (?, ?, ?, ?, ?)`);
      for (const cp of data.campaigns) {
        insCamp.run(cp.id, cp.name || '', cp.status || 'draft', cp.instanceId || '', JSON.stringify(cp));
      }

      this.sqliteDb.exec('COMMIT');
    } catch (err) {
      try {
        this.sqliteDb.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      console.error('[SQLite] Error persisting state:', err);
    }
  }

  // --- Instances ---
  getInstances(): WhatsAppInstance[] {
    return this.data.instances;
  }

  getInstance(id: string): WhatsAppInstance | undefined {
    return this.data.instances.find(i => i.id === id);
  }

  createInstance(params: {
    name: string;
    provider?: 'baileys' | 'cloud_api';
    id?: string;
    wabaId?: string;
    phoneNumberId?: string;
    phone?: string;
    accessToken?: string;
  }): WhatsAppInstance {
    const provider = params.provider || 'baileys';
    const id = params.id || `inst-${provider}-${Date.now().toString(36)}`;
    const instance: WhatsAppInstance = {
      id,
      name: params.name,
      provider,
      phone: params.phone || (provider === 'cloud_api' ? '551130908800' : undefined),
      status: provider === 'cloud_api' ? 'connected' : 'disconnected',
      uptimeSeconds: provider === 'cloud_api' ? 120 : 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messagesSent: 0,
      messagesReceived: 0,
      batteryLevel: 100,
      wabaId: params.wabaId,
      phoneNumberId: params.phoneNumberId,
      accessTokenMasked: params.accessToken ? `${params.accessToken.slice(0, 7)}...${params.accessToken.slice(-4)}` : undefined,
      qualityRating: provider === 'cloud_api' ? 'GREEN' : undefined,
      messagingLimit: provider === 'cloud_api' ? 'TIER_1K' : undefined,
      isOfficialVerified: provider === 'cloud_api'
    };
    this.data.instances.push(instance);

    if (provider === 'cloud_api' && params.wabaId && params.phoneNumberId) {
      const exists = this.data.wabaPhoneNumbers.some(
        p => p.wabaId === params.wabaId && p.phoneNumberId === params.phoneNumberId
      );
      if (!exists) {
        const cleanPhone = (instance.phone || '551130908800').replace(/\D/g, '');
        const now = new Date().toISOString();
        this.data.wabaPhoneNumbers.unshift({
          id: `waba-num-${Date.now().toString(36)}`,
          wabaId: params.wabaId,
          phoneNumberId: params.phoneNumberId,
          displayPhoneNumber: `+${cleanPhone}`,
          verifiedName: params.name,
          status: 'active',
          inboundCapable: true,
          inboundStatus: 'enabled',
          inboundWebhookUrl: '/webhook/meta',
          throughputLimit: '80 msgs/s',
          qualityRating: 'GREEN',
          messagingLimit: 'TIER_1K',
          profileName: params.name,
          profilePicUrl: 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=150&auto=format&fit=crop&q=80',
          profileDescription: 'Canal oficial WhatsApp Business.',
          createdAt: now,
          updatedAt: now
        });
      }
    }

    this.saveData();
    this.addLog('info', provider === 'cloud_api' ? 'cloud_api' : 'baileys', `Nova instância criada: ${params.name} (${id}) [${provider.toUpperCase()}]`);
    return instance;
  }

  updateInstance(id: string, updates: Partial<WhatsAppInstance>): WhatsAppInstance | null {
    const idx = this.data.instances.findIndex(i => i.id === id);
    if (idx === -1) return null;
    this.data.instances[idx] = {
      ...this.data.instances[idx],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    this.saveData();
    return this.data.instances[idx];
  }

  deleteInstance(id: string): boolean {
    const lenBefore = this.data.instances.length;
    this.data.instances = this.data.instances.filter(i => i.id !== id);
    if (this.data.instances.length !== lenBefore) {
      this.saveData();
      this.addLog('info', 'baileys', `Instância removida: ${id}`);
      return true;
    }
    return false;
  }

  // --- Contacts ---
  getContacts(): Contact[] {
    return this.data.contacts;
  }

  getContact(id: string): Contact | undefined {
    return this.data.contacts.find(c => c.id === id);
  }

  createContact(data: Partial<Contact> & { name: string; phone: string }): Contact {
    const contact: Contact = {
      id: `cont-${Date.now().toString(36)}`,
      name: data.name,
      phone: data.phone.replace(/\D/g, ''),
      email: data.email,
      company: data.company,
      avatar: data.avatar || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(data.name)}`,
      tags: data.tags || ['Novo'],
      notes: data.notes || '',
      source: data.source || 'Manual',
      assignedAgentId: data.assignedAgentId || 'user-2',
      optInStatus: data.optInStatus || 'OPT_IN',
      optInDate: new Date().toISOString(),
      optInSource: data.optInSource || 'Manual CRM',
      createdAt: new Date().toISOString(),
      lastInteractionAt: new Date().toISOString()
    };
    this.data.contacts.unshift(contact);
    this.saveData();
    return contact;
  }

  updateContact(id: string, updates: Partial<Contact>): Contact | null {
    const idx = this.data.contacts.findIndex(c => c.id === id);
    if (idx === -1) return null;
    this.data.contacts[idx] = { ...this.data.contacts[idx], ...updates };
    this.saveData();
    return this.data.contacts[idx];
  }

  deleteContact(id: string): boolean {
    const initialLen = this.data.contacts.length;
    this.data.contacts = this.data.contacts.filter(c => c.id !== id);
    if (this.data.contacts.length !== initialLen) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- Conversations ---
  getConversations(): Conversation[] {
    // Dynamically check 24h window
    const now = Date.now();
    return this.data.conversations.map(conv => {
      let isWindowOpen = true;
      if (conv.lastCustomerMessageAt) {
        const lastMsgTime = new Date(conv.lastCustomerMessageAt).getTime();
        const diffHours = (now - lastMsgTime) / (1000 * 60 * 60);
        isWindowOpen = diffHours < 24;
      }
      return {
        ...conv,
        isWindowOpen
      };
    });
  }

  getConversation(id: string): Conversation | undefined {
    return this.getConversations().find(c => c.id === id);
  }

  createOrGetConversation(instanceId: string, contact: Contact): Conversation {
    let conv = this.data.conversations.find(c => c.contactPhone === contact.phone && c.instanceId === instanceId);
    if (!conv) {
      const now = new Date();
      const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      conv = {
        id: `conv-${Date.now().toString(36)}`,
        instanceId,
        contactId: contact.id,
        contactName: contact.name,
        contactPhone: contact.phone,
        contactAvatar: contact.avatar,
        unreadCount: 1,
        status: 'open',
        assignedAgentId: contact.assignedAgentId || 'user-2',
        assignedAgentName: 'Marina Fontes',
        tags: contact.tags,
        lastMessage: '',
        lastMessageTimestamp: now.toISOString(),
        lastCustomerMessageAt: now.toISOString(),
        windowExpiresAt: expires.toISOString(),
        isWindowOpen: true
      };
      this.data.conversations.unshift(conv);
      this.saveData();
    }
    return conv;
  }

  updateConversation(id: string, updates: Partial<Conversation>): Conversation | null {
    const idx = this.data.conversations.findIndex(c => c.id === id);
    if (idx === -1) return null;
    this.data.conversations[idx] = { ...this.data.conversations[idx], ...updates };
    this.saveData();
    return this.data.conversations[idx];
  }

  // --- Messages ---
  getMessages(conversationId: string): ChatMessage[] {
    return this.data.messages.filter(m => m.conversationId === conversationId);
  }

  addMessage(message: Omit<ChatMessage, 'id' | 'timestamp'> & { id?: string; timestamp?: string }): ChatMessage {
    const newMsg: ChatMessage = {
      id: message.id || `msg-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: message.timestamp || new Date().toISOString(),
      ...message
    };
    this.data.messages.push(newMsg);

    // Update conversation last message & counter
    const conv = this.data.conversations.find(c => c.id === newMsg.conversationId);
    if (conv) {
      conv.lastMessage = newMsg.content || `[${newMsg.type}]`;
      conv.lastMessageTimestamp = newMsg.timestamp;
      if (!newMsg.fromMe) {
        conv.unreadCount = (conv.unreadCount || 0) + 1;
        conv.lastCustomerMessageAt = newMsg.timestamp;
        conv.windowExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        conv.isWindowOpen = true;
      }
    }

    // Update instance stats
    const inst = this.data.instances.find(i => i.id === newMsg.instanceId);
    if (inst) {
      if (newMsg.fromMe) inst.messagesSent++;
      else inst.messagesReceived++;
    }

    this.saveData();
    return newMsg;
  }

  // --- Products Catalog ---
  getProducts(): ProductItem[] {
    return this.data.products;
  }

  getProduct(id: string): ProductItem | undefined {
    return this.data.products.find(p => p.id === id);
  }

  createProduct(data: Omit<ProductItem, 'id'>): ProductItem {
    const newProduct: ProductItem = {
      id: `prod-${Date.now().toString(36)}`,
      ...data
    };
    this.data.products.unshift(newProduct);
    this.saveData();
    this.addLog('info', 'crm', `Novo produto cadastrado no catálogo: ${newProduct.title} (R$ ${newProduct.price})`);
    return newProduct;
  }

  updateProduct(id: string, updates: Partial<ProductItem>): ProductItem | null {
    const idx = this.data.products.findIndex(p => p.id === id);
    if (idx === -1) return null;
    this.data.products[idx] = { ...this.data.products[idx], ...updates };
    this.saveData();
    return this.data.products[idx];
  }

  deleteProduct(id: string): boolean {
    const lenBefore = this.data.products.length;
    this.data.products = this.data.products.filter(p => p.id !== id);
    if (this.data.products.length !== lenBefore) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- Templates ---
  getTemplates(): WhatsAppTemplate[] {
    return this.data.templates;
  }

  getTemplate(id: string): WhatsAppTemplate | undefined {
    return this.data.templates.find(t => t.id === id);
  }

  createTemplate(template: Omit<WhatsAppTemplate, 'id' | 'status' | 'qualityRating' | 'lastUpdated'>): WhatsAppTemplate {
    const newTpl: WhatsAppTemplate = {
      id: `tpl-${Date.now().toString(36)}`,
      status: 'APPROVED', // In sandbox / cloud API mock, automatically approve
      qualityRating: 'HIGH',
      lastUpdated: new Date().toISOString(),
      ...template
    };
    this.data.templates.unshift(newTpl);
    this.saveData();
    this.addLog('info', 'cloud_api', `Template submetido à Meta: "${newTpl.name}" (${newTpl.category})`);
    return newTpl;
  }

  deleteTemplate(id: string): boolean {
    const len = this.data.templates.length;
    this.data.templates = this.data.templates.filter(t => t.id !== id);
    if (this.data.templates.length !== len) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- WhatsApp Flows ---
  getFlows(): WhatsAppFlow[] {
    return this.data.flows;
  }

  createFlow(flow: Omit<WhatsAppFlow, 'id' | 'createdAt'>): WhatsAppFlow {
    const newFlow: WhatsAppFlow = {
      id: `flow-${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      ...flow
    };
    this.data.flows.unshift(newFlow);
    this.saveData();
    this.addLog('info', 'cloud_api', `Novo WhatsApp Flow publicado: "${newFlow.name}"`);
    return newFlow;
  }

  deleteFlow(id: string): boolean {
    const len = this.data.flows.length;
    this.data.flows = this.data.flows.filter(f => f.id !== id);
    if (this.data.flows.length !== len) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- Campaigns ---
  getCampaigns(): Campaign[] {
    return this.data.campaigns;
  }

  createCampaign(campaign: Omit<Campaign, 'id' | 'sentCount' | 'deliveredCount' | 'readCount' | 'failedCount' | 'createdAt'>): Campaign {
    const newCamp: Campaign = {
      id: `camp-${Date.now().toString(36)}`,
      sentCount: 0,
      deliveredCount: 0,
      readCount: 0,
      failedCount: 0,
      createdAt: new Date().toISOString(),
      ...campaign
    };
    this.data.campaigns.unshift(newCamp);
    this.saveData();
    this.addLog('info', 'campaign', `Nova campanha criada: "${newCamp.name}" para ${newCamp.audienceCount} contatos`);
    return newCamp;
  }

  updateCampaign(id: string, updates: Partial<Campaign>): Campaign | null {
    const idx = this.data.campaigns.findIndex(c => c.id === id);
    if (idx === -1) return null;
    this.data.campaigns[idx] = { ...this.data.campaigns[idx], ...updates };
    this.saveData();
    return this.data.campaigns[idx];
  }

  // --- Leads / CRM ---
  getLeads(): Lead[] {
    return this.data.leads;
  }

  getLead(id: string): Lead | undefined {
    return this.data.leads.find(l => l.id === id);
  }

  createLead(leadData: Partial<Lead> & { title: string; stageId: string }): Lead {
    const newLead: Lead = {
      id: `lead-${Date.now().toString(36)}`,
      title: leadData.title,
      contactId: leadData.contactId || 'cont-1',
      contactName: leadData.contactName || 'Contato Novo',
      contactPhone: leadData.contactPhone || '5511999999999',
      contactEmail: leadData.contactEmail,
      company: leadData.company,
      stageId: leadData.stageId,
      pipelineId: leadData.pipelineId || 'pipeline-default',
      value: Number(leadData.value) || 0,
      priority: leadData.priority || 'medium',
      assignedAgentId: leadData.assignedAgentId || 'user-2',
      assignedAgentName: leadData.assignedAgentName || 'Marina Fontes',
      returnDate: leadData.returnDate,
      tags: leadData.tags || ['Lead'],
      notes: leadData.notes || '',
      productId: leadData.productId,
      productName: leadData.productName,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastInteractionAt: new Date().toISOString()
    };
    this.data.leads.unshift(newLead);
    this.saveData();
    this.addLog('info', 'crm', `Novo lead criado: ${newLead.title} (R$ ${newLead.value})`);
    return newLead;
  }

  updateLead(id: string, updates: Partial<Lead>): Lead | null {
    const idx = this.data.leads.findIndex(l => l.id === id);
    if (idx === -1) return null;
    this.data.leads[idx] = {
      ...this.data.leads[idx],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    this.saveData();
    return this.data.leads[idx];
  }

  moveLeadStage(leadId: string, targetStageId: string): Lead | null {
    const lead = this.data.leads.find(l => l.id === leadId);
    if (!lead) return null;
    const oldStage = lead.stageId;
    lead.stageId = targetStageId;
    lead.updatedAt = new Date().toISOString();
    lead.lastInteractionAt = new Date().toISOString();
    this.saveData();
    this.addLog('info', 'crm', `Lead "${lead.title}" movido da etapa ${oldStage} para ${targetStageId}`);
    return lead;
  }

  deleteLead(id: string): boolean {
    const initialLen = this.data.leads.length;
    this.data.leads = this.data.leads.filter(l => l.id !== id);
    if (this.data.leads.length !== initialLen) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- Pipelines ---
  getPipelines(): Pipeline[] {
    return this.data.pipelines;
  }

  // --- Automations ---
  getAutomations(): AutomationRule[] {
    return this.data.automations;
  }

  createAutomation(rule: Omit<AutomationRule, 'id' | 'executionCount'>): AutomationRule {
    const newRule: AutomationRule = {
      id: `auto-${Date.now().toString(36)}`,
      executionCount: 0,
      ...rule
    };
    this.data.automations.push(newRule);
    this.saveData();
    return newRule;
  }

  updateAutomation(id: string, updates: Partial<AutomationRule>): AutomationRule | null {
    const idx = this.data.automations.findIndex(a => a.id === id);
    if (idx === -1) return null;
    this.data.automations[idx] = { ...this.data.automations[idx], ...updates };
    this.saveData();
    return this.data.automations[idx];
  }

  deleteAutomation(id: string): boolean {
    const initialLen = this.data.automations.length;
    this.data.automations = this.data.automations.filter(a => a.id !== id);
    if (this.data.automations.length !== initialLen) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- Chatbot ---
  getChatbotConfig(): ChatbotConfig {
    return this.data.chatbot;
  }

  updateChatbotConfig(updates: Partial<ChatbotConfig>): ChatbotConfig {
    this.data.chatbot = { ...this.data.chatbot, ...updates };
    this.saveData();
    return this.data.chatbot;
  }

  // --- Webhooks ---
  getWebhooks(): WebhookEndpoint[] {
    return this.data.webhooks;
  }

  createWebhook(endpoint: Omit<WebhookEndpoint, 'id' | 'createdAt' | 'failureCount'>): WebhookEndpoint {
    const newWh: WebhookEndpoint = {
      id: `wh-${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      failureCount: 0,
      ...endpoint
    };
    this.data.webhooks.push(newWh);
    this.saveData();
    return newWh;
  }

  updateWebhook(id: string, updates: Partial<WebhookEndpoint>): WebhookEndpoint | null {
    const idx = this.data.webhooks.findIndex(w => w.id === id);
    if (idx === -1) return null;
    this.data.webhooks[idx] = { ...this.data.webhooks[idx], ...updates };
    this.saveData();
    return this.data.webhooks[idx];
  }

  deleteWebhook(id: string): boolean {
    const initialLen = this.data.webhooks.length;
    this.data.webhooks = this.data.webhooks.filter(w => w.id !== id);
    if (this.data.webhooks.length !== initialLen) {
      this.saveData();
      return true;
    }
    return false;
  }

  addWebhookLog(log: Omit<WebhookLog, 'id' | 'timestamp'>): WebhookLog {
    const newLog: WebhookLog = {
      id: `whl-${Date.now().toString(36)}`,
      timestamp: new Date().toISOString(),
      ...log
    };
    this.data.webhookLogs.unshift(newLog);
    if (this.data.webhookLogs.length > 100) this.data.webhookLogs.pop();
    this.saveData();
    return newLog;
  }

  getWebhookLogs(): WebhookLog[] {
    return this.data.webhookLogs;
  }

  // --- Users & Api Keys ---
  getUsers(): SystemUser[] {
    return this.data.users;
  }

  // --- Authentication ---
  getAuthUsers(): AuthUser[] {
    return this.data.authUsers;
  }

  getAuthUser(id: string): AuthUser | undefined {
    return this.data.authUsers.find(u => u.id === id);
  }

  getAuthUserByEmail(email: string): AuthUser | undefined {
    return this.data.authUsers.find(u => u.email === email);
  }

  createAuthUser(data: {
    name: string;
    email: string;
    password: string;
    role?: UserRole;
    avatar?: string;
  }): AuthUser {
    const user: AuthUser = {
      id: `auth-user-${Date.now().toString(36)}`,
      name: data.name,
      email: data.email,
      role: data.role || 'agent',
      status: 'active',
      avatar: data.avatar,
      passwordHash: hashPassword(data.password),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    this.data.authUsers.push(user);
    this.saveData();
    return user;
  }

  updateAuthUser(id: string, updates: Partial<AuthUser>): AuthUser | null {
    const idx = this.data.authUsers.findIndex(u => u.id === id);
    if (idx === -1) return null;
    this.data.authUsers[idx] = { ...this.data.authUsers[idx], ...updates, updatedAt: new Date().toISOString() };
    this.saveData();
    return this.data.authUsers[idx];
  }

  verifyPassword(email: string, password: string): AuthUser | null {
    const user = this.getAuthUserByEmail(email);
    if (!user || user.status !== 'active') return null;
    if (!verifyPassword(password, user.passwordHash)) return null;
    return user;
  }

  createAuthSession(userId: string, ipAddress?: string, userAgent?: string): AuthSession {
    const session = this.createAuthSessionNoSave(userId, ipAddress, userAgent);
    this.saveData();
    return session;
  }

  createAuthSessionNoSave(userId: string, ipAddress?: string, userAgent?: string): AuthSession {
    const token = crypto.randomBytes(32).toString('hex');
    const refreshToken = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(); // 7 days
    const session: AuthSession = {
      id: `auth-session-${Date.now().toString(36)}`,
      userId,
      token,
      refreshToken,
      expiresAt,
      createdAt: new Date().toISOString(),
      ipAddress,
      userAgent
    };
    this.data.authSessions.push(session);
    return session;
  }

  getAuthSession(token: string): AuthSession | undefined {
    return this.data.authSessions.find(s => s.token === token && new Date(s.expiresAt) > new Date());
  }

  getAuthSessionByRefreshToken(refreshToken: string): AuthSession | undefined {
    return this.data.authSessions.find(s => s.refreshToken === refreshToken && new Date(s.expiresAt) > new Date());
  }

  getAuthSessionsByUserId(userId: string): AuthSession[] {
    return this.data.authSessions.filter(s => s.userId === userId && new Date(s.expiresAt) > new Date());
  }

  deleteAuthSession(token: string): boolean {
    const initialLen = this.data.authSessions.length;
    this.data.authSessions = this.data.authSessions.filter(s => s.token !== token);
    if (this.data.authSessions.length !== initialLen) {
      this.saveData();
      return true;
    }
    return false;
  }

  deleteExpiredAuthSessions(): number {
    const now = new Date();
    const initialLen = this.data.authSessions.length;
    this.data.authSessions = this.data.authSessions.filter(s => new Date(s.expiresAt) > now);
    const deleted = initialLen - this.data.authSessions.length;
    if (deleted > 0) this.saveData();
    return deleted;
  }

  updateAuthUserLastLogin(userId: string): void {
    const user = this.data.authUsers.find(u => u.id === userId);
    if (user) {
      user.lastLoginAt = new Date().toISOString();
      this.saveData();
    }
  }

  updateAuthUserLastLoginNoSave(userId: string): void {
    const user = this.data.authUsers.find(u => u.id === userId);
    if (user) {
      user.lastLoginAt = new Date().toISOString();
    }
  }

  deleteAuthUser(id: string): boolean {
    const initialLen = this.data.authUsers.length;
    this.data.authUsers = this.data.authUsers.filter(u => u.id !== id);
    // Also delete associated sessions
    this.data.authSessions = this.data.authSessions.filter(s => s.userId !== id);
    if (this.data.authUsers.length !== initialLen) {
      this.saveData();
      return true;
    }
    return false;
  }

  getApiKeys(): ApiKey[] {
    return this.data.apiKeys;
  }

  createApiKey(name: string, permissions: string[]): { key: string; apiKeyRecord: ApiKey } {
    const rawKey = `wac_live_${Math.random().toString(36).substring(2, 10)}${Math.random().toString(36).substring(2, 10)}`;
    const prefix = rawKey.substring(0, 12);
    const keyMasked = `${prefix}********************${rawKey.slice(-4)}`;
    const apiKeyRecord: ApiKey = {
      id: `key-${Date.now().toString(36)}`,
      name,
      prefix,
      keyMasked,
      permissions: permissions.length ? permissions : ['*'],
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString()
    };
    this.data.apiKeys.push(apiKeyRecord);
    this.saveData();
    return { key: rawKey, apiKeyRecord };
  }

  deleteApiKey(id: string): boolean {
    const initialLen = this.data.apiKeys.length;
    this.data.apiKeys = this.data.apiKeys.filter(k => k.id !== id);
    if (this.data.apiKeys.length !== initialLen) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- Logs ---
  getLogs(): SystemLogEntry[] {
    return this.data.logs;
  }

  addLog(level: 'info' | 'warn' | 'error', module: SystemLogEntry['module'], message: string, details?: any): SystemLogEntry {
    const log: SystemLogEntry = {
      id: `log-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 5)}`,
      level,
      module,
      message,
      details,
      timestamp: new Date().toISOString()
    };
    this.data.logs.unshift(log);
    if (this.data.logs.length > 200) this.data.logs.pop();
    this.saveData();
    return log;
  }

  addLogNoSave(level: 'info' | 'warn' | 'error', module: SystemLogEntry['module'], message: string, details?: any): SystemLogEntry {
    const log: SystemLogEntry = {
      id: `log-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 5)}`,
      level,
      module,
      message,
      details,
      timestamp: new Date().toISOString()
    };
    this.data.logs.unshift(log);
    if (this.data.logs.length > 200) this.data.logs.pop();
    return log;
  }

  // Public method to persist all in-memory changes to SQLite
  persist(): void {
    this.saveData();
  }

  // --- Analytics ---
  getAnalyticsSummary(): AnalyticsSummary {
    const totalSent = this.data.instances.reduce((acc, i) => acc + (i.messagesSent || 0), 0);
    const totalReceived = this.data.instances.reduce((acc, i) => acc + (i.messagesReceived || 0), 0);
    const openConversations = this.data.conversations.filter(c => c.status === 'open').length;
    const closedConversations = this.data.conversations.filter(c => c.status === 'closed').length;
    const totalLeads = this.data.leads.length;
    const convertedLeads = this.data.leads.filter(l => l.stageId === 'stage-fechado').length;
    const totalPipelineValue = this.data.leads.reduce((acc, l) => acc + (l.value || 0), 0);
    const totalContacts = this.data.contacts.length;
    const connectedInstances = this.data.instances.filter(i => i.status === 'connected').length;
    const cloudApiInstances = this.data.instances.filter(i => i.provider === 'cloud_api').length;
    const baileysInstances = this.data.instances.filter(i => i.provider === 'baileys').length;

    // Stages grouping
    const stageMap: Record<string, { count: number; value: number }> = {};
    INITIAL_PIPELINE.stages.forEach(s => { stageMap[s.id] = { count: 0, value: 0 }; });
    this.data.leads.forEach(l => {
      if (stageMap[l.stageId]) {
        stageMap[l.stageId].count++;
        stageMap[l.stageId].value += l.value || 0;
      }
    });

    const leadsByStage = INITIAL_PIPELINE.stages.map(s => ({
      stageId: s.id,
      stageName: s.title,
      count: stageMap[s.id]?.count || 0,
      value: stageMap[s.id]?.value || 0
    }));

    const dailyMessages = [
      { date: 'Segunda', sent: 320, received: 450 },
      { date: 'Terça', sent: 480, received: 610 },
      { date: 'Quarta', sent: 590, received: 720 },
      { date: 'Quinta', sent: 640, received: 830 },
      { date: 'Sexta', sent: 710, received: 940 },
      { date: 'Sábado', sent: 230, received: 310 },
      { date: 'Hoje', sent: Math.round(totalSent * 0.18), received: Math.round(totalReceived * 0.22) }
    ];

    const conversionRate = totalLeads > 0 ? Math.round((convertedLeads / totalLeads) * 100) : 0;

    const agentPerformance = INITIAL_USERS.filter(u => u.role !== 'super_admin').map(u => ({
      agentName: u.name,
      openChats: this.data.conversations.filter(c => c.assignedAgentId === u.id && c.status === 'open').length,
      resolvedChats: Math.floor(Math.random() * 30) + 12,
      avgResponseMin: parseFloat((Math.random() * 2 + 1.2).toFixed(1))
    }));

    return {
      totalSent,
      totalReceived,
      openConversations,
      closedConversations,
      totalLeads,
      convertedLeads,
      totalPipelineValue,
      totalContacts,
      connectedInstances,
      cloudApiInstances,
      baileysInstances,
      todaySent: Math.round(totalSent * 0.18),
      todayReceived: Math.round(totalReceived * 0.22),
      conversionRate,
      dailyMessages,
      leadsByStage,
      agentPerformance
    };
  }

  // --- WABA Phone Numbers ---
  getWabaPhoneNumbers(wabaId?: string): WabaPhoneNumber[] {
    if (wabaId) {
      return this.data.wabaPhoneNumbers.filter(p => p.wabaId === wabaId);
    }
    return this.data.wabaPhoneNumbers;
  }

  getWabaPhoneNumber(id: string): WabaPhoneNumber | undefined {
    return this.data.wabaPhoneNumbers.find(p => p.id === id);
  }

  createWabaPhoneNumber(params: {
    wabaId: string;
    phoneNumberId: string;
    displayPhoneNumber: string;
    verifiedName: string;
    status?: 'active' | 'inactive';
    inboundCapable?: boolean;
    throughputLimit?: string;
    qualityRating?: WabaPhoneNumber['qualityRating'];
    messagingLimit?: WabaPhoneNumber['messagingLimit'];
    linkedBaileysInstanceId?: string;
    profileName?: string;
    profilePicUrl?: string;
    profileDescription?: string;
  }): WabaPhoneNumber {
    const now = new Date().toISOString();
    const inboundCapable = params.inboundCapable !== undefined ? params.inboundCapable : true;
    const item: WabaPhoneNumber = {
      id: `waba-num-${Date.now().toString(36)}`,
      wabaId: params.wabaId,
      phoneNumberId: params.phoneNumberId,
      displayPhoneNumber: params.displayPhoneNumber,
      verifiedName: params.verifiedName,
      status: params.status || 'active',
      inboundCapable,
      inboundStatus: inboundCapable ? 'enabled' : 'disabled',
      inboundWebhookUrl: inboundCapable ? '/webhook/meta' : undefined,
      throughputLimit: params.throughputLimit || '80 msgs/s',
      qualityRating: params.qualityRating || 'GREEN',
      messagingLimit: params.messagingLimit || 'TIER_1K',
      linkedBaileysInstanceId: params.linkedBaileysInstanceId,
      profileName: params.profileName || params.verifiedName,
      profilePicUrl: params.profilePicUrl || 'https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=150&auto=format&fit=crop&q=80',
      profileDescription: params.profileDescription || 'Canal oficial de atendimento WhatsApp Business.',
      createdAt: now,
      updatedAt: now
    };
    this.data.wabaPhoneNumbers.unshift(item);
    this.saveData();
    this.addLog('info', 'cloud_api', `Número ${item.displayPhoneNumber} vinculado à conta WABA ${item.wabaId}`);
    return item;
  }

  updateWabaPhoneNumber(id: string, updates: Partial<WabaPhoneNumber>): WabaPhoneNumber | null {
    const idx = this.data.wabaPhoneNumbers.findIndex(p => p.id === id);
    if (idx === -1) return null;
    this.data.wabaPhoneNumbers[idx] = {
      ...this.data.wabaPhoneNumbers[idx],
      ...updates,
      updatedAt: new Date().toISOString()
    };
    this.saveData();
    return this.data.wabaPhoneNumbers[idx];
  }

  deleteWabaPhoneNumber(id: string): boolean {
    const before = this.data.wabaPhoneNumbers.length;
    this.data.wabaPhoneNumbers = this.data.wabaPhoneNumbers.filter(p => p.id !== id);
    if (this.data.wabaPhoneNumbers.length !== before) {
      this.saveData();
      return true;
    }
    return false;
  }

  // --- SQLite Diagnostics & Auto-Installer ---
  getSqliteDiagnostics(): SqliteEnvironmentInfo {
    return buildSqliteDiagnostics(this.sqliteDb, this.sqlitePath, this.envInfo);
  }

  reinitializeSqlite(): SqliteEnvironmentInfo {
    applySqliteSchema(this.sqliteDb, this.envInfo);
    this.syncAllToSqlite(this.data);
    this.addLog('info', 'crm', `Banco SQLite reverificado para ambiente ${this.envInfo.osLabel}`);
    return this.getSqliteDiagnostics();
  }
}

export const db = new DatabaseService();
