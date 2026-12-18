import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  INSTANCE_STATUS_META,
  MESSAGE_STATUS_META,
  deriveInstanceModalView
} from '../../utils/whatsappStatus';
import type { InstanceStatus, MessageStatus } from '../../types';

const ALL_INSTANCE_STATUSES: InstanceStatus[] = [
  'disconnected',
  'initializing',
  'connecting',
  'qrcode',
  'pairing',
  'authenticating',
  'connected',
  'reconnecting',
  'disconnecting',
  'logged_out',
  'error'
];

const ALL_MESSAGE_STATUSES: MessageStatus[] = [
  'pending',
  'sending',
  'sent',
  'delivered',
  'read',
  'failed',
  'delivery_unknown'
];

test('whatsappStatus: defines metadata for all 11 instance states and all 7 message states', () => {
  for (const status of ALL_INSTANCE_STATUSES) {
    const meta = INSTANCE_STATUS_META[status];
    assert.ok(meta, `Missing UI metadata for InstanceStatus=${status}`);
    assert.ok(meta.label.length > 0);
  }

  for (const msgStatus of ALL_MESSAGE_STATUSES) {
    const meta = MESSAGE_STATUS_META[msgStatus];
    assert.ok(meta, `Missing UI metadata for MessageStatus=${msgStatus}`);
    assert.ok(meta.label.length > 0);
  }
});

test('deriveInstanceModalView: clears QR immediately on authenticating/connected/error and shows pairing code only in pairing state', () => {
  const qrView = deriveInstanceModalView(
    { status: 'qrcode', qrCode: 'data:image/png;base64,ABC', qrExpiresAt: '2030-01-01T00:00:00Z' },
    'qr'
  );
  assert.equal(qrView.mode, 'qr');
  assert.equal(qrView.showQr, true);
  assert.equal(qrView.shouldAutoClose, false);

  const authView = deriveInstanceModalView(
    { status: 'authenticating', qrCode: 'stale-ignored' },
    'qr'
  );
  assert.equal(authView.mode, 'authenticating');
  assert.equal(authView.showQr, false);
  assert.equal(authView.qrCode, undefined);

  const connectedView = deriveInstanceModalView(
    { status: 'connected', qrCode: 'stale-ignored' },
    'qr'
  );
  assert.equal(connectedView.mode, 'connected');
  assert.equal(connectedView.showQr, false);
  assert.equal(connectedView.shouldAutoClose, true);

  const pairingView = deriveInstanceModalView(
    { status: 'pairing', pairingCode: '1234-ABCD' },
    'pairing_code'
  );
  assert.equal(pairingView.mode, 'pairing_code');
  assert.equal(pairingView.showQr, false);
  assert.equal(pairingView.showPairingCode, true);
  assert.equal(pairingView.pairingCode, '1234-ABCD');

  const loggedOutView = deriveInstanceModalView(
    { status: 'logged_out', failureReason: 'Unlinked from phone' },
    'qr'
  );
  assert.equal(loggedOutView.mode, 'error');
  assert.equal(loggedOutView.showQr, false);
  assert.match(loggedOutView.message, /Unlinked/);
});
