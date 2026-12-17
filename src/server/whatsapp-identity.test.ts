import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeContactAddress, resolveIncomingIdentity } from './whatsapp-identity';

test('normalizes a phone number to a PN JID', () => {
  assert.deepEqual(normalizeContactAddress('+55 (51) 99999-0000'), {
    phone: '5551999990000',
    jid: '5551999990000@s.whatsapp.net'
  });
});

test('preserves an explicit PN JID', () => {
  assert.deepEqual(normalizeContactAddress('5551999990000@s.whatsapp.net'), {
    phone: '5551999990000',
    jid: '5551999990000@s.whatsapp.net'
  });
});

test('preserves an explicit LID instead of fabricating a PN', () => {
  assert.deepEqual(normalizeContactAddress('123456789@lid'), {
    phone: 'LID:123456789',
    jid: '123456789@lid'
  });
  assert.deepEqual(normalizeContactAddress('LID:123456789'), {
    phone: 'LID:123456789',
    jid: '123456789@lid'
  });
});

test('keeps inbound LID as reply JID while using alternate PN for display', () => {
  assert.deepEqual(
    resolveIncomingIdentity('123456789@lid', '5551999990000@s.whatsapp.net'),
    {
      phone: '5551999990000',
      jid: '123456789@lid',
      whatsappJid: '123456789@lid',
      alternateJid: '5551999990000@s.whatsapp.net',
      isGroup: false
    }
  );
});

test('does not invent a phone number when inbound LID has no alternate PN', () => {
  const identity = resolveIncomingIdentity('123456789@lid');
  assert.equal(identity.phone, 'LID:123456789');
  assert.equal(identity.whatsappJid, '123456789@lid');
  assert.equal(identity.isGroup, false);
});

test('identifies group JIDs rather than treating them as phone numbers', () => {
  assert.equal(resolveIncomingIdentity('123-456@g.us').isGroup, true);
});
