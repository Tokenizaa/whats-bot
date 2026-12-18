import {
  areJidsSameUser,
  isHostedLidUser,
  isHostedPnUser,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isJidStatusBroadcast,
  isLidUser,
  isPnUser,
  jidDecode,
  jidEncode,
  jidNormalizedUser,
  type WAMessageKey
} from '@whiskeysockets/baileys';

export type ParsedJidKind = 'pn' | 'lid' | 'group' | 'broadcast' | 'newsletter' | 'unknown';

export interface ParsedWhatsAppJid {
  raw: string;
  normalized: string;
  user: string;
  server: string;
  kind: ParsedJidKind;
}

export class InvalidRecipientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRecipientError';
  }
}

export function normalizeLegacyWhatsAppJid(jid: string): string {
  const trimmed = jid.trim();
  if (trimmed.endsWith('@c.us')) {
    return `${trimmed.slice(0, -'@c.us'.length)}@s.whatsapp.net`;
  }
  return trimmed;
}

export function parseWhatsAppJid(rawJid: string): ParsedWhatsAppJid {
  const normalizedInput = normalizeLegacyWhatsAppJid(rawJid);
  const decoded = jidDecode(normalizedInput);
  const normalized = decoded ? jidNormalizedUser(normalizedInput) : normalizedInput;

  if (!decoded || !normalized) {
    return {
      raw: rawJid,
      normalized: normalizedInput,
      user: normalizedInput.split('@')[0] || normalizedInput,
      server: normalizedInput.split('@')[1] || '',
      kind: 'unknown'
    };
  }

  let kind: ParsedJidKind = 'unknown';
  if (isPnUser(normalized) || isHostedPnUser(normalized)) {
    kind = 'pn';
  } else if (isLidUser(normalized) || isHostedLidUser(normalized)) {
    kind = 'lid';
  } else if (isJidGroup(normalized)) {
    kind = 'group';
  } else if (isJidBroadcast(normalized) || isJidStatusBroadcast(normalized)) {
    kind = 'broadcast';
  } else if (isJidNewsletter(normalized)) {
    kind = 'newsletter';
  }

  return {
    raw: rawJid,
    normalized,
    user: decoded.user,
    server: decoded.server,
    kind
  };
}

export function isIgnoredWhatsAppJid(jid: string | null | undefined): boolean {
  if (!jid) return true;
  const parsed = parseWhatsAppJid(jid);
  return parsed.kind === 'broadcast' || parsed.kind === 'newsletter';
}

export function extractOwnPhoneFromJid(jid: string | undefined): string | undefined {
  if (!jid) return undefined;
  const parsed = parseWhatsAppJid(jid);
  if (parsed.kind !== 'pn') return undefined;
  const digits = parsed.user.replace(/\D/g, '');
  return digits.length >= 6 ? digits : undefined;
}

export function normalizePhoneInputToPnJid(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new InvalidRecipientError('Destinatário vazio.');
  }

  if (trimmed.toUpperCase().startsWith('LID:')) {
    throw new InvalidRecipientError(
      'Identificador visual "LID:..." não é roteável. Informe o JID @lid completo ou número PN com DDI.'
    );
  }

  if (trimmed.includes('@')) {
    const parsed = parseWhatsAppJid(trimmed);
    if (parsed.kind === 'pn' || parsed.kind === 'lid' || parsed.kind === 'group') {
      return parsed.normalized;
    }
    throw new InvalidRecipientError(`JID não suportado para envio: "${trimmed}".`);
  }

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    throw new InvalidRecipientError(
      `Número de telefone inválido ("${trimmed}"). Informe entre 8 e 15 dígitos com DDI.`
    );
  }

  return jidEncode(digits, 's.whatsapp.net');
}

export class RecipientResolver {
  private readonly lidToPn = new Map<string, Map<string, string>>();
  private readonly pnToLid = new Map<string, Map<string, string>>();

  private getOrCreate(store: Map<string, Map<string, string>>, instanceId: string): Map<string, string> {
    let map = store.get(instanceId);
    if (!map) {
      map = new Map();
      store.set(instanceId, map);
    }
    return map;
  }

  registerMapping(instanceId: string, lidRaw: string, pnRaw: string): { lid: string; pn: string } | null {
    const lidParsed = parseWhatsAppJid(lidRaw);
    const pnParsed = parseWhatsAppJid(pnRaw);

    if (lidParsed.kind !== 'lid' || pnParsed.kind !== 'pn') {
      return null;
    }

    this.getOrCreate(this.lidToPn, instanceId).set(lidParsed.normalized, pnParsed.normalized);
    this.getOrCreate(this.pnToLid, instanceId).set(pnParsed.normalized, lidParsed.normalized);

    return {
      lid: lidParsed.normalized,
      pn: pnParsed.normalized
    };
  }

  learnFromMessageKey(instanceId: string, key: WAMessageKey): Array<{ lid: string; pn: string }> {
    const learned: Array<{ lid: string; pn: string }> = [];

    const pairCandidates: Array<[string | null | undefined, string | null | undefined]> = [
      [key.remoteJid, key.remoteJidAlt],
      [key.remoteJidAlt, key.remoteJid],
      [key.participant, key.participantAlt],
      [key.participantAlt, key.participant]
    ];

    for (const [a, b] of pairCandidates) {
      if (!a || !b) continue;
      const mapped = this.registerMapping(instanceId, a, b);
      if (mapped) {
        learned.push(mapped);
      }
    }

    return learned;
  }

