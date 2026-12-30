import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KimiPluginManager, sanitizePluginSvg } from '../../apps/desktop/src/main/kimi-plugins.js';
import { shouldHideWindowOnClose, shouldKeepRunningOnWindowAllClosed } from '../../apps/desktop/src/main/lifecycle-policy.js';
import { quitDialogContent, systemNotificationTitle, trayMenuLabels } from '../../apps/desktop/src/main/native-i18n.js';
import { friendlyUpdateError, friendlyUpdateError as mapErr } from '../../packages/protocol/src/index.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

describe('Plugin icon pipeline: official icons, safe SVG, installed iconUrl and update flow', () => {
  it('sanitizes malicious SVG content and rejects non-SVG or malformed payloads', () => {
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><foreignObject><body>bad</body></foreignObject><style>@import url(https://evil.example/x.css);</style><a href="javascript:alert(3)"><rect width="10" height="10" fill="#fff"/></a><use href="https://evil.example/icon.svg#x"/><image href="data:image/png;base64,AAAA"/></svg>`;
    const clean = sanitizePluginSvg(evil);
    expect(clean).toBeTruthy();
    expect(clean).not.toMatch(/<script/i);
    expect(clean).not.toMatch(/onload\s*=/i);
    expect(clean).not.toMatch(/foreignObject/i);
    expect(clean).not.toMatch(/javascript:/i);
    expect(clean).not.toMatch(/evil\.example/i);
    expect(clean).toContain('data:image/png;base64,AAAA');
    expect(sanitizePluginSvg('<html><body>not svg</body></html>')).toBeNull();
    expect(sanitizePluginSvg('<svg><rect/></g>')).toBeNull();
  });

  it('proxies SVG icon over https via mock fetch and emits sanitized data URL', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" onclick="alert(1)"><script>alert(2)</script><circle cx="8" cy="8" r="6" fill="#6366f1"/></svg>';
    const mgr = new KimiPluginManager({
      fetchImpl: (async () => new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml' } })) as typeof fetch,
    });
    cleanups.push(() => mgr.dispose());
    const r = await mgr.getIcon({ iconUrl: 'https://kimi-img.moonshot.cn/catalog/icon.svg' });
    expect(r.dataUrl?.startsWith('data:image/svg+xml;base64,')).toBe(true);
    const decoded = Buffer.from(r.dataUrl!.split(',')[1]!, 'base64').toString('utf8');
    expect(decoded).not.toMatch(/<script|onclick=/i);
    expect(decoded).toContain('<circle');
    const nonHttps = await mgr.getIcon({ iconUrl: 'http://kimi-img.moonshot.cn/icon.png' });
    expect(nonHttps.dataUrl).toBeNull();
  });

  it('maps real marketplace iconUrl to installed plugins and surfaces update flow end-to-end against local plugin server', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-icon-map-test-'));
    const storePath = path.join(dir, 'store.json');
    fs.writeFileSync(storePath, JSON.stringify({
      market: [{
        id: 'supabase', display_name: 'Supabase', short_description: 'Backend tools', description: 'Backend tools',
        version: '0.2.0', icon_url: 'https://cdn.kimi.com/supabase-icon.png', tier: 'curated', classification: 'third_party',
        sha256sum: 'b'.repeat(64), distribution: { category: 'third_party' }, details: { skills: [], mcp_servers: [] },
      }],
      installed: [{
        id: 'supabase', display_name: 'Supabase', short_description: 'Backend tools', description: 'Backend tools',
        version: '0.1.0', enabled: true, state: 'ok', skill_count: 0, mcp_server_count: 1, enabled_mcp_server_count: 1,
        hook_count: 0, command_count: 0, has_errors: false, catalog_id: 'supabase', root: null, skills: [], mcp_servers: [],
      }],
    }, null, 2));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));

    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const baseFetch = globalThis.fetch.bind(globalThis);
    const prevStore = process.env.KIMI_BOT_PLUGIN_TEST_STORE;
    process.env.KIMI_BOT_PLUGIN_TEST_STORE = storePath;
    cleanups.push(() => {
      if (prevStore === undefined) delete process.env.KIMI_BOT_PLUGIN_TEST_STORE;
      else process.env.KIMI_BOT_PLUGIN_TEST_STORE = prevStore;
    });

    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://cdn.kimi.com/')) return new Response(png, { status: 200 });
      return baseFetch(input as Parameters<typeof fetch>[0], init);
    }) as typeof fetch;

    const serverScript = path.resolve('test/helpers/fake-plugin-kimi-server.mjs');
    const mgr = new KimiPluginManager({ binaryPath: serverScript, idleTimeoutMs: 20_000, fetchImpl });
    cleanups.push(() => mgr.dispose());

    await mgr.listMarketplace(true);
    const list = await mgr.listInstalled();
    expect(list[0]?.iconUrl).toBe('https://cdn.kimi.com/supabase-icon.png');

    const ic = await mgr.getIcon({ pluginId: 'supabase' });
    expect(ic.dataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    const updated = await mgr.install({ marketplaceId: 'supabase' });
    expect(updated.version).toBe('0.2.0');
  }, 45_000);
});

