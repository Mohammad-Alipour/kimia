import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { en, t, bi, localizeStatus } from '../../apps/desktop/src/renderer/i18n.js';
import { te } from '../../apps/desktop/src/renderer/locales-extra.js';
import { nativeMenuLabels } from '../../apps/desktop/src/main/menu-i18n.js';
import { SETTINGS_SECTION_IDS, mapLegacySettingsTab } from '../../apps/desktop/src/renderer/settings-sections.js';
import { Orchestrator } from '@kimi-bot/core';

describe('English-only UI contract with preserved RTL Persian content styling', () => {
  it('native macOS menus are always English and contain no Persian labels', () => {
    const labels = Object.values(nativeMenuLabels());
    for (const label of labels) {
      expect(label).not.toMatch(/[\u0600-\u06FF]/);
    }
    expect(nativeMenuLabels().viewMenu).toBe('View');
    expect(nativeMenuLabels().toggleSidebar).toBe('Toggle Sidebar');
    expect(nativeMenuLabels().skillsMcp).toBe('Plugins');
  });

  it('settings sidebar has real English sections with no Persian language selector section', () => {
    expect(SETTINGS_SECTION_IDS.length).toBe(9);
    expect(SETTINGS_SECTION_IDS).not.toContain('language');
    expect(mapLegacySettingsTab('language')).toBe('general');
    expect(te('plgDiscover', 'en')).toBe('Discover');
    expect(te('plgInstalledTab', 'en')).toBe('Installed');
  });

  it('backend settings force language to en even if legacy DB or caller supplies fa', () => {
    const fakeStore = {
      s: { language: 'fa', theme: 'dark' },
      getSettings() { return { ...this.s }; },
      updateSettings(p: Record<string, unknown>) { this.s = { ...this.s, ...p }; return { ...this.s }; },
    };
    const ctx = { store: fakeStore, turnEngine: { emitStream() { /* no-op */ } } };
    const got = (Orchestrator.prototype.settingsGet as (this: unknown) => { language: string }).call(ctx);
    expect(got.language).toBe('en');
    (Orchestrator.prototype.settingsUpdate as (this: unknown, p: Record<string, unknown>) => unknown).call(ctx, { language: 'fa', theme: 'light' });
    expect(fakeStore.s.language).toBe('en');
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
});
