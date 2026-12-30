import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { en, fa, t, bi, localizeStatus } from '../../apps/desktop/src/renderer/i18n.js';
import { formatBytes, mapToolStatus } from '../../apps/desktop/src/renderer/file-utils.js';
import { te } from '../../apps/desktop/src/renderer/locales-extra.js';
import { nativeMenuLabels } from '../../apps/desktop/src/main/menu-i18n.js';
import { SETTINGS_SECTION_IDS, mapLegacySettingsTab } from '../../apps/desktop/src/renderer/settings-sections.js';
import { Orchestrator } from '@kimi-bot/core';

describe('Localization contract: English default, complete Persian option, left sidebar and LTR code', () => {
  it('native macOS menus are always English and contain no Persian labels', () => {
    const labels = Object.values(nativeMenuLabels());
    for (const label of labels) {
      expect(label).not.toMatch(/[\u0600-\u06FF]/);
    }
    expect(nativeMenuLabels().viewMenu).toBe('View');
    expect(nativeMenuLabels().toggleSidebar).toBe('Toggle Sidebar');
    expect(nativeMenuLabels().skillsMcp).toBe('Plugins');
  });

  it('settings sidebar has 10 real sections including Language and complete Persian translations', () => {
    expect(SETTINGS_SECTION_IDS.length).toBe(10);
    expect(SETTINGS_SECTION_IDS).toContain('language');
    expect(mapLegacySettingsTab('language')).toBe('language');
    expect(te('plgDiscover', 'en')).toBe('Discover');
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(fa[key], `Persian translation present for ${key}`).toBeTruthy();
    }
    expect(t('settings', 'fa')).not.toBe('Settings');
  });

  it('backend settings default to English and persist language switching to fa and back to en', () => {
    const fakeStore = {
      s: { language: 'en', theme: 'dark' },
      getSettings() { return { ...this.s }; },
      updateSettings(p: Record<string, unknown>) { this.s = { ...this.s, ...p }; return { ...this.s }; },
    };
    const ctx = { store: fakeStore, turnEngine: { emitStream() { /* no-op */ } } };
    const getS = Orchestrator.prototype.settingsGet as (this: unknown) => { language: string };
    const setS = Orchestrator.prototype.settingsUpdate as (this: unknown, p: Record<string, unknown>) => unknown;
    expect(getS.call(ctx).language).toBe('en');
    setS.call(ctx, { language: 'fa', theme: 'light' });
    expect(getS.call(ctx).language).toBe('fa');
    setS.call(ctx, { language: 'en' });
    expect(getS.call(ctx).language).toBe('en');
    expect(fakeStore.s.theme).toBe('light');
  });

  it('code blocks keep LTR left alignment, Copy in normal flow, and dir=auto content start alignment in CSS', () => {
    const cssPath = fileURLToPath(new URL('../../apps/desktop/src/renderer/styles.css', import.meta.url));
    const css = readFileSync(cssPath, 'utf8');
    const barBtnRule = css.match(/\.code-bar \.code-copy-btn\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(barBtnRule).toContain('position: static');
    const endRules = css.slice(css.indexOf('/* Code blocks and shell commands always render LTR'));
    expect(endRules).toMatch(/\.code-wrap pre[\s\S]*direction: ltr/);
    expect(css).toContain("[dir='auto'] { text-align: start; }");
  });

  it('English UI labels and status text remain exact English', () => {
    expect(t('cancelAction')).toBe('Cancel');
    expect(t('authorSkillBtn')).toBe('Author skill');
    expect(t('mcpServersTabLabel')).toBe('MCP Servers');
    expect(en.settingsTitle).toBe('Settings');
    expect(bi('en', 'Open', 'باز کردن')).toBe('Open');
    expect(localizeStatus('pending', 'en', 'Pending')).toBe('Pending');
  });

  it('file formatting and tool status mapping helpers are truthful', () => {
    expect(formatBytes(152)).toBe('152B');
    expect(formatBytes(2048)).toContain('KB');
    expect(mapToolStatus('in_progress')).toBe('running');
    expect(mapToolStatus('completed')).toBe('completed');
    expect(mapToolStatus('failed')).toBe('failed');
  });
});
