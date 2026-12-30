import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KimiPluginManager, sanitizePluginSvg } from '../../apps/desktop/src/main/kimi-plugins.js';
import { shouldHideWindowOnClose, shouldKeepRunningOnWindowAllClosed } from '../../apps/desktop/src/main/lifecycle-policy.js';
import { quitDialogContent, systemNotificationTitle, trayMenuLabels } from '../../apps/desktop/src/main/native-i18n.js';
import {
  classifyUpdateErrorMessage,
  installFeedbackText,
  updateMessageText,
  updateNoticeText,
  type UpdateState,
} from '../../packages/protocol/src/index.js';
import { en, fa, localizeRole, localizeStatus, localizeSystemNotice } from '../../apps/desktop/src/renderer/i18n.js';
import { te } from '../../apps/desktop/src/renderer/locales-extra.js';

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

    // Installed package has no local icon file (root null) -> falls back to official catalog icon URL
    const ic = await mgr.getIcon({ pluginId: 'supabase' });
    expect(ic.dataUrl?.startsWith('data:image/png;base64,')).toBe(true);

    // Official icon with higher marketplace version triggers install/update via pinned marketplaceId
    const updated = await mgr.install({ marketplaceId: 'supabase' });
    expect(updated.version).toBe('0.2.0');
  }, 45_000);
});

describe('macOS window, background and Tray lifecycle policy and native localized labels', () => {
  it('hides window on close while Tray or background mode is active and keeps process alive', () => {
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: true, hasActiveWork: false })).toBe(true);
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: true, trayEnabled: false, hasActiveWork: true })).toBe(true);
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: true, keepAliveInBackground: true, backgroundModeEnabled: true, trayEnabled: true, hasActiveWork: false })).toBe(false);
    expect(shouldHideWindowOnClose({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: false, hasActiveWork: false })).toBe(false);

    expect(shouldKeepRunningOnWindowAllClosed({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: true })).toBe(true);
    expect(shouldKeepRunningOnWindowAllClosed({ isQuittingExplicitly: false, keepAliveInBackground: false, backgroundModeEnabled: false, trayEnabled: false })).toBe(false);
    expect(shouldKeepRunningOnWindowAllClosed({ isQuittingExplicitly: true, keepAliveInBackground: true, backgroundModeEnabled: true, trayEnabled: true })).toBe(false);
  });

  it('keeps English Tray/dialog/menu labels in English and localizes Persian labels and notification titles', () => {
    const enTray = trayMenuLabels('en', { active: 0, running: 0, pending: 0 });
    expect(enTray.open).toBe('Open Kimia');
    expect(enTray.newAgent).toBe('New Agent');
    expect(enTray.settings).toBe('Settings');
    expect(enTray.checkUpdates).toBe('Check for updates');
    expect(enTray.quit).toBe('Quit Kimia');
    expect(enTray.activeAgents).toBe('Active agents (0)');

    const faTray = trayMenuLabels('fa', { active: 2, running: 1, pending: 3 });
    expect(faTray.open).toContain('باز کردن');
    expect(faTray.quit).toContain('خروج');
    expect(faTray.pendingApprovals).toContain('3');

    const qEn = quitDialogContent('en', { hasActive: true, backgroundModeEnabled: true, forceQuit: false });
    expect(qEn.buttons[qEn.quitIndex]).toBe('Quit and Stop Tasks');
    expect(qEn.buttons[qEn.cancelId]).toBe('Cancel');
    expect(qEn.buttons[qEn.keepRunningIndex!]).toBe('Keep Running in Background');

    const qFa = quitDialogContent('fa', { hasActive: true, backgroundModeEnabled: false, forceQuit: true });
    expect(qFa.buttons.length).toBe(2);
    expect(qFa.buttons[qFa.quitIndex]).toContain('خروج');
    expect(qFa.buttons[qFa.cancelId]).toBe('لغو');
    expect(systemNotificationTitle('Approval needed', 'approval', 'fa')).toBe('نیاز به تأیید مجوز');
    expect(systemNotificationTitle('Approval needed', 'approval', 'en')).toBe('Approval needed');
  });
});