describe('macOS window, background and Tray lifecycle policy and English-only native labels', () => {
  it('hides window on close while Tray or background mode is active and keeps process alive', () => {
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: true, hasActiveWork: false })).toBe(true);
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: true, trayEnabled: false, hasActiveWork: true })).toBe(true);
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: true, keepAliveInBackground: true, backgroundModeEnabled: true, trayEnabled: true, hasActiveWork: false })).toBe(false);
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: false, hasActiveWork: false })).toBe(false);

    expect(shouldKeepRunningOnWindowAllClosed({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: true })).toBe(true);
    expect(shouldKeepRunningOnWindowAllClosed({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: false })).toBe(false);
    expect(shouldKeepRunningOnWindowAllClosed({ isQuittingExplicitly: true, keepAliveInBackground: true, backgroundModeEnabled: true, trayEnabled: true })).toBe(false);
  });

  it('keeps Tray, quit dialog and system notifications strictly in English', () => {
    const enTray = trayMenuLabels({ active: 0, running: 0, pending: 0 });
    expect(enTray.open).toBe('Open Kimia');
    expect(enTray.newAgent).toBe('New Agent');
    expect(enTray.settings).toBe('Settings');
    expect(enTray.checkUpdates).toBe('Check for updates');
    expect(enTray.quit).toBe('Quit Kimia');

    const q = quitDialogContent({ hasActive: true, backgroundModeEnabled: true, forceQuit: false });
    expect(q.buttons[q.quitIndex]).toBe('Quit and Stop Tasks');
    expect(q.buttons[q.cancelId]).toBe('Cancel');
    expect(q.buttons[q.keepRunningIndex!]).toBe('Keep Running in Background');
    expect(systemNotificationTitle('Approval needed', 'approval')).toBe('Approval needed');
  });
});

