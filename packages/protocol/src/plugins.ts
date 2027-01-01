import { z } from 'zod';

export const PluginIdSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*(@[A-Za-z0-9_-]+)?$/, 'Invalid plugin id');

const HttpsUrlSchema = z.string().max(2048).refine((u) => u.startsWith('https://'), 'iconUrl must use https');

export const PluginMarketplaceEntrySchema = z.object({
  id: PluginIdSchema,
  displayName: z.string(),
  shortDescription: z.string(),
  description: z.string(),
  longDescription: z.string(),
  keywords: z.array(z.string()),
  version: z.string().nullable(),
  iconUrl: z.string().nullable(),
  tier: z.string(),
  classification: z.string(),
  category: z.string(),
  billing: z.string().nullable(),
  installedVersion: z.string().nullable(),
  installedEnabled: z.boolean().nullable(),
  source: z.string(),
  sha256sum: z.string().nullable(),
});
export type PluginMarketplaceEntry = z.infer<typeof PluginMarketplaceEntrySchema>;

export const InstalledPluginSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  shortDescription: z.string(),
  description: z.string(),
  longDescription: z.string(),
  version: z.string().nullable(),
  enabled: z.boolean(),
  state: z.string(),
  skillCount: z.number().int(),
  mcpServerCount: z.number().int(),
  enabledMcpServerCount: z.number().int(),
  hookCount: z.number().int(),
  commandCount: z.number().int(),
  hasErrors: z.boolean(),
  origin: z.string(),
  catalogId: z.string().nullable(),
  installedAt: z.string().nullable(),
  originalSource: z.string().nullable(),
  iconUrl: z.string().nullable().default(null),
});
export type InstalledPlugin = z.infer<typeof InstalledPluginSchema>;

export const PluginSkillItemSchema = z.object({
  name: z.string(),
  displayName: z.string().nullable(),
  description: z.string(),
});

export const PluginMcpServerItemSchema = z.object({
  name: z.string(),
  displayName: z.string().nullable(),
  description: z.string(),
  enabled: z.boolean(),
  transport: z.string(),
  command: z.string().nullable(),
  args: z.array(z.string()),
  url: z.string().nullable(),
  envKeys: z.array(z.string()),
});

export const PluginDiagnosticSchema = z.object({
  severity: z.string(),
  message: z.string(),
});

export const PluginDetailsSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  version: z.string().nullable(),
  description: z.string(),
  longDescription: z.string(),
  enabled: z.boolean().nullable(),
  state: z.string(),
  source: z.string().nullable(),
  iconUrl: z.string().nullable(),
  skills: z.array(PluginSkillItemSchema),
  mcpServers: z.array(PluginMcpServerItemSchema),
  hookCount: z.number().int().nullable(),
  commandCount: z.number().int().nullable(),
  diagnostics: z.array(PluginDiagnosticSchema),
  hasErrors: z.boolean(),
  author: z.string().nullable(),
  homepage: z.string().nullable(),
  license: z.string().nullable(),
  sha256sum: z.string().nullable(),
  installed: z.boolean(),
});
export type PluginDetails = z.infer<typeof PluginDetailsSchema>;

export const PluginIconRequestSchema = z.object({
  pluginId: z.string().min(1).max(120).optional(),
  iconUrl: HttpsUrlSchema.optional(),
});

export function comparePluginVersions(a: string | null | undefined, b: string | null | undefined): number {
  if (!a || !b) return 0;
  const pa = a.replace(/^v/i, '').split(/[.-]/).map((s) => parseInt(s.replace(/\D/g, ''), 10) || 0);
  const pb = b.replace(/^v/i, '').split(/[.-]/).map((s) => parseInt(s.replace(/\D/g, ''), 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

// ── Kimia v0.7.0 Universal Plugin Ecosystem ───────────────────────────────────

export const UniversalPluginKindSchema = z.enum(['mcp', 'skills', 'combined']);
export type UniversalPluginKind = z.infer<typeof UniversalPluginKindSchema>;

export const UniversalPluginSourceKindSchema = z.enum([
  'kimia_curated',
  'kimi_marketplace',
  'github',
  'local',
]);
export type UniversalPluginSourceKind = z.infer<typeof UniversalPluginSourceKindSchema>;

/** Publisher trust is strictly independent from file/digest integrity. */
export const PluginTrustLevelSchema = z.enum([
  'official_vendor',
  'kimia_curated',
  'community_github',
  'local_untrusted',
]);
export type PluginTrustLevel = z.infer<typeof PluginTrustLevelSchema>;

export const PluginIntegrityStatusSchema = z.enum([
  'verified_pin',
  'unverified_remote',
  'digest_mismatch',
  'not_applicable',
]);
export type PluginIntegrityStatus = z.infer<typeof PluginIntegrityStatusSchema>;

export const PluginInstallStateSchema = z.enum([
  'not_installed',
  'installing',
  'installed',
  'auth_required',
  'connected',
  'disabled',
  'update_available',
  'error',
]);
export type PluginInstallState = z.infer<typeof PluginInstallStateSchema>;

export const PluginCompatibilityStatusSchema = z.enum([
  'supported',
  'partially_supported',
  'requires_configuration',
  'unsupported',
]);
export type PluginCompatibilityStatus = z.infer<typeof PluginCompatibilityStatusSchema>;

export const PluginPermissionSpecSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1),
  level: z.enum(['read', 'write', 'destructive', 'network', 'browser']),
  defaultEnabled: z.boolean().default(false),
  requiresApproval: z.boolean().default(true),
});
export type PluginPermissionSpec = z.infer<typeof PluginPermissionSpecSchema>;

