import { z } from 'zod';

export const idSchema = z.string().min(1).max(200);
export const isoDateSchema = z.string().min(1);
export type ISODate = string;

export const TaskStatusSchema = z.enum([
  'QUEUED',
  'RUNNING',
  'WAITING_FOR_APPROVAL',
  'WAITING_FOR_USER',
  'WAITING_FOR_DEPENDENCY',
  'RATE_LIMITED',
  'NEEDS_REVIEW',
  'COMPLETED',
  'FAILED',
  'INTERRUPTED',
  'CANCEL_REQUESTED',
  'CANCELLED',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

export const AgentRoleSchema = z.enum(['tech-lead', 'backend', 'frontend', 'qa', 'devops', 'general']);
export type AgentRole = z.infer<typeof AgentRoleSchema>;

export const AgentRuntimeStatusSchema = z.enum(['idle', 'working', 'needs_you', 'unavailable']);
export type AgentRuntimeStatus = z.infer<typeof AgentRuntimeStatusSchema>;

export const AgentScopeSchema = z.object({
  repoIds: z.array(idSchema).default([]),
  allowDelegation: z.boolean().default(false),
  allowBrowser: z.boolean().default(false),
  allowTerminal: z.boolean().default(false),
  allowComputerUse: z.boolean().default(false),
  allowMemoryWrite: z.boolean().default(true),
  maxDelegationDepth: z.number().int().min(0).max(4).default(2),
  maxFanOut: z.number().int().min(1).max(16).default(4),
});
export type AgentScope = z.infer<typeof AgentScopeSchema>;

export const PermissionPolicySchema = z.enum(['always-ask', 'plan-only', 'trusted-local-relaxed']);
export type PermissionPolicy = z.infer<typeof PermissionPolicySchema>;

export const ProjectPolicySchema = z.object({
  permissionMode: z.enum(['default', 'plan']).default('default'),
  policy: PermissionPolicySchema.default('always-ask'),
  defaultModel: z.string().nullable().default(null),
  defaultThinking: z.string().nullable().default(null),
  concurrencyLimit: z.number().int().min(1).max(8).default(2),
  allowBackgroundWork: z.boolean().default(false),
});
export type ProjectPolicy = z.infer<typeof ProjectPolicySchema>;

export const RepositorySchema = z.object({
  id: idSchema,
  projectId: idSchema,
  canonicalPath: z.string(),
  remoteUrl: z.string().nullable(),
  defaultRef: z.string().nullable(),
  branch: z.string().nullable(),
  isGit: z.boolean(),
  createdAt: isoDateSchema,
});
export type Repository = z.infer<typeof RepositorySchema>;

export const ProjectSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(160),
  description: z.string().default(''),
  rules: z.string().default(''),
  archivedAt: isoDateSchema.nullable().default(null),
  policy: ProjectPolicySchema,
  repos: z.array(RepositorySchema).default([]),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type Project = z.infer<typeof ProjectSchema>;

export const ToolSettingsSchema = z.object({
  allowedMcpServerIds: z.array(idSchema).default([]),
  enabledSkillIds: z.array(idSchema).default([]),
  fsViaClient: z.boolean().default(false),
  terminalViaClient: z.boolean().default(false),
});
export type ToolSettings = z.infer<typeof ToolSettingsSchema>;

export const AgentSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  name: z.string().min(1).max(80),
  role: AgentRoleSchema,
  avatarSeed: z.string(),
  instructions: z.string().default(''),
  modelPref: z.string().nullable().default(null),
  thinkingPref: z.string().nullable().default(null),
  modePref: z.string().nullable().default(null),
  scope: AgentScopeSchema,
  toolSettings: ToolSettingsSchema.default({
    allowedMcpServerIds: [],
    enabledSkillIds: [],
    fsViaClient: false,
    terminalViaClient: false,
  }),
  status: AgentRuntimeStatusSchema.default('idle'),
  pinned: z.boolean().default(false),
  archivedAt: isoDateSchema.nullable().default(null),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type Agent = z.infer<typeof AgentSchema>;

export const ConversationKindSchema = z.enum(['direct', 'group', 'task']);
export type ConversationKind = z.infer<typeof ConversationKindSchema>;

export const ConversationSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  kind: ConversationKindSchema,
  title: z.string().min(1).max(200),
  agentIds: z.array(idSchema).default([]),
  primaryAgentId: idSchema.nullable().default(null),
  taskId: idSchema.nullable().default(null),
  pinned: z.boolean().default(false),
  archivedAt: isoDateSchema.nullable().default(null),
  updatedAt: isoDateSchema,
  createdAt: isoDateSchema,
});
export type Conversation = z.infer<typeof ConversationSchema>;