describe('Sidebar Compact Rail toggle policy and geometry CSS contract', () => {
  const css = fs.readFileSync(path.resolve('apps/desktop/src/renderer/styles.css'), 'utf8');
  const storeSrc = fs.readFileSync(path.resolve('apps/desktop/src/renderer/store.tsx'), 'utf8');

  it('Toggle Sidebar collapses to the 88px Compact Icon Rail (never 0px), persists width and clears legacy hidden state', () => {
    expect(css).not.toContain('.kb-app.sidebar-hidden');
    expect(css).toMatch(/\.kb-app\.sidebar-collapsed\s*\{\s*grid-template-columns:\s*88px minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.kb-app\s*\{[^}]*transition:\s*grid-template-columns/);
    expect(css).toContain('.reduced-motion .kb-app');
    expect(css).toContain('.kb-side-toggle-in-head { color: var(--muted); -webkit-app-region: no-drag; }');
    expect(storeSrc).toContain("localStorage.getItem('kb.sidebarCollapsed.v1')");
    expect(storeSrc).toContain("localStorage.removeItem('kb.sidebarHidden.v2')");
    expect(storeSrc).not.toContain("useState<boolean>(() => {\n    try { return localStorage.getItem('kb.sidebarHidden.v2')");
    expect(storeSrc).toContain('setSidebarCollapsed(!sidebarCollapsed)');
    const mainSrc = fs.readFileSync(path.resolve('apps/desktop/src/main/index.ts'), 'utf8');
    expect(mainSrc).toContain("accelerator: 'CmdOrCtrl+B', click: sendMenu('toggle-sidebar')");
    expect(storeSrc).toContain("e.key.toLowerCase() === 'b'");
  });

  it('renders pinned bots as Grok-style avatar tiles (not duplicated rows) and unpinned agents in 54px rows without inline search bar', () => {
    const sidebarSrc = fs.readFileSync(path.resolve('apps/desktop/src/renderer/components/MessengerSidebar.tsx'), 'utf8');
    expect(sidebarSrc).toContain('kb-pinned-grid');
    expect(sidebarSrc).toContain('kb-pin-tile');
    expect(sidebarSrc).toContain('kb-pin-tile-caption');
    expect(sidebarSrc).toContain('kb-pinned-divider');
    expect(sidebarSrc).toContain('kb-roster-rows');
    expect(sidebarSrc).toContain('size={60}');
    expect(sidebarSrc).toContain('size={36}');
    expect(sidebarSrc).toContain('restList.map((it) => renderRosterItem(it))');
    expect(sidebarSrc).toContain('pinnedList.map(renderPinnedTile)');
    expect(sidebarSrc).not.toContain('data-testid="sidebar-search"');
    expect(css).toContain('grid-template-columns'); // CSS loaded
    expect(css).toContain('.kb-pin-tile-caption');
    expect(css).toMatch(/\.kb-chat-entry\s*\{[^}]*height:\s*54px/);
    expect(css).toMatch(/\.kb-window-head \.kb-window-circle-btn\s*\{[^}]*width:\s*32px/);
  });
});

function srgb(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function lum(rgb: [number, number, number]): number {
  return 0.2126 * srgb(rgb[0]) + 0.7152 * srgb(rgb[1]) + 0.0722 * srgb(rgb[2]);
}
function blend(fg: [number, number, number], a: number, bg: [number, number, number]): [number, number, number] {
  return [0, 1, 2].map((i) => fg[i]! * a + bg[i]! * (1 - a)) as [number, number, number];
}
function ratio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = lum(fg);
  const l2 = lum(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function hex(h: string): [number, number, number] {
  const v = h.replace('#', '');
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
function parseHexOrRgba(token: string, surface: [number, number, number]): [number, number, number] {
  if (token.trim().startsWith('#')) return hex(token.trim());
  const m = token.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
  if (!m) throw new Error('Unknown color: ' + token);
  return blend([Number(m[1]), Number(m[2]), Number(m[3])], Number(m[4]), surface);
}

describe('Design tokens: pure-black #000000 dark base, WCAG AA text contrast and bubble border-box sizing', () => {
  const css = fs.readFileSync(path.resolve('apps/desktop/src/renderer/styles.css'), 'utf8');
  function tokensFor(theme: 'dark' | 'light'): Record<string, string> {
    const block = theme === 'dark'
      ? css.match(/:root,\s*\[data-theme='dark'\]\s*\{([^}]*)\}/)![1]
      : css.match(/\[data-theme='light'\]\s*\{([^}]*)\}/)![1]!;
    const out: Record<string, string> = {};
    for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
    return out;
  }

  it('keeps main dark background exactly #000000 and Light #ffffff and bubble border-box containment', () => {
    expect(tokensFor('dark')['--base']).toBe('#000000');
    expect(tokensFor('light')['--base']).toBe('#ffffff');
    expect(css).toMatch(/\.kb-transcript, \.kb-msg, \.kb-message-body, \.kb-bubble[^{]*\{[^}]*box-sizing:\s*border-box/);
  });

  it('scopes border-box sizing to Plugins layout boxes and has zero undefined CSS variables', () => {
    expect(css).toContain('.kb-overlay-body { overflow-x: clip; }');
    const defs = new Set(Array.from(css.matchAll(/(--[\w-]+)\s*:/g)).map((m) => m[1]!));
    const uses = Array.from(css.matchAll(/var\((--[\w-]+)/g)).map((m) => m[1]!);
    const missing = uses.filter((u) => !defs.has(u) && u !== '--face-color' && u !== '--sidebar-w');
    expect(missing).toEqual([]);
  });

  it('meets WCAG AA 4.5:1 for primary, muted, dim and accent status text on surfaces', () => {
    for (const theme of ['dark', 'light'] as const) {
      const t = tokensFor(theme);
      const bases = ['--base', '--side', '--surface', '--surface2'].map((k) => hex(t[k]!));
      for (const fk of ['--text', '--muted', '--dim']) {
        for (const bg of bases) {
          const fg = parseHexOrRgba(t[fk]!, bg);
          expect(ratio(fg, bg), `${theme} ${fk} on ${bg.join(',')}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      const surf = bases[2]!;
      for (const ak of ['--blue', '--ok', '--red', '--warn']) {
        expect(ratio(hex(t[ak]!), surf), `${theme} ${ak} on --surface`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hex(t[ak]!), bases[3]!), `${theme} ${ak} on --surface2`).toBeGreaterThanOrEqual(4.5);
      }
      if (theme === 'light') {
        const okSoftL = blend([19, 193, 115], 0.10, surf);
        expect(ratio(hex(t['--ok']!), okSoftL)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hex('#666670'), hex('#ffffff'))).toBeGreaterThanOrEqual(4.5);
      } else {
        expect(ratio(hex('#a3a3ad'), hex('#1d1d21'))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('Updater user-facing strings remain English and actionable', () => {
  it('friendlyUpdateError returns clean English messages and updater.ts status messages are all English', () => {
    expect(friendlyUpdateError(new Error('ETIMEDOUT'))).not.toMatch(/[\u0600-\u06FF]/);
    expect(mapErr(new Error('checksum mismatch'))).toMatch(/checksum|SHA-256/i);
    const updaterSrc = fs.readFileSync(path.resolve('apps/desktop/src/main/updater.ts'), 'utf8');
    expect(updaterSrc).not.toContain('setStatusMessage');
    expect(updaterSrc).not.toMatch(/[\u0600-\u06FF]/);
    expect(updaterSrc).toContain('canGuidedInstall');
  });
});
