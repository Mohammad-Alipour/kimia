import { z } from 'zod';

export const ProviderGroupSchema = z.enum(['platforms', 'api', 'local', 'custom']);
export type ProviderGroup = z.infer<typeof ProviderGroupSchema>;

export const ProviderTransportKindSchema = z.enum(['builtin-kimi', 'api', 'local', 'cli', 'acp']);
export type ProviderTransportKind = z.infer<typeof ProviderTransportKindSchema>;

export const ProviderMethodSchema = z.enum(['builtin-kimi', 'api-key', 'oauth-cli', 'cli-session', 'acp', 'local-endpoint', 'custom-openai']);
export type ProviderMethod = z.infer<typeof ProviderMethodSchema>;

export const ApiStyleSchema = z.enum(['openai', 'anthropic', 'gemini', 'ollama']);
export type ApiStyle = z.infer<typeof ApiStyleSchema>;

export const CliKindSchema = z.enum(['codex', 'claude', 'cursor']);
export type CliKind = z.infer<typeof CliKindSchema>;

export const ProviderConnectionStateSchema = z.enum([
  'installed',
  'available',
  'auth_required',
  'connected',
  'ready',
  'update_required',
  'unsupported',
]);
export type ProviderConnectionState = z.infer<typeof ProviderConnectionStateSchema>;

export function providerConnectionStateLabel(state: ProviderConnectionState): string {
  const map: Record<ProviderConnectionState, string> = {
    installed: 'Installed',
    available: 'Available',
    auth_required: 'Authentication Required',
    connected: 'Connected',
    ready: 'Ready to Use',
    update_required: 'Update Required',
    unsupported: 'Unsupported',
  };
  return map[state];
}

export const ConnectionMethodOptionSchema = z.object({
  method: ProviderMethodSchema,
  transportKind: ProviderTransportKindSchema,
  label: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
  apiStyle: ApiStyleSchema.optional(),
  cliKind: CliKindSchema.optional(),
  defaultBaseUrl: z.string().max(500).optional(),
  binaryName: z.string().max(80).optional(),
  binaryCandidates: z.array(z.string().max(200)).default([]),
  acpArgs: z.array(z.string().max(80)).default([]),
  loginCommand: z.array(z.string().max(120)).default([]),
  statusCommand: z.array(z.string().max(120)).default([]),
  envKeyName: z.string().max(80).nullable().optional(),
  requiresKey: z.boolean().default(false),
  keyOptional: z.boolean().default(true),
  supportsModelList: z.boolean().default(true),
  supportsCustomModels: z.boolean().default(true),
  supportsFreeModelDiscovery: z.boolean().default(false),
});
export type ConnectionMethodOption = z.infer<typeof ConnectionMethodOptionSchema>;

export const ProviderCatalogEntrySchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  vendor: z.string().min(1).max(80),
  group: ProviderGroupSchema,
  brandKey: z.string().min(1).max(40),
  summary: z.string().max(400),
  officialDocsUrl: z.string().url().max(500),
  desktopBundleIds: z.array(z.string().max(200)).default([]),
  cliNames: z.array(z.string().max(60)).default([]),
  localProbe: z.object({ kind: z.enum(['ollama', 'lm-studio']), url: z.string().max(200) }).optional(),
  officialLimitations: z.array(z.string().max(600)).default([]),
  methods: z.array(ConnectionMethodOptionSchema).min(1),
});
export type ProviderCatalogEntry = z.infer<typeof ProviderCatalogEntrySchema>;

export const ProviderModelInfoSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().max(200).optional(),
  free: z.boolean().optional(),
  pricingNote: z.string().max(300).nullable().optional(),
  contextLength: z.number().int().positive().nullable().optional(),
});
export type ProviderModelInfo = z.infer<typeof ProviderModelInfoSchema>;

export const ProviderConnectionPublicSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  label: z.string().min(1).max(120),
  method: ProviderMethodSchema,
  transportKind: ProviderTransportKindSchema,
  apiStyle: ApiStyleSchema.optional(),
  cliKind: CliKindSchema.optional(),
  baseUrl: z.string().max(500).nullable().default(null),
  binaryPath: z.string().max(500).nullable().default(null),
  acpArgs: z.array(z.string().max(80)).default([]),
  envKeyName: z.string().max(80).nullable().default(null),
  hasSecret: z.boolean().default(false),
  defaultModel: z.string().max(200).nullable().default(null),
  customModelsText: z.string().max(2000).default(''),
  models: z.array(ProviderModelInfoSchema).default([]),
  status: ProviderConnectionStateSchema,
  statusDetail: z.string().max(600).default(''),
  isBuiltin: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastCheckedAt: z.string().nullable().default(null),
});
export type ProviderConnectionPublic = z.infer<typeof ProviderConnectionPublicSchema>;

export const DetectedToolSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  kind: z.enum(['desktop', 'cli', 'local-server']),
  name: z.string().min(1).max(160),
  installed: z.boolean().default(true),
  path: z.string().max(500).nullable().default(null),
  bundleId: z.string().max(200).nullable().default(null),
  version: z.string().max(100).nullable().default(null),
  running: z.boolean().default(false),
  status: ProviderConnectionStateSchema,
  detail: z.string().max(500).default(''),
  suggestedMethods: z.array(ProviderMethodSchema).default([]),
  linkedConnectionId: z.string().nullable().default(null),
});
export type DetectedTool = z.infer<typeof DetectedToolSchema>;

export const AgentEngineAssignmentSchema = z.object({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
  model: z.string().max(200).nullable().default(null),
});
export type AgentEngineAssignment = z.infer<typeof AgentEngineAssignmentSchema>;

export const ProviderLoginFlowSchema = z.object({
  connectionId: z.string().min(1),
  label: z.string().min(1),
  instructions: z.string().max(500).default(''),
});
export type ProviderLoginFlow = z.infer<typeof ProviderLoginFlowSchema>;

export const DEFAULT_KIMI_CONNECTION_ID = 'default-kimi';
