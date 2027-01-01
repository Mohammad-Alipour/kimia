import { z } from 'zod';

export const ProviderGroupSchema = z.enum(['platforms', 'api', 'local', 'custom']);
export type ProviderGroup = z.infer<typeof ProviderGroupSchema>;

export const ProviderTransportKindSchema = z.enum(['builtin-kimi', 'api', 'local', 'cli', 'acp']);
export type ProviderTransportKind = z.infer<typeof ProviderTransportKindSchema>;

export const ProviderMethodSchema = z.enum([
  'builtin-kimi',
  'api-key',
  'oauth-cli',
  'device-auth',
  'cli-session',
  'acp',
  'local-endpoint',
  'custom-openai',
]);
export type ProviderMethod = z.infer<typeof ProviderMethodSchema>;

export const ApiStyleSchema = z.enum(['openai', 'anthropic', 'gemini', 'ollama']);
export type ApiStyle = z.infer<typeof ApiStyleSchema>;

export const CliKindSchema = z.enum(['codex', 'claude', 'cursor', 'gapcode']);
export type CliKind = z.infer<typeof CliKindSchema>;

export const ProviderConnectionStateSchema = z.enum([
  'detected',
  'installed',
  'not_connected',
  'auth_required',
  'connected',
  'ready',
  'connection_expired',
  'unavailable',
  'unsupported',
]);
export type ProviderConnectionState = z.infer<typeof ProviderConnectionStateSchema>;

export function providerConnectionStateLabel(state: ProviderConnectionState): string {
  const map: Record<ProviderConnectionState, string> = {
    detected: 'Detected',
    installed: 'Installed',
    not_connected: 'Not connected',
    auth_required: 'Authentication required',
    connected: 'Connected',
    ready: 'Ready to use',
    connection_expired: 'Connection expired',
    unavailable: 'Unavailable',
    unsupported: 'Unsupported',
  };
  return map[state];
}

export function normalizeConnectionState(raw: unknown): ProviderConnectionState {
  const s = String(raw || '');
  if (['detected', 'installed', 'not_connected', 'auth_required', 'connected', 'ready', 'connection_expired', 'unavailable', 'unsupported'].includes(s)) {
    return s as ProviderConnectionState;
  }
  const legacy: Record<string, ProviderConnectionState> = {
    available: 'connected',
    authrequired: 'auth_required',
    expired: 'connection_expired',
  };
  return legacy[s] || 'not_connected';
}

export const AgentSupportLevelSchema = z.enum(['full-agent', 'limited-agent', 'chat-only']);
export type AgentSupportLevel = z.infer<typeof AgentSupportLevelSchema>;

export function agentSupportLevelLabel(level: AgentSupportLevel): string {
  const map: Record<AgentSupportLevel, string> = {
    'full-agent': 'Full Agent Support',
    'limited-agent': 'Limited Agent Support',
    'chat-only': 'Chat Only',
  };
  return map[level];
}

export const ModelSelectionKindSchema = z.enum(['list', 'freeform', 'engine-managed']);
export type ModelSelectionKind = z.infer<typeof ModelSelectionKindSchema>;

export const ProviderCapabilitiesSchema = z.object({
  chat: z.boolean().default(true),
  streaming: z.boolean().default(true),
  toolCalling: z.boolean().default(false),
  agentLevel: AgentSupportLevelSchema.default('chat-only'),
  modelSelection: ModelSelectionKindSchema.default('engine-managed'),
});
export type ProviderCapabilities = z.infer<typeof ProviderCapabilitiesSchema>;

export const VerificationLevelSchema = z.enum(['configured', 'authenticated', 'verified', 'live_tested']);
export type VerificationLevel = z.infer<typeof VerificationLevelSchema>;

export function verificationLevelLabel(level: VerificationLevel): string {
  const map: Record<VerificationLevel, string> = {
    configured: 'Configured',
    authenticated: 'Authenticated',
    verified: 'Connection verified',
    live_tested: 'Live tested',
  };
  return map[level];
}

export const ContextModeSchema = z.enum(['fresh', 'with-history']);
export type ContextMode = z.infer<typeof ContextModeSchema>;

export const ExecutionModeSchema = z.enum(['agent', 'chat-only']);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ConnectionMethodOptionSchema = z.object({
  id: z.string().min(1).max(80),
  method: ProviderMethodSchema,
  adapterKey: z.string().min(1).max(80),
  transportKind: ProviderTransportKindSchema,
  label: z.string().min(1).max(120),
  description: z.string().max(400).default(''),
  engineId: z.string().min(1).max(60).default('custom'),
  engineLabel: z.string().min(1).max(80).default('Engine'),
  accountTypeLabel: z.string().min(1).max(80).default('Account'),
  defaultAccountLabel: z.string().min(1).max(80).default('Personal account'),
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
  supportsToolLoop: z.boolean().default(false),
  defaultAgentLevel: AgentSupportLevelSchema.default('limited-agent'),
  defaultModelSelection: ModelSelectionKindSchema.default('list'),
  defaultCapabilitiesNote: z.string().max(300).default(''),
});
export type ConnectionMethodOption = z.infer<typeof ConnectionMethodOptionSchema>;

export const ProviderCatalogEntrySchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  vendor: z.string().min(1).max(80),
  group: ProviderGroupSchema,
  brandKey: z.string().min(1).max(40),
  shortDescription: z.string().max(200).default(''),
  summary: z.string().max(300),
  officialDocsUrl: z.string().url().max(500),
  desktopBundleIds: z.array(z.string().max(200)).default([]),
  cliNames: z.array(z.string().max(60)).default([]),
  localProbe: z.object({ kind: z.enum(['ollama', 'lm-studio']), url: z.string().max(200) }).optional(),
  officialLimitations: z.array(z.string().max(500)).default([]),
  methods: z.array(ConnectionMethodOptionSchema).min(1),
});
export type ProviderCatalogEntry = z.infer<typeof ProviderCatalogEntrySchema>;

export const ProviderModelInfoSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().max(200).optional(),
  free: z.boolean().optional(),
  supportsTools: z.boolean().optional(),
  pricingNote: z.string().max(300).nullable().optional(),
  contextLength: z.number().int().positive().nullable().optional(),
});
export type ProviderModelInfo = z.infer<typeof ProviderModelInfoSchema>;

export const ProviderConnectionPublicSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  label: z.string().min(1).max(120),
  accountLabel: z.string().min(1).max(120).default('Personal account'),
  accountTypeLabel: z.string().min(1).max(80).default('Account'),
  adapterKey: z.string().min(1).max(80).default(''),
  engineId: z.string().min(1).max(60).default('custom'),
  engineLabel: z.string().min(1).max(80).default('Engine'),
  method: ProviderMethodSchema,
  methodOptionId: z.string().min(1).max(80).default(''),
  transportKind: ProviderTransportKindSchema,
  apiStyle: ApiStyleSchema.optional(),
  cliKind: CliKindSchema.optional(),
  baseUrl: z.string().max(500).nullable().default(null),
  binaryPath: z.string().max(500).nullable().default(null),
  acpArgs: z.array(z.string().max(80)).default([]),
  envKeyName: z.string().max(80).nullable().default(null),
  hasSecret: z.boolean().default(false),
  defaultModel: z.string().max(200).nullable().default(null),
  defaultModelUnsupported: z.boolean().default(false),
  customModelsText: z.string().max(2000).default(''),
  models: z.array(ProviderModelInfoSchema).default([]),
  capabilities: ProviderCapabilitiesSchema,
  executionMode: ExecutionModeSchema.default('agent'),
  verificationLevel: VerificationLevelSchema.default('configured'),
  lastVerifiedAt: z.string().nullable().default(null),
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
  shortLabel: z.string().min(1).max(80).default(''),
  installed: z.boolean().default(true),
  path: z.string().max(500).nullable().default(null),
  bundleId: z.string().max(200).nullable().default(null),
  version: z.string().max(100).nullable().default(null),
  running: z.boolean().default(false),
  status: ProviderConnectionStateSchema,
  detail: z.string().max(500).default(''),
  suggestedMethods: z.array(ProviderMethodSchema).default([]),
  suggestedOptionIds: z.array(z.string().max(80)).default([]),
  linkedConnectionId: z.string().nullable().default(null),
});
export type DetectedTool = z.infer<typeof DetectedToolSchema>;

export const AgentEngineAssignmentSchema = z.object({
  agentId: z.string().min(1),
  connectionId: z.string().min(1),
  model: z.string().max(200).nullable().default(null),
  contextMode: ContextModeSchema.default('fresh'),
  contextApprovedForConnectionId: z.string().nullable().default(null),
  contextSinceIso: z.string().nullable().default(null),
  contextGeneration: z.number().int().min(0).default(0),
});
export type AgentEngineAssignment = z.infer<typeof AgentEngineAssignmentSchema>;

export const DEFAULT_KIMI_CONNECTION_ID = 'default-kimi';

export const LEGACY_PROVIDER_ID_MAP: Record<string, string> = {
  'openai-codex': 'openai',
  'openai-api': 'openai',
  'anthropic-claude': 'anthropic',
  'anthropic-api': 'anthropic',
  'kimi-code': 'moonshot',
  'moonshot-api': 'moonshot',
  'google-gemini': 'google',
  'gemini-api': 'google',
  'google-antigravity': 'google',
  'cursor': 'cursor',
  'opencode': 'opencode',
  'openrouter': 'openrouter',
  'deepseek': 'deepseek',
  'moonshot-api-key': 'moonshot',
  'groq': 'groq',
  'mistral': 'mistral',
  'ollama': 'ollama',
  'lm-studio': 'lm-studio',
  'custom-openai': 'custom',
};

export interface ProviderLoginFlow {
  connectionId: string;
  label: string;
  instructions: string;
}
