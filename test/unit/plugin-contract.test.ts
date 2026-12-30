import { describe, expect, it } from 'vitest';
import { IPC_CONTRACT, PluginIdSchema, comparePluginVersions } from '../../packages/protocol/src/index.js';

describe('Plugin IPC security contract and version helpers', () => {
  it('pluginInstall requires explicit confirmed:true and a source or marketplaceId', () => {
    const s = IPC_CONTRACT.pluginInstall.req;
    expect(s.safeParse({ marketplaceId: 'alpha-plugin' }).success).toBe(false);
    expect(s.safeParse({ marketplaceId: 'alpha-plugin', confirmed: false }).success).toBe(false);
    expect(s.safeParse({ confirmed: true }).success).toBe(false);
    expect(s.safeParse({ marketplaceId: 'alpha-plugin', confirmed: true }).success).toBe(true);
    expect(s.safeParse({ source: 'https://github.com/acme/plug', confirmed: true }).success).toBe(true);
  });

  it('pluginRemove requires explicit confirmed:true and strict plugin id characters', () => {
    const s = IPC_CONTRACT.pluginRemove.req;
    expect(s.safeParse({ id: 'alpha', confirmed: false }).success).toBe(false);
    expect(s.safeParse({ id: '../../etc/passwd', confirmed: true }).success).toBe(false);
    expect(s.safeParse({ id: 'scope.plugin@1_0', confirmed: true }).success).toBe(true);
    expect(PluginIdSchema.safeParse('bad id with spaces').success).toBe(false);
  });

  it('pluginIcon rejects non-https icon URLs and comparePluginVersions orders versions numerically', () => {
    const s = IPC_CONTRACT.pluginIcon.req;
    expect(s.safeParse({ iconUrl: 'http://insecure.example/icon.png' }).success).toBe(false);
    expect(s.safeParse({ iconUrl: 'file:///etc/passwd' }).success).toBe(false);
    expect(s.safeParse({ iconUrl: 'https://cdn.kimi.com/icon.png' }).success).toBe(true);
    expect(comparePluginVersions('1.10.5', '1.10.10')).toBe(-1);
    expect(comparePluginVersions('2.0.0', '1.9.9')).toBe(1);
    expect(comparePluginVersions('1.2.3', '1.2.3')).toBe(0);
    expect(comparePluginVersions(null, '1.0.0')).toBe(0);
  });
});
