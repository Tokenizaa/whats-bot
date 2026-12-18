import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { InstanceStatus, MessageStatus } from '../../types';
import {
  deriveInstanceModalView,
  getInstanceStatusMeta,
  getMessageStatusMeta,
  INSTANCE_STATUS_META,
  MESSAGE_STATUS_META
} from '../../utils/whatsappStatus';

describe('Frontend WhatsApp Status Helpers', () => {
  it('cobre todos os 11 estados de instância e 7 estados de mensagem', () => {
    const allInstanceStatuses: InstanceStatus[] = [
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
    for (const status of allInstanceStatuses) {
      assert.ok(INSTANCE_STATUS_META[status]);
      assert.equal(getInstanceStatusMeta(status).label, INSTANCE_STATUS_META[status].label);
    }

    const allMessageStatuses: MessageStatus[] = [
      'pending',
      'sending',
      'sent',
      'delivered',
      'read',
      'failed',
      'delivery_unknown'
    ];
    for (const status of allMessageStatuses) {
      assert.ok(MESSAGE_STATUS_META[status]);
      assert.equal(getMessageStatusMeta(status).label, MESSAGE_STATUS_META[status].label);
    }
  });

  it('deriva modos corretos do modal de pareamento sem auto-fechar antes de connected', () => {
    const qrView = deriveInstanceModalView(
      { status: 'qrcode', qrCode: 'data:image/png;base64,abc', qrExpiresAt: '2026-01-01T00:00:00Z' },
      'qr'
    );
    assert.equal(qrView.mode, 'qr');
    assert.equal(qrView.showQr, true);
    assert.equal(qrView.shouldAutoClose, false);

    const pairingView = deriveInstanceModalView(
      { status: 'pairing', pairingCode: 'ABCD-EFGH' },
      'pairing_code'
    );
    assert.equal(pairingView.mode, 'pairing_code');
    assert.equal(pairingView.showPairingCode, true);

    const authView = deriveInstanceModalView({ status: 'authenticating' }, 'qr');
    assert.equal(authView.mode, 'authenticating');
    assert.equal(authView.shouldAutoClose, false);

    const connectedView = deriveInstanceModalView({ status: 'connected' }, 'qr');
    assert.equal(connectedView.mode, 'connected');
    assert.equal(connectedView.shouldAutoClose, true);
  });
});