  getMappedPnForLid(instanceId: string, lidJid: string): string | undefined {
    const parsed = parseWhatsAppJid(lidJid);
    return this.lidToPn.get(instanceId)?.get(parsed.normalized);
  }

  getMappedLidForPn(instanceId: string, pnJid: string): string | undefined {
    const parsed = parseWhatsAppJid(pnJid);
    return this.pnToLid.get(instanceId)?.get(parsed.normalized);
  }

  getEquivalentJids(instanceId: string, jid: string): string[] {
    const parsed = parseWhatsAppJid(jid);
    const set = new Set<string>([parsed.normalized]);

    if (parsed.kind === 'lid') {
      const pn = this.getMappedPnForLid(instanceId, parsed.normalized);
      if (pn) set.add(pn);
    } else if (parsed.kind === 'pn') {
      const lid = this.getMappedLidForPn(instanceId, parsed.normalized);
      if (lid) set.add(lid);
    }

    return Array.from(set);
  }

  areEquivalentForInstance(instanceId: string, jidA: string, jidB: string): boolean {
    if (areJidsSameUser(normalizeLegacyWhatsAppJid(jidA), normalizeLegacyWhatsAppJid(jidB))) {
      return true;
    }
    const equivA = this.getEquivalentJids(instanceId, jidA);
    const parsedB = parseWhatsAppJid(jidB).normalized;
    return equivA.some((candidate) => areJidsSameUser(candidate, parsedB));
  }

  resolveOutboundTarget(instanceId: string, to: string): {
    targetJid: string;
    kind: ParsedJidKind;
    alternativeJids: string[];
  } {
    const initialJid = normalizePhoneInputToPnJid(to);
    const parsed = parseWhatsAppJid(initialJid);

    if (parsed.kind === 'lid') {
      const mappedPn = this.getMappedPnForLid(instanceId, parsed.normalized);
      const targetJid = mappedPn || parsed.normalized;
      return {
        targetJid,
        kind: mappedPn ? 'pn' : 'lid',
        alternativeJids: this.getEquivalentJids(instanceId, targetJid)
      };
    }

    return {
      targetJid: parsed.normalized,
      kind: parsed.kind,
      alternativeJids: this.getEquivalentJids(instanceId, parsed.normalized)
    };
  }

  resolveInboundIdentity(
    instanceId: string,
    key: WAMessageKey
  ): {
    chatJid: string;
    senderPhone?: string;
    displayPhone: string;
    alternativeJids: string[];
  } | null {
    const remoteJid = key.remoteJid ? parseWhatsAppJid(key.remoteJid).normalized : undefined;
    if (!remoteJid || isIgnoredWhatsAppJid(remoteJid)) {
      return null;
    }

    this.learnFromMessageKey(instanceId, key);

    const parsedRemote = parseWhatsAppJid(remoteJid);
    if (parsedRemote.kind === 'group') {
      const participantSource = key.participantAlt || key.participant || '';
      const parsedParticipant = participantSource ? parseWhatsAppJid(participantSource) : undefined;
      let senderPhone: string | undefined;

      if (parsedParticipant?.kind === 'pn') {
        senderPhone = parsedParticipant.user;
      } else if (parsedParticipant?.kind === 'lid') {
        const mappedPn = this.getMappedPnForLid(instanceId, parsedParticipant.normalized);
        if (mappedPn) {
          senderPhone = parseWhatsAppJid(mappedPn).user;
        }
      }

      return {
        chatJid: parsedRemote.normalized,
        senderPhone,
        displayPhone: senderPhone || parsedRemote.user,
        alternativeJids: [parsedRemote.normalized]
      };
    }

    if (parsedRemote.kind === 'pn') {
      return {
        chatJid: parsedRemote.normalized,
        senderPhone: parsedRemote.user,
        displayPhone: parsedRemote.user,
        alternativeJids: this.getEquivalentJids(instanceId, parsedRemote.normalized)
      };
    }

    if (parsedRemote.kind === 'lid') {
      const altPn =
        key.remoteJidAlt && parseWhatsAppJid(key.remoteJidAlt).kind === 'pn'
          ? parseWhatsAppJid(key.remoteJidAlt).normalized
          : this.getMappedPnForLid(instanceId, parsedRemote.normalized);

      if (altPn) {
        const pnParsed = parseWhatsAppJid(altPn);
        return {
          chatJid: pnParsed.normalized,
          senderPhone: pnParsed.user,
          displayPhone: pnParsed.user,
          alternativeJids: this.getEquivalentJids(instanceId, pnParsed.normalized)
        };
      }

      // Never synthesize a fake phone number from a LID!
      return {
        chatJid: parsedRemote.normalized,
        senderPhone: undefined,
        displayPhone: parsedRemote.user,
        alternativeJids: [parsedRemote.normalized]
      };
    }

    return {
      chatJid: parsedRemote.normalized,
      senderPhone: undefined,
      displayPhone: parsedRemote.user,
      alternativeJids: [parsedRemote.normalized]
    };
  }

  clearInstance(instanceId: string): void {
    this.lidToPn.delete(instanceId);
    this.pnToLid.delete(instanceId);
  }
}
