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
  it('uses a random 0700 temp directory when runDir exceeds 100 bytes and cleans it up on close', async () => {
    const deep = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-deep-socket-'));
    const longDir = path.join(deep, 'a'.repeat(35), 'b'.repeat(35), 'c'.repeat(35));
    const gw1 = new GatewayBridgeServer(longDir);
    const gw2 = new GatewayBridgeServer(longDir);
    const sockDir1 = path.dirname(gw1.socketPath);
    const sockDir2 = path.dirname(gw2.socketPath);
    try {
      await gw1.start();
      await gw2.start();
      expect(Buffer.byteLength(gw1.socketPath, 'utf8')).toBeLessThanOrEqual(100);
      expect(Buffer.byteLength(gw2.socketPath, 'utf8')).toBeLessThanOrEqual(100);
      expect(fs.existsSync(gw1.socketPath)).toBe(true);
      expect(fs.existsSync(gw2.socketPath)).toBe(true);
      // Random per-instance temp directories (not deterministic hash paths)
      expect(sockDir1).not.toBe(sockDir2);
      expect(path.basename(sockDir1)).toMatch(/^kb-gw-/);
      expect(fs.statSync(sockDir1).mode & 0o777).toBe(0o700);
      expect(fs.statSync(sockDir2).mode & 0o777).toBe(0o700);
    } finally {
      await gw1.close();
      await gw2.close();
      expect(fs.existsSync(gw1.socketPath)).toBe(false);
      expect(fs.existsSync(gw2.socketPath)).toBe(false);
      expect(fs.existsSync(sockDir1)).toBe(false);
      expect(fs.existsSync(sockDir2)).toBe(false);
      try { fs.rmSync(deep, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
});
