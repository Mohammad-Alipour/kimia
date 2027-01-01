import { te } from './locales-extra.js';

export type SettingsSection =
  | 'general'
  | 'appearance'
  | 'providers'
  | 'usage'
  | 'agents'
  | 'permissions'
  | 'memory'
  | 'plugins'
  | 'updates'
  | 'about';

export const SETTINGS_SECTION_IDS: readonly SettingsSection[] = [
  'general',
  'appearance',
  'providers',
  'usage',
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
    language: 'general',
    providers: 'providers',
    usage: 'usage',
    insights: 'usage',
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

export function settingsSectionLabel(id: SettingsSection): string {
  const map: Record<SettingsSection, ExtraKey> = {
    general: 'setSecGeneral',
    appearance: 'setSecAppearance',
    providers: 'setSecProviders',
    usage: 'setSecUsage',
    agents: 'setSecAgents',
    permissions: 'setSecPermissions',
    memory: 'setSecMemory',
    plugins: 'setSecPlugins',
    updates: 'setSecUpdates',
    about: 'setSecAbout',
  };
  return te(map[id]);
}

export function settingsSectionSubtitle(id: SettingsSection): string {
  const map: Record<SettingsSection, ExtraKey> = {
    general: 'setSubGeneral',
    appearance: 'setSubAppearance',
    providers: 'setSubProviders',
    usage: 'setSubUsage',
    agents: 'setSubAgents',
    permissions: 'setSubPermissions',
    memory: 'setSubMemory',
    plugins: 'setSubPlugins',
    updates: 'setSubUpdates',
    about: 'setSubAbout',
  };
  return te(map[id]);
}
