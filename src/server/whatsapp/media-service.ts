import path from 'path';
import {
  getContentType,
  normalizeMessageContent,
  type AnyMessageContent,
  type NativeFlowButton,
  type WAMediaUpload,
  type WAMessage
} from '@whiskeysockets/baileys';
import type { MessageType } from '../../types';
import { validatePublicHttpUrl } from '../webhook-security';
import type { WhatsAppOutboundMessageInput } from './types';

const MIME_BY_EXTENSION: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.zip': 'application/zip',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg; codecs=opus'
};

const MAX_DATA_URI_BYTES = 25 * 1024 * 1024;

export interface ExtractedInboundPayload {
  type: MessageType;
  content: string;
  mediaUrl?: string;
  fileName?: string;
}

export class MediaService {
  inferMimeType(fileName?: string, urlOrData?: string, fallback = 'application/octet-stream'): string {
    if (urlOrData?.startsWith('data:')) {
      const semi = urlOrData.indexOf(';');
      const comma = urlOrData.indexOf(',');
      const end = semi !== -1 && (comma === -1 || semi < comma) ? semi : comma;
      if (end > 5) {
        return urlOrData.slice(5, end).trim() || fallback;
      }
    }

    const source = fileName || urlOrData || '';
    const cleaned = source.split('?')[0].split('#')[0];
    const ext = path.extname(cleaned).toLowerCase();
    return MIME_BY_EXTENSION[ext] || fallback;
  }

  async resolveMediaUpload(mediaUrl?: string): Promise<WAMediaUpload> {
    if (!mediaUrl || typeof mediaUrl !== 'string' || !mediaUrl.trim()) {
      throw new Error('URL ou conteúdo de mídia é obrigatório para envio de arquivo.');
    }

    const trimmed = mediaUrl.trim();
    if (trimmed.startsWith('data:')) {
      const match = /^data:([a-zA-Z0-9/+.-]+(?:;[a-zA-Z0-9=.-]+)*);base64,([A-Za-z0-9+/=]+)$/.exec(
        trimmed
      );
      if (!match) {
        throw new Error('Data URI de mídia inválido. Use base64 válido.');
      }
      const buffer = Buffer.from(match[2], 'base64');
      if (buffer.byteLength === 0 || buffer.byteLength > MAX_DATA_URI_BYTES) {
        throw new Error('Tamanho da mídia fora dos limites permitidos (máximo 25 MB).');
      }
      return buffer;
    }

    const validatedUrl = await validatePublicHttpUrl(trimmed);
    return { url: validatedUrl.toString() };
  }

  async buildOutboundContent(input: WhatsAppOutboundMessageInput): Promise<{
    baileysContent: AnyMessageContent;
    summaryText: string;
  }> {
    switch (input.type) {
      case 'text': {
        const text = (input.text ?? '').trim();
        if (!text) {
          throw new Error('O texto da mensagem não pode ser vazio.');
        }
        return {
          baileysContent: { text },
          summaryText: text
        };
      }

      case 'image': {
        const image = await this.resolveMediaUpload(input.mediaUrl);
        const caption = input.text?.trim() || undefined;
        return {
          baileysContent: { image, caption },
          summaryText: caption || '[Imagem]'
        };
      }

      case 'video': {
        const video = await this.resolveMediaUpload(input.mediaUrl);
        const caption = input.text?.trim() || undefined;
        return {
          baileysContent: { video, caption },
          summaryText: caption || '[Vídeo]'
        };
      }

      case 'audio': {
        const audio = await this.resolveMediaUpload(input.mediaUrl);
        const mimetype = this.inferMimeType(input.fileName, input.mediaUrl, 'audio/ogg; codecs=opus');
        return {
          baileysContent: { audio, ptt: true, mimetype },
          summaryText: input.text?.trim() || '[Áudio]'
        };
      }

      case 'document': {
        const document = await this.resolveMediaUpload(input.mediaUrl);
        const fileName = input.fileName || 'documento';
        const mimetype = this.inferMimeType(fileName, input.mediaUrl, 'application/pdf');
        const caption = input.text?.trim() || undefined;
        return {
          baileysContent: { document, mimetype, fileName, caption },
          summaryText: caption || fileName
        };
      }

      case 'product': {
        const product = input.productData;
        if (!product) {
          throw new Error('Dados do produto são obrigatórios para envio de produto.');
        }
        const priceFormatted = `${product.currency || 'BRL'} ${Number(product.price).toFixed(2)}`;
        const summary = input.text?.trim() || `${product.title} — ${priceFormatted}`;

        if (product.imageUrl) {
          const productImage = await this.resolveMediaUpload(product.imageUrl);
          return {
            baileysContent: {
              product: {
                productId: product.productId,
                title: product.title,
                description: product.description || '',
                currencyCode: product.currency || 'BRL',
                priceAmount1000: Math.round(Number(product.price) * 1000),
                productImage
              },
              body: summary,
              footer: product.description || undefined
            },
            summaryText: summary
          };
        }

        const fallbackLines = [
          `*${product.title}*`,
          `Valor: ${priceFormatted}`,
          product.description || ''
        ].filter(Boolean);
        return {
          baileysContent: { text: fallbackLines.join('\n') },
          summaryText: summary
        };
      }

      case 'interactive': {
        const interactive = input.interactiveData;
        if (!interactive) {
          throw new Error('interactiveData é obrigatório para envio de mensagem interativa.');
        }
        const body = (input.text || interactive.header || 'Selecione uma opção').trim();

        if (interactive.type === 'list' && interactive.sections && interactive.sections.length > 0) {
          return {
            baileysContent: {
              list: {
                title: interactive.header,
                body,
                footer: interactive.footer,
                buttonText: 'Ver opções',
                sections: interactive.sections.map((section) => ({
                  title: section.title,
                  rows: section.rows.map((row) => ({
                    id: row.id,
                    title: row.title,
                    description: row.description
                  }))
                }))
              }
            },
            summaryText: body
          };
        }

        const buttons = interactive.buttons || [];
        const onlyReplyButtons =
          buttons.length > 0 && buttons.every((btn) => btn.type === 'reply');

        if (onlyReplyButtons) {
          return {
            baileysContent: {
              replyButtons: {
                body,
                footer: interactive.footer,
                header: interactive.header ? { title: interactive.header } : undefined,
                buttons: buttons.map((btn) => ({
                  id: btn.id,
                  text: btn.title
                }))
              }
            },
            summaryText: body
          };
        }

        const nativeButtons: NativeFlowButton[] = [];
        for (const btn of buttons) {
          if (btn.type === 'url' && btn.url) {
            const safeUrl = await validatePublicHttpUrl(btn.url);
            nativeButtons.push({
              type: 'cta_url',
              text: btn.title,
              url: safeUrl.toString()
            });
          } else if (btn.type === 'call' && btn.phone) {
            nativeButtons.push({
              type: 'cta_call',
              text: btn.title,
              phoneNumber: btn.phone
            });
          } else {
            nativeButtons.push({
              type: 'quick_reply',
              id: btn.id,
              text: btn.title
            });
          }
        }

        if (nativeButtons.length === 0) {
          return {
            baileysContent: { text: body },
            summaryText: body
          };
        }

        return {
          baileysContent: {
            interactive: {
              body,
              footer: interactive.footer,
              header: interactive.header ? { title: interactive.header } : undefined,
              nativeFlow: {
                buttons: nativeButtons
              }
            }
          },
          summaryText: body
        };
      }

      default:
        throw new Error(`Tipo de mensagem não suportado: "${String(input.type)}".`);
    }
  }

