import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { en, t, makeT, localizeStatus } from '../../apps/desktop/src/renderer/i18n.js';
import { te } from '../../apps/desktop/src/renderer/locales-extra.js';
import { nativeMenuLabels } from '../../apps/desktop/src/main/menu-i18n.js';
import { trayMenuLabels, quitDialogContent, systemNotificationTitle } from '../../apps/desktop/src/main/native-i18n.js';
import { SETTINGS_SECTION_IDS, mapLegacySettingsTab, settingsSectionLabel, isSettingsSection } from '../../apps/desktop/src/renderer/settings-sections.js';
import { Orchestrator } from '@kimi-bot/core';
import { RepositoryStore } from '@kimi-bot/storage';
import { AppDatabase } from '@kimi-bot/storage';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('English-only UI contract with full multilingual RTL content preservation', () => {
  it('has English-only UI dictionaries with no Persian UI strings left in source code', () => {
    for (const value of Object.values(en)) expect(value).not.toMatch(/[\u0600-\u06FF]/);
    expect(Object.keys(en).length).toBeGreaterThan(250);
    expect(t('settings')).toBe('Settings');
    expect(makeT()('cancelAction')).toBe('Cancel');
    expect(localizeStatus('NEEDS_REVIEW')).toBe('Needs Review');

    // Scan renderer source files: UI source code must contain no Persian text literals at all
    const dir = fileURLToPath(new URL('../../apps/desktop/src/renderer/', import.meta.url));
    const files: string[] = [];
    const walk = (d: string) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.name.endsWith('.ts') || ent.name.endsWith('.tsx')) files.push(p);
      }
    };
    walk(dir);
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      if (/[\u0600-\u06FF]/.test(src)) offenders.push(f);
    }
    expect(offenders).toEqual([]);
  });

  it('native application menus, Tray menu, quit dialog and notifications are always English', () => {
    for (const label of Object.values(nativeMenuLabels())) expect(label).not.toMatch(/[\u0600-\u06FF]/);
    expect(nativeMenuLabels().viewMenu).toBe('View');
    expect(nativeMenuLabels().toggleSidebar).toBe('Toggle Sidebar');
    const tr = trayMenuLabels({ active: 2, running: 1, pending: 3 });
    expect(tr.open).toBe('Open Kimia');
    expect(tr.newAgent).toBe('New Agent');
    expect(tr.activeAgents).toBe('Active agents (2)');
    expect(tr.pendingApprovals).toBe('Pending approvals (3)');
    const q = quitDialogContent({ hasActive: true, backgroundModeEnabled: true, forceQuit: false });
    expect(q.buttons).toEqual(['Keep Running in Background', 'Quit and Stop Tasks', 'Cancel']);
    expect(systemNotificationTitle('Approval needed', 'approval')).toBe('Approval needed');
  });

  it('removes Language section from Settings, keeps Usage right after Providers, and maps legacy language tab safely to General', () => {
    expect(SETTINGS_SECTION_IDS.length).toBe(10);
    expect(SETTINGS_SECTION_IDS).not.toContain('language');
    expect(SETTINGS_SECTION_IDS.indexOf('usage')).toBe(SETTINGS_SECTION_IDS.indexOf('providers') + 1);
    expect(isSettingsSection('language')).toBe(false);
    expect(isSettingsSection('usage')).toBe(true);
    expect(mapLegacySettingsTab('language')).toBe('general');
    expect(mapLegacySettingsTab('insights')).toBe('usage');
    expect(mapLegacySettingsTab('security')).toBe('permissions');
    for (const id of SETTINGS_SECTION_IDS) expect(settingsSectionLabel(id).length).toBeGreaterThan(2);

    const settingsSrc = readFileSync(fileURLToPath(new URL('../../apps/desktop/src/renderer/views/SettingsView.tsx', import.meta.url)), 'utf8');
    expect(settingsSrc).not.toContain('LanguageSection');
    expect(settingsSrc).not.toContain('ui-language-select');
  });

  it('backend migrates legacy Persian UI setting to English and ignores language switches (OS locale independent)', () => {
    const fakeStore = {
      s: { language: 'fa', theme: 'dark' } as Record<string, unknown>,
      getSettings() { return { ...this.s }; },
      updateSettings(p: Record<string, unknown>) { this.s = { ...this.s, ...p }; return { ...this.s }; },
    };
    const ctx = { store: fakeStore, turnEngine: { emitStream() { /* no-op */ } } };
    const getS = Orchestrator.prototype.settingsGet as (this: unknown) => { language: string };
    const setS = Orchestrator.prototype.settingsUpdate as (this: unknown, p: Record<string, unknown>) => { language: string };
    expect(getS.call(ctx).language).toBe('en');
    expect(fakeStore.s.language).toBe('en');
    expect(setS.call(ctx, { language: 'fa' }).language).toBe('en');
    expect(setS.call(ctx, { theme: 'light' }).language).toBe('en');

    // Real SQLite persistence test: stored 'fa' in app_settings is migrated on read and written back
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-lang-migrate-'));
    const db = new AppDatabase(path.join(tmp, 'test.sqlite'));
    try {
      db.run("INSERT INTO app_settings (key, value_json, updated_at) VALUES ('global', ?, ?)", JSON.stringify({ language: 'fa', theme: 'dark' }), new Date().toISOString());
      const store = new RepositoryStore(db);
      expect(store.getSettings().language).toBe('en');
      const row = db.get("SELECT value_json FROM app_settings WHERE key = 'global'") as { value_json?: string } | undefined;
      expect(JSON.parse(String(row?.value_json)).language).toBe('en');
      expect(store.updateSettings({ language: 'fa' } as never).language).toBe('en');
      expect(store.getSettings().theme).toBe('dark');
    } finally {
      db.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('preserves full RTL, Vazirmatn font, dir=auto content, Persian Markdown lists/tables and LTR code/paths/terminal', () => {
    const cssPath = fileURLToPath(new URL('../../apps/desktop/src/renderer/styles.css', import.meta.url));
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toContain('@font-face');
    expect(css).toContain("font-family: 'Vazirmatn'");
    const fontPath = fileURLToPath(new URL('../../apps/desktop/public/fonts/Vazirmatn-Variable.woff2', import.meta.url));
    expect(existsSync(fontPath)).toBe(true);
    expect(css).toContain("[dir='auto'] { text-align: start; }");
    expect(css).toContain(':dir(rtl)');
    expect(css).not.toContain("lang='fa'");

    const commonSrc = readFileSync(fileURLToPath(new URL('../../apps/desktop/src/renderer/components/common.tsx', import.meta.url)), 'utf8');
    expect(commonSrc).toContain('dir="auto"');
    expect(commonSrc).toContain('<table dir="auto">');
    expect(commonSrc).toContain('<pre dir="ltr"');
    expect(commonSrc).toContain('dir="ltr"');

    const chatSrc = readFileSync(fileURLToPath(new URL('../../apps/desktop/src/renderer/components/ChatView.tsx', import.meta.url)), 'utf8');
    expect(chatSrc).toContain('dir="auto"');
    expect(chatSrc).toContain("sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'");
  });

  it('supports formatted placeholder interpolation in English strings', () => {
    expect(te('plgSkillsCountFmt', { count: 4 })).toContain('4');
    expect(t('cancelAction')).toBe('Cancel');
  });
});
