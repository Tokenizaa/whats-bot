import { GoogleGenAI } from '@google/genai';

export class AIService {
  private ai: GoogleGenAI | null = null;

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      this.ai = new GoogleGenAI({ apiKey });
    }
  }

  async generateChatbotReply(userMessage: string, history: { role: 'user' | 'model'; content: string }[], systemPrompt?: string): Promise<string> {
    const defaultPrompt = 'Você é a assistente de atendimento virtual da WA Connect. Seja cordial, profissional, ágil e concisa em português do Brasil. Se o cliente solicitar planos, informe que temos planos a partir de R$ 197/mês. Se quiser falar com atendente, diga que já está repassando a um consultor.';
    const prompt = systemPrompt || defaultPrompt;

    if (this.ai && process.env.GEMINI_API_KEY) {
      try {
        const historyText = history
          .map(message => `${message.role === 'user' ? 'Cliente' : 'Atendente'}: ${message.content}`)
          .join('\n');
        const response = await this.ai.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: [
            {
              role: 'user',
              parts: [{
                text: `Instrução do Sistema: ${prompt}\n\nHistórico recente:\n${historyText || '(sem mensagens anteriores)'}\n\nMensagem atual do cliente: ${userMessage}`
              }]
            }
          ]
        });

        const reply = response.text?.trim();
        if (reply) return reply;
      } catch (err) {
        console.warn('[AI Service] Gemini call failed or quota reached, falling back to smart heuristic:', err);
      }
    }

    // Smart heuristic fallback when API key is not yet configured or on network limits
    const lower = userMessage.toLowerCase();
    if (lower.includes('preço') || lower.includes('valor') || lower.includes('plano') || lower.includes('quanto')) {
      return 'Nossos planos iniciam em R$ 197/mês no plano Self-Hosted (instâncias ilimitadas) e R$ 497/mês no plano Cloud com alta disponibilidade. Gostaria de agendar uma demonstração guiada?';
    }
    if (lower.includes('atendente') || lower.includes('humano') || lower.includes('pessoa') || lower.includes('suporte')) {
      return 'Perfeito! Já transferi seu atendimento para nossa equipe. Um consultor entrará em contato em instantes.';
    }
    if (lower.includes('olá') || lower.includes('ola') || lower.includes('oi') || lower.includes('bom dia') || lower.includes('boa tarde')) {
      return 'Olá! Tudo bem? Sou o assistente virtual da WA Connect. Como posso te ajudar hoje com automações e atendimento via WhatsApp?';
    }
    if (lower.includes('demonstração') || lower.includes('demo') || lower.includes('apresentação')) {
      return 'Com certeza! Posso agendar uma demonstração completa do CRM Kanban e do Baileys para seu time. Qual o melhor horário para você?';
    }

    return `Agradeço seu contato! Registrei sua mensagem: "${userMessage}". Um de nossos especialistas já está analisando sua solicitação para dar continuidade ao atendimento.`;
  }
}

export const aiService = new AIService();
