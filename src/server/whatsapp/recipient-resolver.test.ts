import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractOwnPhoneFromJid,
  InvalidRecipientError,
  isIgnoredWhatsAppJid,
  normalizePhoneInputToPnJid,
  parseWhatsAppJid,
  RecipientResolver
} from './recipient-resolver';

describe('RecipientResolver (PN, LID, grupos e JIDs alternativos)', () => {
  it('normaliza telefones e @c.us para @s.whatsapp.net e rejeita rótulo visual LID:', () => {
    assert.equal(normalizePhoneInputToPnJid('+55 (11) 98765-4321'), '5511987654321@s.whatsapp.net');
    assert.equal(normalizePhoneInputToPnJid('5511987654321@c.us'), '5511987654321@s.whatsapp.net');
    assert.equal(normalizePhoneInputToPnJid('12036301928374@g.us'), '12036301928374@g.us');
    assert.equal(normalizePhoneInputToPnJid('104958382910@lid'), '104958382910@lid');

    assert.throws(() => normalizePhoneInputToPnJid('LID:104958382910'), InvalidRecipientError);
    assert.throws(() => normalizePhoneInputToPnJid('12345'), InvalidRecipientError);
  });

  it('extrai número próprio apenas de PN e filtra broadcast/newsletter', () => {
    assert.equal(extractOwnPhoneFromJid('5511999990000:12@s.whatsapp.net'), '5511999990000');
    assert.equal(extractOwnPhoneFromJid('889911223344@lid'), undefined);

    assert.equal(isIgnoredWhatsAppJid('status@broadcast'), true);
    assert.equal(isIgnoredWhatsAppJid('120363123456@newsletter'), true);
    assert.equal(isIgnoredWhatsAppJid('5511999990000@s.whatsapp.net'), false);
    assert.equal(parseWhatsAppJid('5511999990000:4@s.whatsapp.net').normalized, '5511999990000@s.whatsapp.net');
  });

  it('aprende mapeamento LID<->PN sem sintetizar número fictício a partir de LID', () => {
    const resolver = new RecipientResolver();

    // Sem mapeamento prévio, LID inbound mantém senderPhone indefinido
    const unmapped = resolver.resolveInboundIdentity('inst-1', {
      remoteJid: '998877665544@lid',
      id: 'm1',
      fromMe: false
    });
    assert.ok(unmapped);
    assert.equal(unmapped.chatJid, '998877665544@lid');
    assert.equal(unmapped.senderPhone, undefined);
    assert.equal(unmapped.displayPhone, '998877665544');

    // Aprende via remoteJidAlt e resolve outbound @lid -> @s.whatsapp.net
    const mappedInbound = resolver.resolveInboundIdentity('inst-1', {
      remoteJid: '998877665544@lid',
      remoteJidAlt: '5511988887777@s.whatsapp.net',
      id: 'm2',
      fromMe: false
    });
    assert.ok(mappedInbound);
    assert.equal(mappedInbound.chatJid, '5511988887777@s.whatsapp.net');
    assert.equal(mappedInbound.senderPhone, '5511988887777');

    const outbound = resolver.resolveOutboundTarget('inst-1', '998877665544@lid');
    assert.equal(outbound.targetJid, '5511988887777@s.whatsapp.net');
    assert.equal(
      resolver.areEquivalentForInstance('inst-1', '998877665544@lid', '5511988887777@s.whatsapp.net'),
      true
    );
  });
});