export const MessageSchema = z.object({
  id: idSchema,
  conversationId: idSchema,
  senderType: z.enum(['user', 'agent', 'system']),
  senderId: z.string().nullable(),
  agentName: z.string().nullable().default(null),
  content: z.string(),
  kind: z.enum(['text', 'notice', 'task_receipt', 'handoff']).default('text'),
  threadId: z.string().nullable().default(null),
  turnId: z.string().nullable().default(null),
  externalMessageId: z.string().nullable().default(null),
  clientRequestId: z.string().nullable().default(null),
  metadata: z.record(z.unknown()).nullable().default(null),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type Message = z.infer<typeof MessageSchema>;

export const ActivitySchema = z.object({
  id: idSchema,
  conversationId: idSchema,
  kind: z.enum(['tool', 'plan', 'notice', 'terminal', 'thought']),
  externalId: z.string().nullable(),
  title: z.string(),
  status: z.string(),
  payload: z.record(z.unknown()),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type Activity = z.infer<typeof ActivitySchema>;

export const ApprovalStatusSchema = z.enum(['pending', 'approved', 'rejected', 'cancelled', 'expired']);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ApprovalOptionSchema = z.object({
  optionId: z.string(),
  name: z.string(),
  kind: z.string(),
});
export type ApprovalOption = z.infer<typeof ApprovalOptionSchema>;

export const ApprovalSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  conversationId: idSchema.nullable(),
  taskId: idSchema.nullable(),
  runId: idSchema.nullable(),
  engineSessionKey: z.string(),
  kind: z.enum(['permission', 'elicitation', 'app_action']),
  toolTitle: z.string(),
  toolKind: z.string().nullable().default(null),
  actionClass: z.string(),
  description: z.string(),
  command: z.string().nullable().default(null),
  locations: z.array(z.string()).default([]),
  argumentsSummary: z.string(),
  rawInput: z.unknown().optional(),
  options: z.array(ApprovalOptionSchema).default([]),
  questions: z.array(z.record(z.unknown())).nullable().default(null),
  scope: z.string(),
  status: ApprovalStatusSchema,
  decisionOptionId: z.string().nullable().default(null),
  decisionData: z.record(z.unknown()).nullable().default(null),
  digest: z.string(),
  createdAt: isoDateSchema,
  expiresAt: isoDateSchema,
  decidedAt: isoDateSchema.nullable().default(null),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const TaskSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  agentId: idSchema,
  conversationId: idSchema.nullable(),
  parentId: idSchema.nullable(),
  rootId: idSchema,
  brief: z.string(),
  priority: z.number().int().min(0).max(100).default(50),
  status: TaskStatusSchema,
  attempt: z.number().int().default(1),
  repoId: idSchema.nullable().default(null),
  worktreeId: idSchema.nullable().default(null),
  depth: z.number().int().default(0),
  clientRequestId: z.string().nullable().default(null),
  resultSummary: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  blockedReason: z.string().nullable().default(null),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
  startedAt: isoDateSchema.nullable().default(null),
  finishedAt: isoDateSchema.nullable().default(null),
});
export type Task = z.infer<typeof TaskSchema>;

export const RunSchema = z.object({
  id: idSchema,
  taskId: idSchema.nullable(),
  engineSessionId: idSchema,
  attempt: z.number().int(),
  status: z.enum(['running', 'waiting_approval', 'completed', 'failed', 'cancelled', 'interrupted']),
  stopReason: z.string().nullable(),
  sideEffectState: z.enum(['none', 'possible', 'confirmed', 'unknown']).default('unknown'),
  startedAt: isoDateSchema,
  finishedAt: isoDateSchema.nullable(),
});
export type Run = z.infer<typeof RunSchema>;

export const MemoryScopeTypeSchema = z.enum(['agent', 'project', 'user']);
export type MemoryScopeType = z.infer<typeof MemoryScopeTypeSchema>;

export const MemoryEntrySchema = z.object({
  id: idSchema,
  ownerType: MemoryScopeTypeSchema,
  ownerId: idSchema,
  projectId: idSchema,
  body: z.string(),
  title: z.string().default(''),
  sourceRef: z.string().nullable().default(null),
  visibility: z.enum(['private', 'project', 'user']).default('private'),
  state: z.enum(['candidate', 'confirmed', 'rejected']).default('confirmed'),
  revision: z.number().int().default(1),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const RoutineSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  agentId: idSchema,
  name: z.string().min(1),
  prompt: z.string().min(1),
  cron: z.string().min(1),
  timezone: z.string().min(1),
  enabled: z.boolean().default(false),
  missedPolicy: z.enum(['skip', 'catch_up_once']).default('skip'),
  cooldownMinutes: z.number().int().min(0).default(5),
  maxRunMinutes: z.number().int().min(1).max(240).default(30),
  maxCostTokens: z.number().int().nullable().default(null),
  nextAt: isoDateSchema.nullable().default(null),
  lastRunAt: isoDateSchema.nullable().default(null),
  lastStatus: z.string().nullable().default(null),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type Routine = z.infer<typeof RoutineSchema>;

export const RoutineRunSchema = z.object({
  id: idSchema,
  routineId: idSchema,
  scheduledAt: isoDateSchema,
  taskId: idSchema.nullable(),
  status: z.enum(['scheduled', 'started', 'skipped', 'missed', 'completed', 'failed', 'cancelled']),
  reason: z.string().nullable().default(null),
  createdAt: isoDateSchema,
});
export type RoutineRun = z.infer<typeof RoutineRunSchema>;

export const WorktreeSchema = z.object({
  id: idSchema,
  repoId: idSchema,
  taskId: idSchema.nullable(),
  path: z.string(),
  branch: z.string(),
  baseCommit: z.string(),
  status: z.enum(['active', 'dirty', 'cleaned', 'orphaned']),
  createdAt: isoDateSchema,
});
export type Worktree = z.infer<typeof WorktreeSchema>;

export const ArtifactSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  conversationId: idSchema.nullable().default(null),
  taskId: idSchema.nullable().default(null),
  name: z.string(),
  canonicalPath: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  sha256: z.string(),
  provenance: z.string(),
  createdAt: isoDateSchema,
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const SkillInfoSchema = z.object({
  id: idSchema,
  name: z.string(),
  description: z.string(),
  scope: z.enum(['user', 'project', 'staged']),
  sourcePath: z.string(),
  managedByApp: z.boolean(),
  enabledScopes: z.array(z.string()),
  sha256: z.string(),
  files: z.array(z.object({ path: z.string(), size: z.number(), sha256: z.string() })),
  frontmatter: z.record(z.unknown()),
  reviewState: z.enum(['installed', 'staged', 'approved']),
});
export type SkillInfo = z.infer<typeof SkillInfoSchema>;

export const McpTransportSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stdio'), command: z.string().min(1), args: z.array(z.string()).default([]), env: z.record(z.string()).default({}) }),
  z.object({ type: z.literal('http'), url: z.string().url(), headers: z.record(z.string()).default({}) }),
]);
export type McpTransport = z.infer<typeof McpTransportSchema>;

export const McpServerDefSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(100),
  scope: z.enum(['project', 'global']),
  projectId: idSchema.nullable().default(null),
  transport: McpTransportSchema,
  enabled: z.boolean().default(false),
  trusted: z.boolean().default(false),
  lastStatus: z.enum(['never-tested', 'ok', 'failed']).default('never-tested'),
  lastError: z.string().nullable().default(null),
  tools: z.array(z.object({ name: z.string(), description: z.string().optional(), inputSchema: z.record(z.unknown()).optional() })).default([]),
  updatedAt: isoDateSchema,
});
export type McpServerDef = z.infer<typeof McpServerDefSchema>;

