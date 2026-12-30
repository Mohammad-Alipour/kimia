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
