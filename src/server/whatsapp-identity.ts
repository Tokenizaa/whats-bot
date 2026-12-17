import { jidNormalizedUser } from '@whiskeysockets/baileys';

export interface NormalizedWhatsAppAddress {
  phone: string;
  jid: string;
}

export interface IncomingWhatsAppIdentity extends NormalizedWhatsAppAddress {
  whatsappJid: string;
  alternateJid?: string;
  isGroup: boolean;
}

/** Normalize a phone number, explicit PN JID, or explicit LID without guessing identities. */
export function normalizeContactAddress(address: string): NormalizedWhatsAppAddress {
  const value = address.trim();
  if (!value) throw new Error('Destino WhatsApp inválido');

  const digits = value.replace(/\D/g, '');
  const jid = value.includes('@')
    ? jidNormalizedUser(value)
    : value.startsWith('LID:')
      ? value.slice(4) + '@lid'
      : digits + '@s.whatsapp.net';

  if (jid === '@s.whatsapp.net' || jid === '@lid' || (!value.includes('@') && !value.startsWith('LID:') && !digits)) {
    throw new Error('Destino WhatsApp inválido');
  }

  if (jid.endsWith('@lid')) return { phone: `LID:${jid.split('@')[0]}`, jid };
  if (jid.endsWith('@s.whatsapp.net')) return { phone: jid.split('@')[0], jid };
  return { phone: jid, jid };
}

/**
 * Resolve a direct inbound identity. The primary JID remains authoritative;
 * the alternate PN is only a phone/display lookup hint, never a replacement JID.
 */
export function resolveIncomingIdentity(remoteJid: string, remoteJidAlt?: string | null): IncomingWhatsAppIdentity {
  const whatsappJid = jidNormalizedUser(remoteJid);
  const alternateJid = remoteJidAlt ? jidNormalizedUser(remoteJidAlt) : undefined;
  const isGroup = whatsappJid.endsWith('@g.us');

  if (isGroup) {
    return { phone: whatsappJid, jid: whatsappJid, whatsappJid, alternateJid, isGroup: true };
  }

  const phoneJid = whatsappJid.endsWith('@s.whatsapp.net')
    ? whatsappJid
    : alternateJid?.endsWith('@s.whatsapp.net')
      ? alternateJid
      : undefined;

  const phone = phoneJid
    ? phoneJid.split('@')[0]
    : `LID:${whatsappJid.split('@')[0]}`;

  return { phone, jid: whatsappJid, whatsappJid, alternateJid, isGroup: false };
}
