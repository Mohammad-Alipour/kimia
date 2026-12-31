import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GatewayBridgeServer } from '../../packages/core/src/gateway.js';

describe('macOS Menu Bar Tray Template icons', () => {
  const resDir = path.resolve(process.cwd(), 'resources');
  const expectedFiles = [
    'trayTemplate.png',
    'trayTemplate@2x.png',
    'trayTemplate-running.png',
    'trayTemplate-running@2x.png',
    'trayTemplate-pending.png',
    'trayTemplate-pending@2x.png',
    'trayTemplate-error.png',
    'trayTemplate-error@2x.png',
  ];

  it('ships valid Retina PNG template icons for idle/running/pending/error (never tiny solid squares)', () => {
    for (const file of expectedFiles) {
      const full = path.join(resDir, file);
      expect(fs.existsSync(full), `Missing ${file}`).toBe(true);
      const buf = fs.readFileSync(full);
      expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(buf.byteLength).toBeGreaterThan(300);
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      const expectedSize = file.includes('@2x') ? 44 : 22;
      expect(w).toBe(expectedSize);
      expect(h).toBe(expectedSize);
    }
  });
});

describe('GatewayBridgeServer macOS Unix socket path limit', () => {
  it('starts cleanly without EINVAL even when runDir exceeds 100 bytes', async () => {
    const deep = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-deep-socket-'));
    const longDir = path.join(deep, 'a'.repeat(35), 'b'.repeat(35), 'c'.repeat(35));
    const gw = new GatewayBridgeServer(longDir);
    try {
      await gw.start();
      expect(Buffer.byteLength(gw.socketPath, 'utf8')).toBeLessThanOrEqual(100);
      expect(fs.existsSync(gw.socketPath)).toBe(true);
    } finally {
      await gw.close();
      try { fs.rmSync(deep, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
});
