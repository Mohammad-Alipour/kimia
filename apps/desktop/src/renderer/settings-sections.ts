import type { LanguageCode } from './i18n.js';
import { te } from './locales-extra.js';

export type SettingsSection =
  | 'general'
  | 'appearance'
  | 'language'
  | 'providers'
  | 'agents'
  | 'permissions'
  | 'memory'
  | 'plugins'
  | 'updates'
  | 'about';

export const SETTINGS_SECTION_IDS: readonly SettingsSection[] = [
  'general',
  'appearance',
  'language',
  'providers',
  'agents',
  'permissions',
  'memory',
  'plugins',
  'updates',
  'about',
];

export function isSettingsSection(v: unknown): v is SettingsSection {
  return typeof v === 'string' && (SETTINGS_SECTION_IDS as readonly string[]).includes(v);
}

export function mapLegacySettingsTab(tab: string): SettingsSection | null {
  const map: Record<string, SettingsSection> = {
    engine: 'providers',
    general: 'general',
    security: 'permissions',
    data: 'general',
    appearance: 'appearance',
    language: 'language',
    providers: 'providers',
    agents: 'agents',
    permissions: 'permissions',
    memory: 'memory',
    plugins: 'plugins',
    updates: 'updates',
    about: 'about',
  };
  return map[tab] ?? null;
}

type ExtraKey = Parameters<typeof te>[0];

export function settingsSectionLabel(id: SettingsSection, lang: LanguageCode): string {
  const map: Record<SettingsSection, ExtraKey> = {
    general: 'setSecGeneral',
    appearance: 'setSecAppearance',
    language: 'setSecLanguage',
    providers: 'setSecProviders',
    agents: 'setSecAgents',
    permissions: 'setSecPermissions',
    memory: 'setSecMemory',
    plugins: 'setSecPlugins',
    updates: 'setSecUpdates',
    about: 'setSecAbout',
  };
  return te(map[id], lang);
}

export function settingsSectionSubtitle(id: SettingsSection, lang: LanguageCode): string {
  const map: Record<SettingsSection, ExtraKey> = {
    general: 'setSubGeneral',
    appearance: 'setSubAppearance',
    language: 'setSubLanguage',
    providers: 'setSubProviders',
    agents: 'setSubAgents',
    permissions: 'setSubPermissions',
    memory: 'setSubMemory',
    plugins: 'setSubPlugins',
    updates: 'setSubUpdates',
    about: 'setSubAbout',
  };
  return te(map[id], lang);
}
