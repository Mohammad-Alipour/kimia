import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeTrayPopoverBounds } from '../../apps/desktop/src/main/tray-popover.js';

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
      // PNG magic bytes
      expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      // Must be real detailed Kimia helmet silhouette (> 300 bytes, not the old 89-byte solid square)
      expect(buf.byteLength).toBeGreaterThan(300);
      // Verify exact dimensions (22x22 standard, 44x44 @2x)
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      const expectedSize = file.includes('@2x') ? 44 : 22;
      expect(w).toBe(expectedSize);
      expect(h).toBe(expectedSize);
    }
  });
});

describe('computeTrayPopoverBounds', () => {
  it('centers beneath the tray icon on a standard display', () => {
    const r = computeTrayPopoverBounds(
      { x: 1100, y: 0, width: 28, height: 24 },
      { x: 0, y: 24, width: 1440, height: 876 },
      388,
      560,
    );
    expect(r.width).toBe(388);
    expect(r.height).toBe(560);
    expect(r.x).toBe(920);
    expect(r.y).toBe(30);
  });

  it('clamps to right edge on narrow/edge tray position', () => {
    const r = computeTrayPopoverBounds(
      { x: 1410, y: 0, width: 28, height: 24 },
      { x: 0, y: 24, width: 1440, height: 876 },
      388,
      560,
    );
    expect(r.x).toBe(1440 - 388 - 8);
  });

  it('supports negative multi-monitor coordinates and clamps height on short screens', () => {
    const r = computeTrayPopoverBounds(
      { x: -300, y: 0, width: 28, height: 24 },
      { x: -1440, y: 24, width: 1440, height: 480 },
      388,
      560,
    );
    expect(r.x).toBe(-480);
    expect(r.height).toBe(464);
    expect(r.y).toBe(30);
  });
});
