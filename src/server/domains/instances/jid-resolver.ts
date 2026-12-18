import {
  areJidsSameUser,
  isLidUser,
  isPnUser,
  jidDecode,
  jidEncode,
  jidNormalizedUser,
} from '@whiskeysockets/baileys';

export interface ResolvedRecipient {
  canonicalJid: string;
  sendJid: string;
  pnJid: string | null;
  lidJid: string | null;
  phoneNumber: string | null;
}

/**
 * Formats a user-entered phone number or JID into a normalized WhatsApp JID.
 */
export function normalizeTargetInput(rawTarget: string): {
  normalizedJid: string;
  isLid: boolean;
  isPn: boolean;
  isGroup: boolean;
  phoneDigits: string | null;
} {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    throw new Error('Destinatário não pode ser vazio.');
  }

  if (trimmed.includes('@')) {
    const normalized = jidNormalizedUser(trimmed);
    const decoded = jidDecode(normalized);
    if (!decoded) {
      throw new Error(`JID inválido: ${trimmed}`);
    }
    const isLid = Boolean(isLidUser(normalized) || decoded.server === 'lid');
    const isGroup = decoded.server === 'g.us';
    const isPn = Boolean(isPnUser(normalized) || decoded.server === 's.whatsapp.net');
    return {
      normalizedJid: normalized,
      isLid,
      isPn,
      isGroup,
      phoneDigits: isPn ? decoded.user : null,
    };
  }

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 16) {
    throw new Error(`Número de telefone inválido: ${trimmed}`);
  }
  const jid = jidEncode(digits, 's.whatsapp.net');
  return {
    normalizedJid: jid,
    isLid: false,
    isPn: true,
    isGroup: false,
    phoneDigits: digits,
  };
}

export function extractPhoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const decoded = jidDecode(jidNormalizedUser(jid));
  if (!decoded) return null;
  if (decoded.server === 's.whatsapp.net' || decoded.server === 'c.us') {
    return decoded.user;
  }
  return null;
}

export function areSameRemoteEntity(jidA: string | null | undefined, jidB: string | null | undefined): boolean {
  if (!jidA || !jidB) return false;
  return areJidsSameUser(jidNormalizedUser(jidA), jidNormalizedUser(jidB));
}

export function mergeContactJids(input: {
  primaryJid: string;
  altJid?: string | null;
  knownPn?: string | null;
  knownLid?: string | null;
}): ResolvedRecipient {
  const primary = jidNormalizedUser(input.primaryJid);
  const alt = input.altJid ? jidNormalizedUser(input.altJid) : null;
  const candidates = [primary, alt, input.knownPn, input.knownLid]
    .filter((v): v is string => Boolean(v))
    .map((v) => jidNormalizedUser(v));

  let pnJid: string | null = null;
  let lidJid: string | null = null;

  for (const jid of candidates) {
    if (isPnUser(jid)) {
      pnJid = pnJid ?? jid;
    } else if (isLidUser(jid)) {
      lidJid = lidJid ?? jid;
    }
  }

  const canonicalJid = pnJid ?? lidJid ?? primary;
  const sendJid = pnJid ?? lidJid ?? primary;
  const phoneNumber = extractPhoneFromJid(pnJid);

  return {
    canonicalJid,
    sendJid,
    pnJid,
    lidJid,
    phoneNumber,
  };
}