  extractInboundPayload(msg: WAMessage): ExtractedInboundPayload | null {
    const normalized = normalizeMessageContent(msg.message);
    if (!normalized) return null;

    const contentType = getContentType(normalized);
    if (!contentType) return null;

    if (contentType === 'conversation' && typeof normalized.conversation === 'string') {
      return {
        type: 'text',
        content: normalized.conversation
      };
    }

    if (contentType === 'extendedTextMessage' && normalized.extendedTextMessage?.text) {
      return {
        type: 'text',
        content: normalized.extendedTextMessage.text
      };
    }

    if (contentType === 'imageMessage' && normalized.imageMessage) {
      return {
        type: 'image',
        content: normalized.imageMessage.caption || '[Imagem recebida]',
        mediaUrl: normalized.imageMessage.url || undefined
      };
    }

    if (contentType === 'videoMessage' && normalized.videoMessage) {
      return {
        type: 'video',
        content: normalized.videoMessage.caption || '[Vídeo recebido]',
        mediaUrl: normalized.videoMessage.url || undefined
      };
    }

    if (contentType === 'audioMessage' && normalized.audioMessage) {
      return {
        type: 'audio',
        content: '[Mensagem de voz]',
        mediaUrl: normalized.audioMessage.url || undefined
      };
    }

    if (contentType === 'documentMessage' && normalized.documentMessage) {
      const fileName = normalized.documentMessage.fileName || 'documento';
      return {
        type: 'document',
        content: normalized.documentMessage.caption || `[Documento: ${fileName}]`,
        mediaUrl: normalized.documentMessage.url || undefined,
        fileName
      };
    }

    if (contentType === 'stickerMessage') {
      return {
        type: 'image',
        content: '[Figurinha]',
        mediaUrl: normalized.stickerMessage?.url || undefined
      };
    }

    if (contentType === 'locationMessage' && normalized.locationMessage) {
      const lat = normalized.locationMessage.degreesLatitude;
      const lng = normalized.locationMessage.degreesLongitude;
      const label = normalized.locationMessage.name || normalized.locationMessage.address || '';
      const coords =
        lat !== undefined && lng !== undefined ? `${lat}, ${lng}` : 'Localização compartilhada';
      return {
        type: 'location',
        content: label ? `${label} (${coords})` : coords
      };
    }

    if (contentType === 'buttonsResponseMessage' && normalized.buttonsResponseMessage) {
      return {
        type: 'text',
        content:
          normalized.buttonsResponseMessage.selectedDisplayText ||
          normalized.buttonsResponseMessage.selectedButtonId ||
          '[Resposta de botão]'
      };
    }

    if (contentType === 'templateButtonReplyMessage' && normalized.templateButtonReplyMessage) {
      return {
        type: 'text',
        content:
          normalized.templateButtonReplyMessage.selectedDisplayText ||
          normalized.templateButtonReplyMessage.selectedId ||
          '[Resposta de botão]'
      };
    }

    if (contentType === 'listResponseMessage' && normalized.listResponseMessage) {
      return {
        type: 'text',
        content:
          normalized.listResponseMessage.title ||
          normalized.listResponseMessage.singleSelectReply?.selectedRowId ||
          '[Item selecionado]'
      };
    }

    if (contentType === 'interactiveResponseMessage' && normalized.interactiveResponseMessage) {
      const native = normalized.interactiveResponseMessage.nativeFlowResponseMessage;
      let parsedText: string | undefined;
      if (native?.paramsJson) {
        try {
          const parsed = JSON.parse(native.paramsJson) as { id?: string; display_text?: string };
          parsedText = parsed.display_text || parsed.id;
        } catch {
          // Ignore invalid JSON.
        }
      }
      return {
        type: 'text',
        content:
          normalized.interactiveResponseMessage.body?.text ||
          parsedText ||
          '[Resposta interativa]'
      };
    }

    return null;
  }
}