export const PluginConfigFieldSchema = z.object({
  key: z.string().min(1).max(80),
  label: z.string().min(1),
  description: z.string().default(''),
  type: z.enum(['string', 'secret', 'boolean', 'select', 'multi_select']),
  required: z.boolean().default(false),
  defaultValue: z.union([z.string(), z.boolean(), z.array(z.string())]).optional(),
  placeholder: z.string().optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
});
export type PluginConfigField = z.infer<typeof PluginConfigFieldSchema>;

export const PluginAuthMethodSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['oauth', 'api_token', 'none']),
  label: z.string().min(1),
  description: z.string().default(''),
  oauthSupported: z.boolean().default(false),
  docsUrl: z.string().nullable().default(null),
});
export type PluginAuthMethod = z.infer<typeof PluginAuthMethodSchema>;

export const PluginProviderCompatSchema = z.object({
  providerId: z.string().min(1),
  label: z.string().min(1),
  status: PluginCompatibilityStatusSchema,
  note: z.string().default(''),
});
export type PluginProviderCompat = z.infer<typeof PluginProviderCompatSchema>;

export const PluginSkillSpecSchema = z.object({
  name: z.string().min(1),
  title: z.string().min(1),
  description: z.string(),
  relativePath: z.string().min(1),
});
export type PluginSkillSpec = z.infer<typeof PluginSkillSpecSchema>;

export const PluginMcpSpecSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  transport: z.enum(['http', 'stdio']),
  url: z.string().nullable().default(null),
  command: z.string().nullable().default(null),
  args: z.array(z.string()).default([]),
  pinnedVersion: z.string().nullable().default(null),
  defaultReadOnly: z.boolean().default(true),
});
export type PluginMcpSpec = z.infer<typeof PluginMcpSpecSchema>;

export const UniversalPluginCatalogEntrySchema = z.object({
  id: PluginIdSchema,
  name: z.string().min(1),
  publisher: z.string().min(1),
  description: z.string(),
  longDescription: z.string(),
  version: z.string().min(1),
  category: z.string().min(1),
  kind: UniversalPluginKindSchema,
  sourceKind: UniversalPluginSourceKindSchema,
  sourceUrl: z.string().min(1),
  homepage: z.string().nullable().default(null),
  license: z.string().min(1),
  iconKey: z.string().min(1),
  trustLevel: PluginTrustLevelSchema,
  integrityStatus: PluginIntegrityStatusSchema,
  sha256: z.string().nullable().default(null),
  dependencies: z.array(z.string()).default([]),
  authMethods: z.array(PluginAuthMethodSchema).default([]),
  permissions: z.array(PluginPermissionSpecSchema).default([]),
  configFields: z.array(PluginConfigFieldSchema).default([]),
  skills: z.array(PluginSkillSpecSchema).default([]),
  mcpServers: z.array(PluginMcpSpecSchema).default([]),
  compatibility: z.array(PluginProviderCompatSchema).default([]),
  changelog: z.string().default(''),
  mutatingToolsRequireApproval: z.boolean().default(true),
  rateLimitNote: z.string().nullable().default(null),
  defaultConfig: z.record(z.string(), z.unknown()).default({}),
});
export type UniversalPluginCatalogEntry = z.infer<typeof UniversalPluginCatalogEntrySchema>;

export const UniversalPluginRecordSchema = z.object({
  id: PluginIdSchema,
  version: z.string().min(1),
  installedVersion: z.string().nullable().default(null),
  sourceKind: UniversalPluginSourceKindSchema,
  sourceUrl: z.string().min(1),
  trustLevel: PluginTrustLevelSchema,
  integrityStatus: PluginIntegrityStatusSchema,
  sha256: z.string().nullable().default(null),
  enabled: z.boolean().default(true),
  installState: PluginInstallStateSchema,
  config: z.record(z.string(), z.unknown()).default({}),
  secretKeysSet: z.array(z.string()).default([]),
  allowedAgentIds: z.array(z.string()).nullable().default(null),
  allowedProjectIds: z.array(z.string()).nullable().default(null),
  ownedMcpServerIds: z.array(z.string()).default([]),
  ownedSkillNames: z.array(z.string()).default([]),
  lastTestedAt: z.string().nullable().default(null),
  lastTestStatus: z.enum(['never', 'ok', 'error']).default('never'),
  lastError: z.string().nullable().default(null),
  installedAt: z.string().nullable().default(null),
  updatedAt: z.string().nullable().default(null),
  metadata: UniversalPluginCatalogEntrySchema,
});
export type UniversalPluginRecord = z.infer<typeof UniversalPluginRecordSchema>;

export const UniversalPluginTestResultSchema = z.object({
  ok: z.boolean(),
  pluginId: z.string(),
  status: PluginInstallStateSchema,
  message: z.string(),
  tools: z.array(z.string()).default([]),
  checkedAt: z.string(),
  isLive: z.boolean().default(false),
});
export type UniversalPluginTestResult = z.infer<typeof UniversalPluginTestResultSchema>;