export const BrowserTabInfoSchema = z.object({
  id: idSchema,
  profileId: z.string(),
  projectId: idSchema,
  title: z.string(),
  url: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  active: z.boolean(),
  controller: z.enum(['user', 'agent']),
  agentId: z.string().nullable().default(null),
  origin: z.string(),
});
export type BrowserTabInfo = z.infer<typeof BrowserTabInfoSchema>;

export const AuditEventSchema = z.object({
  id: idSchema,
  projectId: idSchema.nullable(),
  agentId: idSchema.nullable(),
  actionClass: z.string(),
  target: z.string(),
  outcome: z.string(),
  metadata: z.record(z.unknown()),
  createdAt: isoDateSchema,
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const EngineStatusSchema = z.object({
  detected: z.boolean(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  arch: z.string().nullable(),
  source: z.enum(['override', 'auto', 'none']),
  healthy: z.boolean(),
  authState: z.enum(['unknown', 'authenticated', 'auth_required', 'checking']),
  authDetail: z.string().nullable(),
  agentInfo: z.record(z.unknown()).nullable(),
  capabilities: z.record(z.unknown()).nullable(),
  protocolVersion: z.number().nullable(),
  availableModels: z.array(z.object({ value: z.string(), name: z.string(), description: z.string().optional() })).default([]),
  availableThinking: z.array(z.object({ value: z.string(), name: z.string() })).default([]),
  availableModes: z.array(z.object({ id: z.string(), name: z.string(), description: z.string().optional() })).default([]),
  authMethods: z.array(z.record(z.unknown())).default([]),
  error: z.string().nullable(),
  officialInstallCommand: z.string(),
  checkedAt: isoDateSchema.nullable(),
});
export type EngineStatus = z.infer<typeof EngineStatusSchema>;

export const AppSettingsSchema = z.object({
  theme: z.enum(['dark', 'light', 'system']).default('system'),
  enginePathOverride: z.string().nullable().default(null),
  concurrencyLimit: z.number().int().min(1).max(8).default(2),
  defaultPermissionMode: z.enum(['default', 'plan']).default('default'),
  backgroundModeEnabled: z.boolean().default(false),
  launchAtLogin: z.boolean().default(false),
  notifyOnApproval: z.boolean().default(true),
  notifyOnTaskComplete: z.boolean().default(true),
  defaultModel: z.string().nullable().default(null),
  defaultThinking: z.string().nullable().default(null),
  sidebarWidth: z.number().int().min(220).max(420).default(272),
  inspectorWidth: z.number().int().min(280).max(560).default(360),
  reducedMotion: z.boolean().default(false),
  onboardingCompleted: z.boolean().default(false),
});
export type AppSettings = z.infer<typeof AppSettingsSchema>;

export const ProviderCapabilitiesSummarySchema = z.object({
  loadSession: z.boolean().default(false),
  resumeSession: z.boolean().default(false),
  closeSession: z.boolean().default(false),
  listSessions: z.boolean().default(false),
  forkSession: z.boolean().default(false),
  additionalDirectories: z.boolean().default(false),
  deleteSession: z.boolean().default(false),
  imagePrompt: z.boolean().default(false),
  embeddedContext: z.boolean().default(false),
  audioPrompt: z.boolean().default(false),
  mcpHttp: z.boolean().default(false),
  mcpSse: z.boolean().default(false),
  mcpStdio: z.boolean().default(true),
  steering: z.boolean().default(false),
  notices: z.boolean().default(false),
  elicitationForm: z.boolean().default(false),
});
export type ProviderCapabilitiesSummary = z.infer<typeof ProviderCapabilitiesSummarySchema>;

export type ProviderEvent =
  | { type: 'text_delta'; text: string; messageId: string | null; turnId: string; externalTurnId: string | null; background?: boolean }
  | { type: 'thought_delta'; text: string; turnId: string; messageId: string | null }
  | { type: 'user_chunk'; text: string; messageId: string | null; replay: boolean }
  | { type: 'tool_call'; toolCallId: string; title: string; kind: string | null; status: string | null; rawInput: unknown; locations: string[]; content: unknown }
  | { type: 'tool_update'; toolCallId: string; title: string | null; status: string | null; rawOutput: unknown; content: unknown; locations: string[] | null }
  | { type: 'plan'; entries: Array<{ content: string; priority: string | null; status: string }> }
  | { type: 'permission_request'; externalKey: string; toolCallId: string | null; toolTitle: string; toolKind: string | null; rawInput: unknown; locations: string[]; options: ApprovalOption[] }
  | { type: 'config_update'; configOptions: SessionConfigOption[] }
  | { type: 'mode_update'; modeId: string }
  | { type: 'commands'; commands: Array<{ name: string; description?: string }> }
  | { type: 'session_info'; info: Record<string, unknown> }
  | { type: 'usage'; usage: Record<string, unknown> }
  | { type: 'unknown_update'; kind: string }
  | { type: 'turn_finished'; turnId: string; stopReason: string; error: { code?: number; message: string; dataCode?: string } | null }
  | { type: 'process_exit'; code: number | null; signal: string | null; expected: boolean };

export interface SessionConfigOption {
  type: string;
  id: string;
  name: string;
  category?: string;
  currentValue?: string | boolean;
  options?: Array<{ value: string; name: string; description?: string } | { group: string; name: string; options: Array<{ value: string; name: string; description?: string }> }>;
}

export interface TerminalOutputEvent {
  terminalId: string;
  sessionId: string;
  kind: 'acp_agent' | 'user_terminal' | 'login';
  title: string;
  data?: string;
  exited?: boolean;
  exitCode?: number | null;
  signal?: string | null;
}

export interface UiStreamEvent {
  seq: number;
  kind:
    | 'message_upsert'
    | 'activity_upsert'
    | 'approval_upsert'
    | 'task_upsert'
    | 'conversation_upsert'
    | 'agent_status'
    | 'engine_status'
    | 'routine_upsert'
    | 'terminal_output'
    | 'browser_event'
    | 'notification'
    | 'run_event'
    | 'cu_event'
    | 'audit_event'
    | 'project_upsert'
    | 'memory_upsert'
    | 'mcp_upsert';
  projectId?: string | null;
  conversationId?: string | null;
  data: unknown;
  createdAt: string;
}

export const AGENT_ROLE_TEMPLATES: Record<AgentRole, { name: string; instructions: string }> = {
  'tech-lead': {
    name: 'Tech Lead',
    instructions:
      'You are the Tech Lead teammate. Clarify scope, break work into concrete bounded tasks, delegate specialist work when delegation tools are available, inspect diffs and test evidence before declaring success, and never push, merge or delete without explicit user approval.',
  },
  backend: {
    name: 'Backend Engineer',
    instructions:
      'You are a Backend Engineer teammate. Work in the assigned repository and worktree. Keep changes minimal, typed and consistent with existing patterns. Run relevant tests and report exact commands, results and files changed.',
  },
  frontend: {
    name: 'Frontend Engineer',
    instructions:
      'You are a Frontend Engineer teammate. Build accessible, responsive UI consistent with the project design system. Verify real behavior with tests and screenshots where possible; never ship placeholder buttons as finished features.',
  },
  qa: {
    name: 'QA Engineer',
    instructions:
      'You are a QA teammate. Write and run focused automated tests, reproduce failures deterministically, verify negative and edge cases, and report exact pass/fail evidence without modifying unrelated code.',
  },
  devops: {
    name: 'DevOps Engineer',
    instructions:
      'You are a DevOps teammate. Inspect build, packaging and CI configuration. Never change credentials, push, merge or deploy without explicit approval. Prefer reproducible local verification and document rollback steps.',
  },
  general: {
    name: 'General Teammate',
    instructions:
      'You are a reliable general teammate. Be precise, state assumptions, respect workspace and permission boundaries, and report verifiable outcomes.',
  },
};

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export * from './ipc.js';
