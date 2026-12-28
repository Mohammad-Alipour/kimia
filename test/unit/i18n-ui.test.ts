import { describe, expect, it } from 'vitest';
import { en, fa, translate, makeT, bi, localizeStatus, type StringKey } from '../../apps/desktop/src/renderer/i18n.js';
import { te } from '../../apps/desktop/src/renderer/locales-extra.js';
import { nativeMenuLabels } from '../../apps/desktop/src/main/menu-i18n.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

describe('UI i18n, RTL interpolation and native menu labels (v0.4)', () => {
  it('every English dictionary key has a non-empty Persian translation with no leftover template tokens', () => {
    const keys = Object.keys(en) as StringKey[];
    expect(keys.length).toBeGreaterThan(300);
    for (const k of keys) {
      expect(typeof fa[k]).toBe('string');
      expect(fa[k].trim().length).toBeGreaterThan(0);
      const rendered = translate('fa', k, { count: 3, done: 1, total: 2, n: 4, name: 'Atlas', version: '0.4.0', percent: 25, path: '/tmp/a', msg: 'err', m: 'x', ms: 10, error: 'e', title: 'T', file: 'f', host: 'example.com', log: 'ok', state: 'done', bots: 2, action: 'x' });
      expect(rendered).not.toMatch(/\{\w+\}/);
    }
  });

  it('English default strings match exact labels used by E2E and native menus', () => {
    expect(translate('en', 'cancelAction')).toBe('Cancel');
    expect(translate('en', 'pinAction')).toBe('Pin');
    expect(translate('en', 'renameAction')).toBe('Rename');
    expect(translate('en', 'authorSkillBtn')).toBe('Author skill');
    expect(translate('en', 'approveReviewBtn')).toBe('Approve review');
    expect(translate('en', 'mcpServersTabLabel')).toBe('MCP Servers');
    expect(translate('en', 'testConnectionBtn')).toBe('Test connection');
    expect(translate('en', 'stepsCompleteSub', { done: 1, total: 2 })).toBe('1 of 2 steps complete');
    expect(te('manualProfileTabLabel', 'en')).toBe('Manual profile');
  });

  it('Persian interpolation isolates Latin numbers/names with directional isolates so bidi never scrambles counts', () => {
    const out = translate('fa', 'stepsCompleteSub', { done: 1, total: 2 });
    expect(out).toBe('\u20661\u2069 از \u20662\u2069 مرحله کامل شده است');
    expect(out.indexOf('1')).toBeLessThan(out.indexOf('2'));
    const name = makeT('fa')('messagePlaceholder', { name: 'Atlas' });
    expect(name).toContain('Atlas');
    expect(makeT('fa')('cancelAction')).toBe('لغو');
    expect(bi('fa', 'Search', 'جستجو')).toBe('جستجو');
    expect(bi('en', 'Search', 'جستجو')).toBe('Search');
  });

  it('status labels stay byte-identical in English and localize common statuses in Persian', () => {
    expect(localizeStatus('pending', 'en', 'Pending')).toBe('Pending');
    expect(localizeStatus('completed', 'en', 'Completed')).toBe('Completed');
    expect(localizeStatus('pending', 'fa', 'Pending')).toBe('در انتظار');
    expect(localizeStatus('custom_state', 'fa', 'custom_label')).toBe('custom_label');
  });

  it('native menu labels are complete in both languages and include Toggle Sidebar', () => {
    const enL = nativeMenuLabels('en');
    const faL = nativeMenuLabels('fa');
    expect(enL.toggleSidebar).toBe('Toggle Sidebar');
    expect(faL.toggleSidebar).toBe('باز یا بسته کردن نوار کناری');
    expect(fa.prefsSavedToast).toBe('تنظیمات ذخیره شد');
    expect(fa.gatekeeperNote).toContain('⁦System Settings → Privacy & Security → Open Anyway⁩');
    expect(fa.iconDark).toBeTruthy();
    expect(fa.iconLight).toBeTruthy();
    for (const k of ['shortcutNewBotLabel', 'shortcutSendLabel', 'shortcutDismissLabel'] as const) {
      expect(te(k, 'fa')).not.toMatch(/^[A-Za-z ]+$/);
    }
    for (const k of Object.keys(enL) as Array<keyof typeof enL>) {
      expect(faL[k].trim().length).toBeGreaterThan(0);
    }
  });

  it('code block CSS keeps commands LTR left-aligned and Copy button in normal flow (never overlapping)', () => {
    const cssPath = fileURLToPath(new URL('../../apps/desktop/src/renderer/styles.css', import.meta.url));
    const css = readFileSync(cssPath, 'utf8');
    const barBtnRule = css.match(/\.code-bar \.code-copy-btn\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(barBtnRule).toContain('position: static');
    expect(barBtnRule).not.toContain('absolute');
    const endRules = css.slice(css.indexOf('/* Code blocks and shell commands always render LTR'));
    expect(endRules).toMatch(/\.code-wrap pre[\s\S]*direction: ltr/);
    expect(endRules).toMatch(/text-align: left/);
  });
});