function baseUpdateState(): UpdateState {
  return {
    status: 'idle', currentVersion: '0.4.0', latestVersion: null, releaseDate: null, releaseNotes: '',
    releasePageUrl: 'https://github.com/Mohammad-Alipour/kimia/releases', assetFileName: null, downloadSizeBytes: null,
    percent: null, bytesPerSecond: null, transferredBytes: null, totalBytes: null, retryAttempt: 0, lastCheckedAt: null,
    lastError: null, statusMessage: 'English fallback message', autoCheck: true, autoDownload: false, channel: 'stable',
    platform: 'darwin', arch: 'arm64', installMode: 'guided-replace', canGuidedInstall: true, isHomebrewInstall: false,
    snoozedVersion: null, postInstallNotice: null,
  };
}

describe('Updater status/error localization and operational UI contract', () => {
  it('keeps English messages exact and localizes every statusMessageCode emitted by updater.ts into Persian', () => {
    const src = fs.readFileSync(path.resolve('apps/desktop/src/main/updater.ts'), 'utf8');
    const codes = new Set<string>([
      'idle',
      'err_signature', 'err_checksum', 'err_disk', 'err_arch', 'err_zip', 'err_offline', 'err_feed', 'err_manifest', 'err_upgradepath', 'err_generic',
    ]);
    for (const m of src.matchAll(/setStatusMessage\('([a-z_]+)'/g)) codes.add(m[1]!);
    expect(codes.size).toBeGreaterThan(28);

    for (const code of codes) {
      const st: UpdateState = {
        ...baseUpdateState(),
        statusMessageCode: code,
        statusMessageArgs: { version: '0.4.1', current: '0.4.0', latest: '0.4.1', mb: '135.5', percent: 42, attempt: 1, max: 2 },
      };
      expect(updateMessageText(st, 'en')).toBe('English fallback message');
      const faText = updateMessageText(st, 'fa');
      expect(faText, `Persian text for code ${code}`).toBeTruthy();
      expect(/[\u0600-\u06FF]/.test(faText), `code ${code} has Persian characters: ${faText}`).toBe(true);
      expect(faText).not.toBe(st.statusMessage);
    }
  });

  it('localizes error classes, post-install notices and install guard codes while leaving English untouched', () => {
    const st: UpdateState = { ...baseUpdateState(), statusMessageCode: 'ahead_of_latest', statusMessageArgs: { current: '0.4.0', latest: '0.3.1' } };
    expect(updateMessageText(st, 'fa')).not.toMatch(/Downgrade/);
    expect(updateMessageText(st, 'fa')).toContain('جدیدتر');

    expect(classifyUpdateErrorMessage('The release signature could not be verified')).toBe('err_signature');
    expect(classifyUpdateErrorMessage('Cannot reach the update server right now. Check your internet connection and press Retry.')).toBe('err_offline');

    const st2: UpdateState = { ...baseUpdateState(), postInstallNotice: 'Updated to Kimia 0.4.0 successfully.', postInstallNoticeCode: 'notice_success', postInstallNoticeArgs: { version: '0.4.0' } };
    expect(updateNoticeText(st2, 'en')).toBe('Updated to Kimia 0.4.0 successfully.');
    expect(updateNoticeText(st2, 'fa')).toContain('به‌روزرسانی شد');

    expect(installFeedbackText('UPDATE_WORK_ACTIVE', 'raw', 'fa')).not.toBe('raw');
    expect(installFeedbackText('UPDATE_WORK_ACTIVE', 'raw', 'en')).toBe('raw');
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

describe('Design tokens: pure-black #000000 dark base and WCAG AA text contrast in Dark & Light', () => {
  const css = fs.readFileSync(path.resolve('apps/desktop/src/renderer/styles.css'), 'utf8');
  function tokensFor(theme: 'dark' | 'light'): Record<string, string> {
    const block = theme === 'dark'
      ? css.match(/:root,\s*\[data-theme='dark'\]\s*\{([^}]*)\}/)![1]
      : css.match(/\[data-theme='light'\]\s*\{([^}]*)\}/)![1]!;
    const out: Record<string, string> = {};
    for (const m of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
    return out;
  }

  it('keeps main dark background exactly #000000 and Light #ffffff', () => {
    expect(tokensFor('dark')['--base']).toBe('#000000');
    expect(tokensFor('light')['--base']).toBe('#ffffff');
  });

  it('scopes border-box sizing to Plugins layout boxes and RTL bidi to Persian line-item small text', () => {
    expect(css).toContain('.plugins-filter-bar,\n.plugins-scroll-body,');
    const boxBlock = css.slice(css.indexOf('.plugins-page,\n.plugins-topbar,'), css.indexOf('.plugins-page {\n  width: 100%;'));
    expect(boxBlock).toContain('box-sizing: border-box');
    expect(css).toMatch(/\[lang='fa'\] \.kb-line-item small,[\s\S]*unicode-bidi: plaintext;/);
    expect(css).toContain('.kb-overlay-body { overflow-x: clip; }');
  });

  it('has zero undefined var(--...) references in styles.css (excluding runtime-set props)', () => {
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
      // Soft badge backgrounds
      const okSoft = blend([20, 193, 111], 0.14, surf);
      if (theme === 'dark') {
        expect(ratio(hex(t['--ok']!), okSoft)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hex('90909a'), hex('#101012'))).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hex('#a3a3ad'), hex('#1d1d21'))).toBeGreaterThanOrEqual(4.5);
      } else {
        const okSoftL = blend([19, 193, 115], 0.10, surf);
        expect(ratio(hex(t['--ok']!), okSoftL)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(hex('#666670'), hex('#ffffff'))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('Persian localization completeness: UI chrome, statuses, system notices and user/model content isolation', () => {
  it('has matching keys and no untranslated English strings left in Persian dictionaries', () => {
    expect(Object.keys(fa).sort()).toEqual(Object.keys(en).sort());
    const allowSame = new Set(['appName']);
    for (const k of Object.keys(en) as Array<keyof typeof en>) {
      if (allowSame.has(String(k))) continue;
      const fv = fa[k]!;
      if (/[A-Za-z]{4,}/.test(en[k]!) && !/^[\w\s{}./:#-]+$/.test(en[k]!) && !en[k]!.includes('{')) {
        expect(fv, `key ${String(k)} should be translated to Persian, got ${fv}`).not.toBe(en[k]);
      }
    }
    expect(te('plgSkillsCountFmt', 'fa', { count: 3 })).toContain('مهارت');
    expect(te('plgManageMcpNote', 'fa')).not.toMatch(/\bSkills\b/);
  });

  it('localizes statuses, roles and static system notices without touching user or model content', () => {
    expect(localizeStatus('agent control', 'fa', 'Agent Control')).toBe('کنترل ایجنت');
    expect(localizeStatus('disabled', 'fa', 'Disabled')).toBe('غیرفعال');
    expect(localizeStatus('NEEDS_REVIEW', 'fa', 'Needs Review')).toBe('نیازمند بازبینی');
    expect(localizeStatus('RUNNING', 'fa', 'Running')).toBe(localizeStatus('running', 'fa'));
    expect(localizeRole('tech-lead', 'fa')).toBe('مسئول فنی');
    expect(localizeRole('tech-lead', 'en')).toBe('tech-lead');

    expect(localizeSystemNotice('Run cancelled before engine execution started.', null, 'fa')).toContain('لغو شد');
    const userText = 'My secret refactor plan: keep مهم unchanged';
    expect(localizeSystemNotice(`Steering delivered: ${userText}`, null, 'fa')).toBe(`دستور هدایت تحویل شد: ${userText}`);
    expect(localizeSystemNotice('Model custom explanation in Persian یا انگلیسی', null, 'fa')).toBe('Model custom explanation in Persian یا انگلیسی');
    expect(localizeSystemNotice('Run cancelled before engine execution started.', null, 'en')).toBe('Run cancelled before engine execution started.');
  });

  it('has no bare English JSX sentences outside bi()/t() across renderer TSX files', () => {
    const root = path.resolve('apps/desktop/src/renderer');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.name.endsWith('.tsx')) files.push(p);
      }
    };
    walk(root);
    const offenders: string[] = [];
    const allowed = new Set(['Promise', 'PDF', 'MCP', 'API', 'English', 'Kimi Code CLI']);
    for (const f of files) {
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        const s = line.trim();
        if (s.startsWith('import ') || s.startsWith('//')) return;
        for (const m of line.matchAll(/>\s*([A-Z][A-Za-z]{2,}(?:\s+[A-Za-z]{2,})+)\s*</g)) {
          const txt = m[1]!;
          if (allowed.has(txt)) continue;
          if (line.includes('bi(') || line.includes('t(')) continue;
          offenders.push(`${path.basename(f)}:${idx + 1} -> ${txt}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
