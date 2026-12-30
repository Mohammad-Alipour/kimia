import { z } from 'zod';
import {
  TaskStatusSchema,
  AgentRoleSchema,
  AgentRuntimeStatusSchema,
  AgentScopeSchema,
  PermissionPolicySchema,
  ProjectPolicySchema,
  RepositorySchema,
  ProjectSchema,
  ToolSettingsSchema,
  AgentSchema,
  ConversationKindSchema,
  ConversationSchema,
  MessageSchema,
  ActivitySchema,
  ApprovalStatusSchema,
  ApprovalOptionSchema,
  ApprovalSchema,
  TaskSchema,
  RunSchema,
  MemoryScopeTypeSchema,
  MemoryEntrySchema,
  RoutineSchema,
  RoutineRunSchema,
  WorktreeSchema,
  ArtifactSchema,
  SkillInfoSchema,
  McpTransportSchema,
  McpServerDefSchema,
  BrowserTabInfoSchema,
  AuditEventSchema,
  EngineStatusSchema,
  AppSettingsSchema,
  AppIconModeSchema,
  ProviderCapabilitiesSummarySchema,
} from './schemas.js';
export * from './schemas.js';

export type ISODate = string;

export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

export type AgentRole = z.infer<typeof AgentRoleSchema>;

export type AgentRuntimeStatus = z.infer<typeof AgentRuntimeStatusSchema>;

export type AgentScope = z.infer<typeof AgentScopeSchema>;

export type PermissionPolicy = z.infer<typeof PermissionPolicySchema>;

export type ProjectPolicy = z.infer<typeof ProjectPolicySchema>;

export type Repository = z.infer<typeof RepositorySchema>;

export type Project = z.infer<typeof ProjectSchema>;

export type ToolSettings = z.infer<typeof ToolSettingsSchema>;

export type Agent = z.infer<typeof AgentSchema>;

export type ConversationKind = z.infer<typeof ConversationKindSchema>;

export type Conversation = z.infer<typeof ConversationSchema>;

export type Message = z.infer<typeof MessageSchema>;

export type Activity = z.infer<typeof ActivitySchema>;

export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export type ApprovalOption = z.infer<typeof ApprovalOptionSchema>;

export type Approval = z.infer<typeof ApprovalSchema>;

export type Task = z.infer<typeof TaskSchema>;

export type Run = z.infer<typeof RunSchema>;

export type MemoryScopeType = z.infer<typeof MemoryScopeTypeSchema>;

export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export type Routine = z.infer<typeof RoutineSchema>;

export type RoutineRun = z.infer<typeof RoutineRunSchema>;

export type Worktree = z.infer<typeof WorktreeSchema>;

export type Artifact = z.infer<typeof ArtifactSchema>;

export type SkillInfo = z.infer<typeof SkillInfoSchema>;

export type McpTransport = z.infer<typeof McpTransportSchema>;

export type McpServerDef = z.infer<typeof McpServerDefSchema>;

export type BrowserTabInfo = z.infer<typeof BrowserTabInfoSchema>;

export type AuditEvent = z.infer<typeof AuditEventSchema>;

export type EngineStatus = z.infer<typeof EngineStatusSchema>;

export type AppSettings = z.infer<typeof AppSettingsSchema>;

export type AppIconMode = z.infer<typeof AppIconModeSchema>;

export type UpdateStatus = 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'preparing' | 'downloaded' | 'installing' | 'error';

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string;
  releasePageUrl: string;
  assetFileName: string | null;
  downloadSizeBytes: number | null;
  percent: number | null;
  bytesPerSecond: number | null;
  transferredBytes: number | null;
  totalBytes: number | null;
  retryAttempt: number;
  lastCheckedAt: string | null;
  lastError: string | null;
  statusMessage: string;
  statusMessageCode?: string | null;
  statusMessageArgs?: Record<string, string | number> | null;
  postInstallNoticeCode?: string | null;
  postInstallNoticeArgs?: Record<string, string | number> | null;
  autoCheck: boolean;
  autoDownload: boolean;
  channel: 'stable' | 'beta';
  platform: string;
  arch: string;
  installMode: 'guided-replace' | 'homebrew-managed' | 'manual-download';
  canGuidedInstall: boolean;
  isHomebrewInstall: boolean;
  snoozedVersion: string | null;
  postInstallNotice: string | null;
}

export * from './update-policy.js';
export * from './update-messages.js';
export * from './release-manifest.js';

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
export * from './plugins.js';

export const MCP_SECRET_MASK = '__KB_SECRET_SET__';
export * from './voice.js';
