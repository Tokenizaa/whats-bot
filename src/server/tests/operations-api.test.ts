import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { createExpressApp } from '../../../server.ts';
import { createAppContext } from '../app-context.ts';
import { redactSensitiveValue } from '../domains/operations/logger.ts';

const tempDirs: string[] = [];

function createTempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'waconnect-api-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('REST API, WebSocket Real-Time, Media, Backups & Secret Redaction', () => {
  it('supports end-to-end HTTP API, WebSocket auth, media upload/download, backup verification, and secret redaction', async () => {
    const ctx = createAppContext({ rootDir: createTempRoot() });
    const app = createExpressApp(ctx);
    const server = http.createServer(app);
    ctx.wsHub.attach(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const wsUrl = `ws://127.0.0.1:${address.port}/ws`;

    try {
      // 1. Public health check returns minimal safe payload
      const healthPublic = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
      assert.equal(healthPublic.status, 'healthy');
      assert.equal(healthPublic.databaseOk, true);

      // 2. Setup admin via HTTP
      const setupRes = await fetch(`${baseUrl}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Admin',
          email: 'admin@test.com',
          password: 'SecurePassword99',
        }),
      });
      assert.equal(setupRes.status, 201);
      const auth = (await setupRes.json()) as { token: string };

      // 3. Connect WebSocket & authenticate via initial frame
      const wsEvents: Array<{ type: string }> = [];
      const ws = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws.on('open', () => {
          ws.send(JSON.stringify({ type: 'auth', token: auth.token }));
        });
        ws.on('message', (data) => {
          const parsed = JSON.parse(data.toString()) as { type: string };
          wsEvents.push(parsed);
          if (parsed.type === 'auth.ok') resolve();
          if (parsed.type === 'auth.error') reject(new Error('WS auth failed'));
        });
        ws.on('error', reject);
      });

      // 4. Create instance & verify real-time WS broadcast
      const instRes = await fetch(`${baseUrl}/api/instances`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${auth.token}`,
        },
        body: JSON.stringify({ name: 'API Instance' }),
      });
      assert.equal(instRes.status, 201);
      const { instance } = (await instRes.json()) as { instance: { id: string } };

      await new Promise((r) => setTimeout(r, 50));
      assert.ok(wsEvents.some((e) => e.type === 'instance.updated'));

      // 5. Upload & download media with Authorization header
      const samplePng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const uploadRes = await fetch(`${baseUrl}/api/media/upload`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'X-Instance-Id': instance.id,
          'X-File-Name': encodeURIComponent('logo.png'),
          'Content-Type': 'image/png',
        },
        body: samplePng,
      });
      assert.equal(uploadRes.status, 201);
      const { media } = (await uploadRes.json()) as { media: { id: string } };

      const downloadRes = await fetch(`${baseUrl}/api/media/${media.id}`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      assert.equal(downloadRes.status, 200);
      const downloadedBuf = Buffer.from(await downloadRes.arrayBuffer());
      assert.deepEqual(downloadedBuf, samplePng);

      // 6. Create & verify SQLite backup
      const bkpRes = await fetch(`${baseUrl}/api/operations/backups`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
      });
      assert.equal(bkpRes.status, 201);
      const { backup } = (await bkpRes.json()) as { backup: { id: string } };

      const verifyRes = await fetch(`${baseUrl}/api/operations/backups/${backup.id}/verify`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
      }).then((r) => r.json());
      assert.equal(verifyRes.valid, true);
      assert.equal(verifyRes.sha256Match, true);

      // 7. Secret redaction check
      const redacted = redactSensitiveValue({
        token: 'secret-token-value',
        creds: { noiseKey: 'private' },
        qrCode: 'raw-qr',
        safeField: 'visible',
      }) as Record<string, unknown>;
      assert.equal(redacted.token, '[REDACTED]');
      assert.equal(redacted.creds, '[REDACTED]');
      assert.equal(redacted.qrCode, '[REDACTED]');
      assert.equal(redacted.safeField, 'visible');

      ws.close();
    } finally {
      await ctx.shutdown();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
