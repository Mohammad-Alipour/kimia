import { z } from 'zod';
import { PluginIdSchema } from './plugins.js';
import { MAX_BUDGET_NUSD_RE } from './insights.js';
import { ProviderMethodSchema } from './providers.js';
import { AppIconModeSchema, partialPatchSchema } from './schemas.js';
import {
  AgentRoleSchema,
  AgentScopeSchema,
  AppSettingsSchema,
  ApprovalStatusSchema,
  McpTransportSchema,
  MemoryScopeTypeSchema,
  ProjectPolicySchema,
  TaskStatusSchema,
  ToolSettingsSchema,
} from './schemas.js';

const id = z.string().min(1).max(200);
const optId = id.optional();
const nullableId = id.nullable();

export interface MethodSpec<S extends z.ZodTypeAny = z.ZodTypeAny, R = unknown> {
  req: S;
  res?: R;
}

export const IPC_CONTRACT = {
  // Engine & settings
  engineGetStatus: { req: z.object({}).optional() },
  engineProbe: { req: z.object({ overridePath: z.string().nullable().optional(), force: z.boolean().optional() }) },
  engineSelectBinary: { req: z.object({}).optional() },
  engineStartLogin: { req: z.object({}).optional() },
  engineCancelLogin: { req: z.object({}).optional() },
  engineOpenInstallGuide: { req: z.object({}).optional() },
  settingsGet: { req: z.object({}).optional() },
  settingsUpdate: { req: z.object({ patch: partialPatchSchema(AppSettingsSchema) }) },
  appIconSet: { req: z.object({ mode: AppIconModeSchema }) },
  appIconGetState: { req: z.object({}).optional() },
  updatesGetState: { req: z.object({}).optional() },
  updatesCheck: { req: z.object({ manual: z.boolean().default(true) }).optional() },
  updatesDownload: { req: z.object({}).optional() },
  updatesCancelDownload: { req: z.object({}).optional() },
  updatesRestartAndInstall: { req: z.object({}).optional() },
  updatesOpenManualRelease: { req: z.object({}).optional() },
  updatesSnooze: { req: z.object({}).optional() },
  updatesCopyHomebrewCommand: { req: z.object({}).optional() },
  updatesDismissNotice: { req: z.object({}).optional() },

  // Native macOS speech-to-text (dictation & voice mode)
  trayStatus: { req: z.object({}).optional() },
  voiceGetStatus: { req: z.object({ locale: z.string().max(32).optional() }).optional() },
  voiceStart: { req: z.object({ mode: z.enum(['dictate', 'voice']), locale: z.string().max(32).optional() }) },
  voiceStop: { req: z.object({}).optional() },
  voiceCancel: { req: z.object({}).optional() },

  // Projects & repositories & git
  projectsList: { req: z.object({ includeArchived: z.boolean().optional() }).optional() },
  projectCreate: { req: z.object({ name: z.string().min(1).max(160).optional(), path: z.string().optional(), description: z.string().optional(), rules: z.string().optional(), policy: partialPatchSchema(ProjectPolicySchema).optional() }) },
  projectUpdate: { req: z.object({ projectId: id, patch: z.object({ name: z.string().min(1).max(160).optional(), description: z.string().optional(), rules: z.string().optional(), archived: z.boolean().optional(), policy: partialPatchSchema(ProjectPolicySchema).optional() }) }) },
  projectDelete: { req: z.object({ projectId: id }) },
  repoAdd: { req: z.object({ projectId: id, path: z.string().optional() }) },
  repoRemove: { req: z.object({ repoId: id }) },
  repoInspect: { req: z.object({ repoId: id }) },
  repoDiff: { req: z.object({ repoId: id, cwd: z.string().optional(), baseRef: z.string().optional(), worktreeId: optId }) },
  repoCommit: { req: z.object({ repoId: id, cwd: z.string().optional(), worktreeId: optId, message: z.string().min(1).max(2000), includeAllTracked: z.boolean().default(false), confirmed: z.literal(true) }) },
  repoCreateDraftPr: { req: z.object({ repoId: id, cwd: z.string().optional(), worktreeId: optId, title: z.string().min(1).max(200), body: z.string().default(''), base: z.string().optional(), confirmed: z.literal(true) }) },
  worktreeList: { req: z.object({ repoId: optId, projectId: optId }).optional() },
  worktreeCreate: { req: z.object({ repoId: id, taskId: optId, branch: z.string().min(1).max(120) }) },
  worktreeRemove: { req: z.object({ worktreeId: id, forceDirty: z.boolean().default(false) }) },

  // Agents & conversations
  agentsList: { req: z.object({ projectId: id, includeArchived: z.boolean().optional() }).optional() },
  agentCreate: { req: z.object({ projectId: id, name: z.string().min(1).max(80), role: AgentRoleSchema, instructions: z.string().default(''), modelPref: z.string().nullable().optional(), thinkingPref: z.string().nullable().optional(), modePref: z.string().nullable().optional(), scope: partialPatchSchema(AgentScopeSchema).optional(), toolSettings: partialPatchSchema(ToolSettingsSchema).optional(), avatarSeed: z.string().optional() }) },
  agentGenerateDraft: { req: z.object({ projectId: id, description: z.string().min(3).max(4000) }) },
  agentUpdate: { req: z.object({ agentId: id, patch: z.object({ name: z.string().min(1).max(80).optional(), role: AgentRoleSchema.optional(), instructions: z.string().optional(), avatarSeed: z.string().optional(), modelPref: z.string().nullable().optional(), thinkingPref: z.string().nullable().optional(), modePref: z.string().nullable().optional(), pinned: z.boolean().optional(), archived: z.boolean().optional(), scope: partialPatchSchema(AgentScopeSchema).optional(), toolSettings: partialPatchSchema(ToolSettingsSchema).optional() }) }) },
  agentDelete: { req: z.object({ agentId: id, deleteProviderSessions: z.boolean().default(false) }) },

  conversationsList: { req: z.object({ projectId: id, includeArchived: z.boolean().optional() }) },
  conversationCreate: { req: z.object({ projectId: id, kind: z.enum(['direct', 'group']), agentIds: z.array(id).min(1), title: z.string().min(1).max(200).optional() }) },
  conversationUpdate: { req: z.object({ conversationId: id, patch: z.object({ title: z.string().min(1).max(200).optional(), pinned: z.boolean().optional(), archived: z.boolean().optional() }) }) },
  conversationDelete: { req: z.object({ conversationId: id, deleteProviderSession: z.boolean().default(false) }) },
  conversationExportMarkdown: { req: z.object({ conversationId: id }) },
  messagesGet: { req: z.object({ conversationId: id, beforeCreatedAt: z.string().optional(), limit: z.number().int().min(1).max(500).default(120) }) },
  conversationPreviewsList: { req: z.object({ projectId: id, limit: z.number().int().min(1).max(2000).default(1000) }) },
  activitiesGet: { req: z.object({ conversationId: id, limit: z.number().int().min(1).max(500).default(200) }) },
  conversationSend: { req: z.object({ conversationId: id, text: z.string().max(100000), mentions: z.array(id).default([]), clientRequestId: z.string().min(1).max(100), attachmentIds: z.array(id).default([]), asTask: z.boolean().default(false) }) },
  conversationCancel: { req: z.object({ conversationId: id, agentId: optId }) },
  conversationSteer: { req: z.object({ conversationId: id, text: z.string().min(1).max(50000), agentId: optId }) },
  conversationSetOption: { req: z.object({ conversationId: id, agentId: optId, configId: z.string().min(1), value: z.string() }) },
  conversationSetMode: { req: z.object({ conversationId: id, agentId: optId, modeId: z.string().min(1) }) },
  conversationRecoverSession: { req: z.object({ conversationId: id, agentId: optId, mode: z.enum(['resume', 'new']) }) },
  sessionConfigSnapshot: { req: z.object({ conversationId: id }) },
  groupDelegationRun: { req: z.object({ conversationId: id, coordinatorAgentId: id, brief: z.string().min(1), specialistAgentIds: z.array(id).min(1), parallel: z.boolean().default(true) }) },

  // Approvals & security
  approvalsList: { req: z.object({ projectId: optId, status: ApprovalStatusSchema.optional(), limit: z.number().int().optional() }).optional() },
  approvalDecide: { req: z.object({ approvalId: id, optionId: z.string().optional(), data: z.record(z.string(), z.unknown()).optional(), digest: z.string().min(16) }) },
  securityEmergencyStop: { req: z.object({ reason: z.string().default('User emergency stop') }).optional() },
  securityResumeAfterStop: { req: z.object({}).optional() },
  auditList: { req: z.object({ projectId: optId, limit: z.number().int().min(1).max(500).default(200) }).optional() },
  securityGetState: { req: z.object({}).optional() },

  // Tasks & jobs
  tasksList: { req: z.object({ projectId: optId, status: z.array(TaskStatusSchema).optional(), agentId: optId }).optional() },
  taskDetail: { req: z.object({ taskId: id }) },
  taskCreate: { req: z.object({ projectId: id, agentId: id, brief: z.string().min(1).max(50000), priority: z.number().int().min(0).max(100).default(50), repoId: nullableId.optional(), dependsOnIds: z.array(id).default([]), useWorktree: z.boolean().default(false), parentId: nullableId.optional(), conversationId: nullableId.optional(), attachmentIds: z.array(id).max(20).default([]) }) },
  taskCancel: { req: z.object({ taskId: id }) },
  taskRetry: { req: z.object({ taskId: id, confirmed: z.literal(true) }) },
  taskAcceptReview: { req: z.object({ taskId: id }) },
  taskSetDependencies: { req: z.object({ taskId: id, dependsOnIds: z.array(id) }) },

  // Memory
  memoryList: { req: z.object({ projectId: id, ownerType: MemoryScopeTypeSchema.optional(), state: z.enum(['candidate', 'confirmed', 'rejected']).optional(), query: z.string().optional() }) },
  memoryCreate: { req: z.object({ projectId: id, ownerType: MemoryScopeTypeSchema, ownerId: id, body: z.string().min(1).max(8000), title: z.string().max(200).default(''), visibility: z.enum(['private', 'project', 'user']).default('private'), state: z.enum(['candidate', 'confirmed']).default('confirmed') }) },
  memoryUpdate: { req: z.object({ memoryId: id, body: z.string().min(1).max(8000), title: z.string().max(200).optional() }) },
  memorySetState: { req: z.object({ memoryId: id, state: z.enum(['candidate', 'confirmed', 'rejected']) }) },
  memoryDelete: { req: z.object({ memoryId: id }) },

  // Routines
  routinesList: { req: z.object({ projectId: optId }).optional() },
  routinePreview: { req: z.object({ cron: z.string().min(1), timezone: z.string().min(1), count: z.number().int().min(1).max(10).default(5) }) },
  routineCreate: { req: z.object({ projectId: id, agentId: id, name: z.string().min(1).max(160), prompt: z.string().min(1).max(20000), cron: z.string().min(1), timezone: z.string().min(1), missedPolicy: z.enum(['skip', 'catch_up_once']).default('skip'), cooldownMinutes: z.number().int().min(0).default(5), maxRunMinutes: z.number().int().min(1).max(240).default(30), enabled: z.boolean().default(false) }) },
  routineUpdate: { req: z.object({ routineId: id, patch: z.object({ name: z.string().min(1).max(160).optional(), prompt: z.string().min(1).max(20000).optional(), cron: z.string().optional(), timezone: z.string().optional(), missedPolicy: z.enum(['skip', 'catch_up_once']).optional(), cooldownMinutes: z.number().int().min(0).optional(), maxRunMinutes: z.number().int().min(1).max(240).optional(), enabled: z.boolean().optional() }) }) },
  routineDelete: { req: z.object({ routineId: id }) },
  routineRunNow: { req: z.object({ routineId: id }) },
  routineRunsList: { req: z.object({ routineId: optId, limit: z.number().int().default(50) }).optional() },

  // Skills & MCP
  skillsList: { req: z.object({ projectId: optId }).optional() },
  skillImport: { req: z.object({}).optional() },
  skillReadFile: { req: z.object({ skillId: id, relativePath: z.string().min(1).max(500), projectId: optId }) },
  skillApprove: { req: z.object({ skillId: id }) },
  skillSetEnabled: { req: z.object({ skillId: id, scope: z.enum(['project', 'user']), projectId: optId, enabled: z.boolean() }) },
  skillDeleteStaged: { req: z.object({ skillId: id }) },
  skillWriteCustom: { req: z.object({ name: z.string().min(1).max(80), description: z.string().min(1).max(500), body: z.string().min(1).max(50000), approve: z.boolean().default(false) }) },
  skillReplayWorkflow: { req: z.object({ skillId: id, tabId: id, confirmed: z.literal(true) }) },

  mcpList: { req: z.object({ projectId: optId }).optional() },
  mcpUpsert: { req: z.object({ id: optId, name: z.string().min(1).max(100), scope: z.enum(['project', 'global']), projectId: nullableId.default(null), transport: McpTransportSchema }) },
  mcpDelete: { req: z.object({ mcpId: id }) },
  mcpTest: { req: z.object({ mcpId: id }) },
  mcpSetEnabled: { req: z.object({ mcpId: id, enabled: z.boolean(), trustConfirmed: z.boolean().default(false) }) },

  // Kimi Code plugins (official local Kimi server API; writes require explicit confirmation)
  pluginsMarketplace: { req: z.object({ refresh: z.boolean().default(false) }).optional() },
  pluginsInstalled: { req: z.object({}).optional() },
  pluginGetInfo: { req: z.object({ id: PluginIdSchema }) },
  pluginPreview: { req: z.object({ id: PluginIdSchema }) },
  pluginInstall: {
    req: z
      .object({
        source: z.string().min(1).max(2048).optional(),
        marketplaceId: PluginIdSchema.optional(),
        confirmed: z.literal(true),
      })
      .refine((v) => Boolean(v.source?.trim() || v.marketplaceId), { message: 'source or marketplaceId is required' }),
  },
  pluginSetEnabled: { req: z.object({ id: PluginIdSchema, enabled: z.boolean() }) },
  pluginRemove: { req: z.object({ id: PluginIdSchema, confirmed: z.literal(true) }) },
  pluginIcon: { req: z.object({ pluginId: z.string().min(1).max(120).optional(), iconUrl: z.string().max(2048).refine((u) => u.startsWith('https://'), 'iconUrl must be https').optional() }) },

  // Kimia v0.7.0 Universal Plugins (independent of Kimi Code CLI)
  universalPluginsCatalog: { req: z.object({ query: z.string().max(200).optional(), category: z.string().max(60).optional() }).optional() },
  universalPluginsInstalled: { req: z.object({}).optional() },
  universalPluginGet: { req: z.object({ id: PluginIdSchema }) },
  universalPluginInstall: {
    req: z.object({
      id: PluginIdSchema,
      confirmed: z.literal(true),
      config: z.record(z.string(), z.unknown()).optional(),
      secrets: z.record(z.string(), z.string()).optional(),
    }),
  },
  universalPluginConfigure: {
    req: z.object({
      id: PluginIdSchema,
      config: z.record(z.string(), z.unknown()).default({}),
      secrets: z.record(z.string(), z.string()).optional(),
      allowedAgentIds: z.array(z.string()).nullable().optional(),
      allowedProjectIds: z.array(z.string()).nullable().optional(),
    }),
  },
  universalPluginSetEnabled: { req: z.object({ id: PluginIdSchema, enabled: z.boolean() }) },
  universalPluginTestConnection: { req: z.object({ id: PluginIdSchema }) },
  universalPluginDisconnect: { req: z.object({ id: PluginIdSchema, confirmed: z.literal(true) }) },
  universalPluginUpdate: { req: z.object({ id: PluginIdSchema, confirmed: z.literal(true) }) },
  universalPluginUninstall: { req: z.object({ id: PluginIdSchema, confirmed: z.literal(true) }) },
  universalPluginImportLocal: {
    req: z.object({
      manifestPath: z.string().min(1).max(2048),
      confirmed: z.literal(true),
    }),
  },

  // Browser
  browserTabsList: { req: z.object({ projectId: optId }).optional() },
  browserTabOpen: { req: z.object({ projectId: id, url: z.string().default('about:blank'), profileId: z.string().optional(), activate: z.boolean().default(true) }) },
  browserTabClose: { req: z.object({ tabId: id }) },
  browserTabActivate: { req: z.object({ tabId: nullableId }) },
  browserNavigate: { req: z.object({ tabId: id, url: z.string().min(1) }) },
  browserHistoryNav: { req: z.object({ tabId: id, direction: z.enum(['back', 'forward', 'reload']) }) },
  browserSetBounds: { req: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number(), visible: z.boolean() }) },
  browserTakeOver: { req: z.object({ tabId: id }) },
  browserReleaseLease: { req: z.object({ tabId: id, agentId: optId }) },
  browserSnapshot: { req: z.object({ tabId: id, maxChars: z.number().int().min(500).max(50000).default(12000) }) },
  browserScreenshot: { req: z.object({ tabId: id }) },
  browserProfilesList: { req: z.object({}).optional() },
  browserProfileClear: { req: z.object({ profileId: z.string(), confirmed: z.literal(true) }) },
  browserHistoryList: { req: z.object({ projectId: optId, limit: z.number().int().default(100) }).optional() },
  browserWorkflowStart: { req: z.object({ tabId: id }) },
  browserWorkflowStop: { req: z.object({ tabId: id }) },
  browserDownloadPath: { req: z.object({}).optional() },

  // Terminal
  terminalList: { req: z.object({ projectId: optId }).optional() },
  terminalCreate: { req: z.object({ projectId: id, cwd: z.string().optional(), repoId: optId, cols: z.number().int().optional(), rows: z.number().int().optional() }) },
  terminalWrite: { req: z.object({ terminalId: id, data: z.string().max(20000) }) },
  terminalResize: { req: z.object({ terminalId: id, cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }) },
  terminalKill: { req: z.object({ terminalId: id }) },

  // Files & artifacts
  attachmentsPick: { req: z.object({ projectId: id, conversationId: optId }) },
  artifactList: { req: z.object({ projectId: optId, conversationId: optId, taskId: optId }).optional() },
  artifactPreview: { req: z.object({ artifactId: id, projectId: id.optional() }) },
  artifactExport: { req: z.object({ artifactId: id, projectId: id.optional() }) },
  artifactDelete: { req: z.object({ artifactId: id, projectId: id.optional() }) },
  workspaceFilesList: { req: z.object({ projectId: id, relativePath: z.string().default('.') }) },
  workspaceFileRead: { req: z.object({ projectId: id, relativePath: z.string().min(1) }) },

  // Computer Use (opt-in, off by default)
  cuStatus: { req: z.object({}).optional() },
  cuRequestAccess: { req: z.object({ kind: z.enum(['accessibility', 'screen']) }) },
  cuOpenPrivacySettings: { req: z.object({ kind: z.enum(['accessibility', 'screen']) }) },
  cuStartLease: { req: z.object({ projectId: id, targetName: z.string().min(1), maxMinutes: z.number().int().min(1).max(30).default(10), confirmed: z.literal(true) }) },
  cuStopLease: { req: z.object({}).optional() },
  cuStep: { req: z.object({ action: z.enum(['screenshot', 'move', 'click', 'type', 'key']), x: z.number().optional(), y: z.number().optional(), text: z.string().max(2000).optional(), button: z.enum(['left', 'right']).optional(), key: z.string().max(30).optional() }) },

  // Diagnostics, backup, lifecycle
  appGetState: { req: z.object({}).optional() },
  appRequestQuit: { req: z.object({ mode: z.enum(['background', 'quit_stop', 'cancel']) }) },
  appExportDiagnostics: { req: z.object({ includeConversationTitles: z.boolean().default(false) }).optional() },
  appCreateBackup: { req: z.object({ customDir: z.string().optional(), useDefaultLocation: z.boolean().optional(), canceled: z.boolean().optional() }).optional() },
  appListBackups: { req: z.object({}).optional() },
  appDryRunRestore: { req: z.object({ backupPath: z.string().min(1) }) },
  appRestoreBackup: { req: z.object({ backupPath: z.string().min(1), confirmed: z.literal(true) }) },
  appRevealPath: { req: z.object({ path: z.string().min(1) }) },
  attachmentsImportPaths: { req: z.object({ projectId: id, conversationId: optId, paths: z.array(z.string().min(1)).min(1).max(20) }) },
  attachmentsImportData: { req: z.object({ projectId: id, conversationId: optId, name: z.string().min(1).max(120), dataBase64: z.string().min(1).max(20_000_000) }) },
  openExternalUrl: { req: z.object({ url: z.string().url().max(2048) }) },

  // Universal AI Providers & Multi-Engine Connectivity
  providersCatalog: { req: z.object({}).optional() },
  providersScanLocal: { req: z.object({ force: z.boolean().default(true) }).optional() },
  providersListConnections: { req: z.object({}).optional() },
  providersCreateConnection: {
    req: z.object({
      providerId: id,
      method: ProviderMethodSchema.optional(),
      methodOptionId: id.optional(),
      label: z.string().min(1).max(120).optional(),
      accountLabel: z.string().min(1).max(120).optional(),
      baseUrl: z.string().max(500).optional(),
      binaryPath: z.string().max(500).optional(),
      apiKey: z.string().max(1000).optional(),
      defaultModel: z.string().max(200).optional(),
      customModelsText: z.string().max(2000).optional(),
      executionMode: z.enum(['agent', 'chat-only']).optional(),
    }),
  },
  providersUpdateConnection: {
    req: z.object({
      connectionId: id,
      patch: z.object({
        label: z.string().min(1).max(120).optional(),
        accountLabel: z.string().min(1).max(120).optional(),
        baseUrl: z.string().max(500).optional(),
        binaryPath: z.string().max(500).optional(),
        apiKey: z.string().max(1000).optional(),
        defaultModel: z.string().max(200).nullable().optional(),
        customModelsText: z.string().max(2000).optional(),
        executionMode: z.enum(['agent', 'chat-only']).optional(),
      }),
    }),
  },
  providersDeleteConnection: { req: z.object({ connectionId: id, confirmed: z.literal(true), replacementConnectionId: id.nullable().optional() }) },
  providersTestConnection: { req: z.object({ connectionId: id }) },
  providersFetchModels: { req: z.object({ connectionId: id }) },
  providersOpenRouterFreeModels: { req: z.object({}).optional() },
  providersStartLogin: { req: z.object({ connectionId: id }) },
  providersCancelLogin: { req: z.object({ connectionId: id }) },
  providersAcpAuthenticate: { req: z.object({ connectionId: id, methodId: z.string().max(120).optional() }) },
  providersReconnect: { req: z.object({ connectionId: id }) },
  providersLiveTest: { req: z.object({ connectionId: id, confirmedCost: z.boolean().default(false) }) },
  providersConnectionUsage: { req: z.object({ connectionId: id }) },
  agentsGetEngineAssignments: { req: z.object({ projectId: optId }).optional() },
  agentsSetEngineAssignment: {
    req: z.object({
      agentId: id,
      connectionId: z.string().min(1).max(200),
      model: z.string().max(200).nullable().optional(),
      contextConfirmed: z.boolean().default(false),
      contextMode: z.enum(['fresh', 'with-history']).default('fresh'),
    }),
  },

  // AI Insights & Model Intelligence (v0.6.0)
  insightsOverview: { req: z.object({}).optional() },
  insightsUsageAnalytics: {
    req: z.object({
      preset: z.enum(['today', 'last_7_days', 'last_30_days', 'this_week', 'this_month', 'custom']).default('last_30_days'),
      fromIso: z.string().optional(),
      toIso: z.string().optional(),
      providerId: z.string().optional(),
      connectionId: z.string().optional(),
      modelId: z.string().optional(),
      agentId: z.string().optional(),
      projectId: z.string().optional(),
      sessionId: z.string().optional(),
      conversationId: z.string().optional(),
    }).optional(),
  },
  insightsUsageAttempts: {
    req: z.object({
      preset: z.enum(['today', 'last_7_days', 'last_30_days', 'this_week', 'this_month', 'custom']).default('last_30_days'),
      fromIso: z.string().optional(),
      toIso: z.string().optional(),
      providerId: z.string().optional(),
      connectionId: z.string().optional(),
      modelId: z.string().optional(),
      agentId: z.string().optional(),
      projectId: z.string().optional(),
      sessionId: z.string().optional(),
      conversationId: z.string().optional(),
      limit: z.number().int().min(1).max(1000).optional(),
    }).optional(),
  },
  insightsExportUsage: {
    req: z.object({
      preset: z.enum(['today', 'last_7_days', 'last_30_days', 'this_week', 'this_month', 'custom']).default('last_30_days'),
      format: z.enum(['csv', 'json']),
      providerId: z.string().optional(),
      agentId: z.string().optional(),
      projectId: z.string().optional(),
    }),
  },
  insightsCancelUsageExport: { req: z.object({}).optional() },
  insightsDeleteUsage: { req: z.object({ beforeIso: z.string().optional(), confirmed: z.literal(true) }) },
  insightsCapabilityMatrix: { req: z.object({}).optional() },
  insightsAccountsAndLimits: { req: z.object({}).optional() },
  insightsModelCatalog: { req: z.object({}).optional() },
  insightsPricingList: { req: z.object({ providerId: z.string().optional() }).optional() },
  insightsSyncOpenRouterPricing: { req: z.object({}).optional() },
  insightsBudgetsList: { req: z.object({}).optional() },
  insightsBudgetUpsert: {
    req: z.object({
      id: optId,
      name: z.string().min(1).max(120),
      scopeType: z.enum(['global', 'agent', 'project']),
      scopeId: z.string().nullable().optional(),
      period: z.enum(['daily', 'weekly', 'monthly']),
      limitNusd: z.string().min(1).max(40),
      warningThresholdPct: z.number().int().min(1).max(100).default(80),
      hardLimit: z.boolean().default(false),
      enabled: z.boolean().default(true),
      currency: z.string().max(10).default('USD'),
    }),
  },
  insightsBudgetDelete: { req: z.object({ id: id }) },
  insightsExternalBenchmarks: { req: z.object({}).optional() },
  insightsBenchmarkLabCases: { req: z.object({}).optional() },
  insightsBenchmarkRunsList: { req: z.object({}).optional() },
  insightsBenchmarkEstimate: {
    req: z.object({
      name: z.string().max(120).optional(),
      targets: z.array(z.object({ connectionId: z.string().min(1), providerId: z.string().min(1), modelId: z.string().min(1) })).min(1),
      categories: z.array(z.string().min(1)).min(1),
      trials: z.number().int().min(1).max(5).default(1),
      maxBudgetNusd: z.string().regex(MAX_BUDGET_NUSD_RE, 'maxBudgetNusd must be a positive integer nanodollar string or null').nullable().optional(),
      maxRequests: z.number().int().min(1).max(500).default(100),
      maxTotalTokens: z.number().int().min(100).max(5_000_000).default(500_000),
      timeoutMs: z.number().int().min(5_000).max(300_000).default(60_000),
      concurrency: z.number().int().min(1).max(4).default(1),
      temperature: z.number().min(0).max(2).nullable().optional(),
      reasoningEffort: z.string().nullable().optional(),
      judgeConnectionId: z.string().nullable().optional(),
      judgeModelId: z.string().nullable().optional(),
      confirmedCost: z.boolean().default(false),
    }),
  },
  insightsRecommendModels: {
    req: z.object({
      taskType: z.enum(['coding', 'complex_implementation', 'code_review', 'research', 'writing', 'translation', 'data_analysis', 'reasoning', 'everyday_chat', 'creative_work', 'autonomous_agent_tasks']),
      priority: z.enum(['best_quality', 'lowest_cost', 'fastest_response', 'best_value', 'balanced', 'free_or_subscription']).default('best_value'),
      weights: z.object({ quality: z.number().min(0).max(10), speed: z.number().min(0).max(10), cost: z.number().min(0).max(10), reliability: z.number().min(0).max(10) }).optional(),
      onlyConnected: z.boolean().default(true),
      requireTools: z.boolean().default(false),
      requireVision: z.boolean().default(false),
    }),
  },
  insightsRefreshAccountQuota: { req: z.object({ connectionId: id }) },
  insightsImportExternalBenchmarks: {
    req: z.object({
      results: z.array(z.object({
        id: z.string().min(1).max(200),
        sourceId: z.string().min(1).max(100),
        benchmarkName: z.string().min(1).max(120),
        benchmarkVersion: z.string().max(80).nullable().optional(),
        providerId: z.string().max(80).nullable().optional(),
        modelVersion: z.string().min(1).max(160),
        score: z.number(),
        scoreUnit: z.string().max(20).default('%'),
        evaluationDate: z.string().max(40).nullable().optional(),
        evaluationConfig: z.string().max(400).nullable().optional(),
        sourceUrl: z.string().url().max(500),
        lastUpdated: z.string().min(1).max(40),
        verificationStatus: z.enum(['independent_verified', 'self_reported', 'community_leaderboard', 'link_only', 'stale']),
      })).min(1).max(500),
    }),
  },
  insightsDeleteExternalBenchmark: { req: z.object({ id: id }) },
  insightsBenchmarkRunCancel: { req: z.object({ runId: id }) },
  insightsBenchmarkRunDetails: { req: z.object({ runId: id }) },
  insightsBenchmarkHumanReview: {
    req: z.object({
      caseResultId: id,
      passed: z.boolean(),
      score: z.number().min(0).max(100),
      note: z.string().max(400).optional(),
    }),
  },
  insightsBenchmarkStart: {
    req: z.object({
      name: z.string().max(120).optional(),
      targets: z.array(z.object({ connectionId: z.string().min(1), providerId: z.string().min(1), modelId: z.string().min(1) })).min(1),
      categories: z.array(z.string().min(1)).min(1),
      trials: z.number().int().min(1).max(5).default(1),
      maxBudgetNusd: z.string().regex(MAX_BUDGET_NUSD_RE, 'maxBudgetNusd must be a positive integer nanodollar string or null').nullable().optional(),
      maxRequests: z.number().int().min(1).max(500).default(100),
      maxTotalTokens: z.number().int().min(100).max(5_000_000).default(500_000),
      timeoutMs: z.number().int().min(5_000).max(300_000).default(60_000),
      concurrency: z.number().int().min(1).max(4).default(1),
      temperature: z.number().min(0).max(2).nullable().optional(),
      reasoningEffort: z.string().nullable().optional(),
      judgeConnectionId: z.string().nullable().optional(),
      judgeModelId: z.string().nullable().optional(),
      confirmedCost: z.boolean().default(false),
    }),
  },
} as const satisfies Record<string, MethodSpec>;

export type IpcChannelName = keyof typeof IPC_CONTRACT;

export type StreamSubscription = () => void;
