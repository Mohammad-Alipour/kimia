import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { ContentBlock } from '@agentclientprotocol/sdk';
import {
  AGENT_ROLE_TEMPLATES,
  AgentRoleSchema,
  AgentScopeSchema,
  AppError,
  ProjectPolicySchema,
  ToolSettingsSchema,
  type Agent,
  type AgentRole,
  type AppSettings,
  type ApprovalStatus,
  type Artifact,
  type McpTransport,
  type ProjectPolicy,
  type Task,
  type TaskStatus,
} from '@kimi-bot/protocol';
import { AppDatabase, newId, nowIso, RepositoryStore } from '@kimi-bot/storage';
import {
  ComputerUseBridge,
  SkillsManager,
  assertWithinScope,
  canonicalExisting,
  commitInDir,
  createGitWorktree,
  findProjectRoot,
  getRepoDiff,
  canonicalTarget,
  hashFileSha256Sync,
  isPathInside,
  inspectGitRepo,
  listBranches,
  listRegisteredWorktreePaths,
  runGit,
  pushAndCreateDraftPr,
  removeGitWorktree,
  resolveRelativeInRoot,
  testMcpConnection,
} from '@kimi-bot/tools';
import { TurnEngine } from './turn-engine.js';
import { UniversalProviderManager } from './providers/manager.js';
import { UniversalTurnRunner } from './providers/executors.js';
import { InsightsService } from './insights/service.js';
import { extractUsageFromRawPayload } from './insights/usage-ledger.js';
import { UniversalPluginManager } from './plugins/manager.js';
import { assertTaskTransition, parseMentions, wouldCreateDependencyCycle } from './policy.js';
import { GatewayBridgeServer, type GatewayIdentity } from './gateway.js';
import { RoutineScheduler, nextCronAfter, previewCronRuns, validateCronAndTimezone } from './routines.js';
import type { SecretCipher } from './secrets.js';
import {
  collectPlaintextSecrets,
  extractSecretRefs,
  findPlaintextMcpSecrets,
  publicMcpServer,
  redactSecretsInText,
  resolveMcpTransportSecrets,
  sealMcpTransportForStorage,
} from './mcp-secrets.js';
import {
  createBackupFile,
  dryRunRestore,
  BACKUP_COVERAGE_NOTE,
  exportSanitizedDiagnostics,
  listBackupFiles,
  recoverInterruptedRestore,
  restoreBackupFile,
} from './diagnostics.js';

export interface BrowserBridge {
  agentToolCall(
    identity: { agentId: string; projectId: string },
    tool: string,
    args: Record<string, unknown>,
    requestApproval: (info: { title: string; description: string; argumentsSummary: string; scope: string }) => Promise<boolean>,
  ): Promise<{ text: string; isError?: boolean }>;
  replayWorkflow(tabId: string, steps: Array<Record<string, unknown>>): Promise<{ ok: boolean; log: string[] }>;
  stopAllAgentLeases?(): void;
}

const TERMINALISH_STATUSES: readonly TaskStatus[] = ['NEEDS_REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED', 'RATE_LIMITED'];

interface TaskCreateInternalInput {
  projectId: string;
  agentId: string;
  brief: string;
  priority: number;
  repoId?: string | null;
  dependsOnIds: string[];
  useWorktree: boolean;
  parentId?: string | null;
  conversationId?: string | null;
  clientRequestId?: string | null;
  depth?: number;
  attachmentIds?: string[];
  routineOccurrence?: { routineId: string; scheduledAt: string };
}

export class Orchestrator {
  readonly db: AppDatabase;
  readonly store: RepositoryStore;
  readonly turnEngine: TurnEngine;
  readonly providers: UniversalProviderManager;
  readonly insights: InsightsService;
  readonly universalPlugins: UniversalPluginManager;
  readonly gateway: GatewayBridgeServer;
  readonly skills: SkillsManager;
  readonly routines: RoutineScheduler;
  readonly cu: ComputerUseBridge;
  private readonly secretCipher?: SecretCipher;

  readonly appDataDir: string;
  readonly appVersion: string;
  private browserBridge: BrowserBridge | null = null;
  private notifyListener: ((input: { title: string; body: string; kind: 'approval' | 'complete' | 'auth' }) => void) | null = null;
  private taskOriginConversation = new Map<string, string>();
  private fanoutCounts = new Map<string, number>();
  private routineDeadlines = new Map<string, { timer: NodeJS.Timeout; routineId: string; startedAtMs: number; maxRunMinutes: number }>();
  private readonly mcpTestGenerations = new Map<string, number>();
  private emergencyStopInFlight: Promise<ReturnType<Orchestrator['securityGetState']> & { cleanupErrors: string[] }> | null = null;
  private readonly taskCreationInFlight = new Map<string, Promise<Task>>();
  private closed = false;
  private restoreInProgress = false;
  private restoreClosedForRelaunch = false;
  private preRestoreAppState: {
    version: string; appDataDir: string; backgroundModeEnabled: boolean; launchAtLogin: boolean;
    activeRuns: number; activeJobSummaries: ReturnType<TurnEngine['activeJobSummaries']>; queuedJobs: number; openingJobs: number;
    pendingApprovals: number; emergencyStopped: boolean; latestSeq: number; schemaVersion: number; sleepDisclosure: string;
  } | null = null;

  constructor(opts: {
    appDataDir: string;
    appVersion: string;
    gatewayScriptPath: string;
    ptyHelperPath: string | null;
    cuHelperPath: string;
    dbFilePath?: string;
    secretCipher?: SecretCipher;
  }) {
    this.appDataDir = opts.appDataDir;
    this.secretCipher = opts.secretCipher;
    this.appVersion = opts.appVersion;
    fs.mkdirSync(this.appDataDir, { recursive: true, mode: 0o700 });
    const resolvedDbFile = opts.dbFilePath ?? path.join(this.appDataDir, 'kimi-bot.sqlite');
    if (resolvedDbFile !== ':memory:') recoverInterruptedRestore(this.appDataDir, resolvedDbFile);
    this.db = new AppDatabase(resolvedDbFile);
    this.store = new RepositoryStore(this.db);

    // Reconcile crash state before accepting new runs: never silently re-run uncertain side-effecting tasks.
    this.store.reconcileInterruptedOnStartup();
    this.store.reconcileInterruptedTaskPreparations();
    this.store.reconcileInterruptedRoutineClaims();

    this.skills = new SkillsManager(this.appDataDir);
    this.cu = new ComputerUseBridge(opts.cuHelperPath);
    this.cu.setEmergencyStopProvider(() => Boolean(this.store.getKv('security.emergencyStopped', false)));

    this.gateway = new GatewayBridgeServer(path.join(this.appDataDir, 'run'));
    this.gateway.onToolCall((identity, toolName, args) => this.executeGatewayTool(identity, toolName, args));
    this.gateway.setToolAuthorizer((identity, toolName) => {
      if (this.closed) return { ok: false, reason: 'Gateway is shutting down.' };
      if (this.store.getKv('security.emergencyStopped', false)) return { ok: false, reason: 'Emergency Stop is active; teammate gateway tools are disabled.' };
      const agent = this.store.getAgent(identity.agentId);
      if (!agent || agent.archivedAt || agent.projectId !== identity.projectId) {
        return { ok: false, reason: 'Agent scope is revoked, archived or belongs to another project.' };
      }
      const project = this.store.getProject(identity.projectId);
      if (!project || project.archivedAt) return { ok: false, reason: 'Project is archived or deleted.' };
      const row = this.store.getEngineSessionById(identity.engineSessionKey);
      if (row && (String(row.agent_id) !== identity.agentId || String(row.project_id) !== identity.projectId)) {
        return { ok: false, reason: 'Gateway token session binding mismatch.' };
      }
      if (!identity.enabledTools.includes(toolName) || !this.enabledGatewayToolsForAgent(agent).includes(toolName)) {
        return { ok: false, reason: `Tool '${toolName}' is disabled in this agent's current or session scope.` };
      }
      return { ok: true };
    });

    this.turnEngine = new TurnEngine(this.store, this.appDataDir, opts.gatewayScriptPath, opts.ptyHelperPath, {
      isEmergencyStopped: () => Boolean(this.store.getKv('security.emergencyStopped', false)),
      buildGatewayConfig: (sessionInfo) => {
        const agent = this.store.getAgent(sessionInfo.agentId)!;
        const enabledToolNames = this.enabledGatewayToolsForAgent(agent);
        const reg = this.gateway.registerSession({
          engineSessionKey: sessionInfo.sessionKey,
          projectId: sessionInfo.projectId,
          agentId: sessionInfo.agentId,
          conversationId: sessionInfo.conversationId,
          taskId: sessionInfo.taskId,
          rootTaskId: sessionInfo.rootTaskId,
          depth: sessionInfo.depth,
          maxFanOut: agent.scope.maxFanOut,
          scope: {
            allowDelegation: agent.scope.allowDelegation,
            allowBrowser: agent.scope.allowBrowser,
            allowMemoryWrite: agent.scope.allowMemoryWrite,
            maxDelegationDepth: agent.scope.maxDelegationDepth,
            maxFanOut: agent.scope.maxFanOut,
          },
          enabledTools: enabledToolNames,
        });
        const script = this.resolveGatewayScript(opts.gatewayScriptPath);
        return {
          spec: {
            name: 'kimi-bot-teammate-gateway',
            command: process.execPath,
            args: [script],
            env: {
              ELECTRON_RUN_AS_NODE: '1',
              KB_GATEWAY_SOCKET: this.gateway.socketPath,
              KB_SESSION_TOKEN: reg.token,
              KB_GATEWAY_TOOLS: enabledToolNames.join(','),
            },
          },
          enabledToolNames,
          revoke: reg.revoke,
        };
      },
      onTaskSettled: (taskId, outcome) => this.handleTaskSettled(taskId, outcome),
      onEngineStatusChanged: () => undefined,
      onNotify: (input) => this.notifyListener?.(input),
      resolveMcpTransport: (transport) => resolveMcpTransportSecrets(transport, this.store, this.secretCipher),
      onAudit: (input) => {
        const ev = this.store.addAudit(input);
        this.turnEngine.emitStream({ kind: 'audit_event', projectId: ev.projectId, data: ev });
      },
    });

    this.providers = new UniversalProviderManager(this.store, this.appDataDir, this.secretCipher, this.turnEngine.terminals, {
      getBuiltinKimiStatus: () => this.turnEngine.engineStatus,
      getPtyHelperPath: () => opts.ptyHelperPath,
      emitStream: (ev) => this.turnEngine.emitStream(ev as Omit<Parameters<TurnEngine['emitStream']>[0], 'seq' | 'createdAt'>),
      onExternalSessionsCloseForConnection: (id) => { void this.turnEngine.closeExternalSessionsForConnection(id); },
    });
    this.insights = new InsightsService(this.db.db, {
      getConnection: (connectionId) => {
        const stored = this.providers.getStoredInternal(connectionId);
        return stored ? {
          id: stored.id,
          providerId: stored.providerId,
          transportKind: stored.transportKind,
          apiStyle: stored.apiStyle,
          models: stored.models,
          defaultModel: stored.defaultModel,
          customModelsText: stored.customModelsText,
        } : null;
      },
    });
    this.insights.recoverInterruptedBenchmarkRuns();
    this.universalPlugins = new UniversalPluginManager({
      db: this.db.db,
      store: this.store,
      cipher: opts.secretCipher,
      appDataDir: opts.appDataDir,
      onRevokeMcpServers: () => {
        // Immediately revoke gateway tokens/sessions so disabled/disconnected plugin tools stop working.
        try { this.gateway.revokeAll(); } catch { /* ignore */ }
      },
    });
    this.turnEngine.setUsageRecorder((ev) => {
      try {
        const extracted = extractUsageFromRawPayload(ev.usage, ev.apiStyle);
        const hasAny = extracted.totalTokens !== null || extracted.inputTokens !== null || extracted.outputTokens !== null || extracted.actualReportedCostNusd !== null;
        this.insights.recordAttempt({
          requestId: ev.requestId,
          attemptId: ev.attemptId,
          turnId: ev.turnId,
          sessionId: ev.sessionId,
          conversationId: ev.conversationId,
          projectId: ev.projectId,
          agentId: ev.agentId,
          providerId: ev.providerId,
          connectionId: ev.connectionId,
          requestedModel: ev.requestedModel,
          servedModel: ev.servedModel,
          status: ev.status,
          usageSource: hasAny ? (ev.providerId === 'ollama' || ev.providerId === 'lm-studio' ? 'locally_measured' : 'provider_reported') : 'unavailable',
          inputTokens: extracted.inputTokens,
          outputTokens: extracted.outputTokens,
          cachedInputTokens: extracted.cachedInputTokens,
          cacheWriteTokens: extracted.cacheWriteTokens,
          reasoningTokens: extracted.reasoningTokens,
          totalTokens: extracted.totalTokens,
          actualReportedCostNusd: extracted.actualReportedCostNusd,
          durationMs: ev.durationMs,
          apiStyle: ev.apiStyle,
          isFinal: ev.isFinal ?? true,
        });
      } catch {
        // Usage telemetry must never break an active turn.
      }
    });
    const universalTurnRunner = new UniversalTurnRunner(
      this.providers,
      (info) => this.turnEngine.requestExternalPermission(info),
      (connectionId, providerId, headers) => {
        try { this.insights.recordRateLimitHeaders(connectionId, providerId, headers); } catch { /* ignore telemetry errors */ }
      },
    );
    this.turnEngine.setExternalTurnExecutor(universalTurnRunner);

    this.routines = new RoutineScheduler(
      this.store,
      async (routine, scheduledAt) => this.runRoutineTask(routine, false, scheduledAt),
      (routine, _at, reason) => {
        this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: routine.projectId, data: this.store.getRoutine(routine.id) });
        this.store.setKv(`routine.lastMissed.${routine.id}`, { at: nowIso(), reason });
      },
      () => this.isEmergencyStopped(),
      (routine) => {
        const cur = this.store.getRoutine(routine.id);
        if (cur) this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: cur.projectId, data: cur });
      },
    );

    // Start Unix socket server asynchronously (non-blocking for constructor).
    void this.gateway.start().catch((err) => {
      console.error('Gateway socket start failed:', err);
    });
  }

  async init(opts?: { autoProbeEngine?: boolean; startRoutines?: boolean }): Promise<void> {
    this.migrateLegacyMcpSecrets();
    await this.gateway.start();
    if (opts?.startRoutines !== false && !this.isEmergencyStopped()) this.routines.start();
    if (opts?.autoProbeEngine !== false) {
      await this.turnEngine.engineProbe();
    }
  }

  private isEmergencyStopped(): boolean {
    return Boolean(this.store.getKv('security.emergencyStopped', false));
  }

  setBrowserBridge(bridge: BrowserBridge | null): void {
    this.browserBridge = bridge;
  }

  setNotifyListener(cb: (input: { title: string; body: string; kind: 'approval' | 'complete' | 'auth' }) => void): void {
    this.notifyListener = cb;
  }

  onStream(listener: Parameters<TurnEngine['onStream']>[0]): () => void {
    return this.turnEngine.onStream(listener);
  }

  private resolveGatewayScript(given: string): string {
    if (fs.existsSync(given)) return given;
    const fallback = path.resolve(process.cwd(), 'dist/gateway/gateway.mjs');
    if (fs.existsSync(fallback)) return fallback;
    throw new AppError('GATEWAY_MISSING', `Gateway script not found at ${given}; run npm run build first`);
  }

  private enabledGatewayToolsForAgent(agent: Agent): string[] {
    const names = ['propose_memory', 'list_agents'];
    if (agent.scope.allowDelegation) {
      names.push('delegate_task', 'get_task', 'read_task_result', 'send_message', 'request_review');
    }
    if (agent.scope.allowBrowser) {
      names.push('browser_tabs', 'browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_screenshot');
    }
    return names;
  }

  // ---------------------------------------------------------------- Settings & engine

  settingsGet() {
    const s = this.store.getSettings();
    if ((s as { language?: string }).language && (s as { language?: string }).language !== 'en') {
      // One-time self-healing migration from earlier builds that allowed Persian UI language.
      return this.store.updateSettings({ language: 'en' } as Partial<AppSettings>);
    }
    return s;
  }

  settingsUpdate(patch: Partial<AppSettings>) {
    const cur = this.store.getSettings();
    // UI language is permanently English; ignore legacy or caller-supplied UI language values.
    const cleanPatch = { ...(patch as Record<string, unknown>), language: 'en' } as Partial<AppSettings>;
    const next = this.store.updateSettings(cleanPatch);
    if (patch.launchAtLogin !== undefined && patch.launchAtLogin !== cur.launchAtLogin) {
      // Handled by Electron main listener via stream; keep value persisted.
    }
    this.turnEngine.emitStream({ kind: 'engine_status', data: { settingsUpdated: true, settings: next } });
    return next;
  }

  engineGetStatus() {
    return this.turnEngine.engineGetStatus();
  }

  engineProbe(opts?: { overridePath?: string | null; force?: boolean }) {
    return this.turnEngine.engineProbe(opts);
  }

  engineStartLogin() {
    return this.turnEngine.engineStartLogin();
  }

  async setAgentEngineAssignment(
    agentId: string,
    connectionId: string,
    model?: string | null,
    opts?: { contextConfirmed?: boolean; contextMode?: 'fresh' | 'with-history' },
  ) {
    const prev = this.providers.getAgentAssignment(agentId);
    const changing = prev.connectionId !== connectionId;
    if (changing && !opts?.contextConfirmed) {
      throw new AppError('CONTEXT_CONFIRMATION_REQUIRED', 'Explicit confirmation is required before changing an agent connection or transferring context.');
    }
    if (changing) await this.turnEngine.prepareAgentEngineSwitch(agentId);
    const result = this.providers.setAgentAssignment(agentId, connectionId, model, { contextConfirmed: opts?.contextConfirmed ?? true, contextMode: opts?.contextMode ?? 'fresh' });
    return result;
  }

  engineCancelLogin() {
    return this.turnEngine.engineCancelLogin();
  }

  // ---------------------------------------------------------------- Projects & repos & git

  projectsList(opts?: { includeArchived?: boolean }) {
    return this.store.listProjects(Boolean(opts?.includeArchived));
  }

  async projectCreate(input: { name?: string; path?: string; description?: string; rules?: string; policy?: Partial<ProjectPolicy> }) {
    if (!input.path) throw new AppError('PATH_REQUIRED', 'Select a local project folder');
    const canonical = canonicalExisting(input.path);
    if (!fs.statSync(canonical).isDirectory()) throw new AppError('NOT_A_DIRECTORY', 'Selected path is not a directory');
    const policy = ProjectPolicySchema.parse(input.policy ?? {});
    const policySafe: ProjectPolicy = { ...policy, permissionMode: input.policy?.permissionMode === 'plan' ? 'plan' : 'default' };
    const name = (input.name ?? path.basename(canonical)).slice(0, 160) || 'Workspace';
    const project = this.store.createProject({ name, description: input.description ?? '', rules: input.rules ?? '', policy: policySafe });
    const inspect = await inspectGitRepo(canonical);
    this.store.addRepo({
      projectId: project.id,
      canonicalPath: canonical,
      remoteUrl: inspect.remoteUrl,
      defaultRef: inspect.defaultRef,
      branch: inspect.branch,
      isGit: inspect.isGit,
    });
    const full = this.store.getProject(project.id)!;
    this.store.addAudit({ projectId: project.id, actionClass: 'project_create', target: canonical, outcome: 'ok' });
    this.turnEngine.emitStream({ kind: 'project_upsert', projectId: project.id, data: full });
    return full;
  }

  projectUpdate(input: { projectId: string; patch: { name?: string; description?: string; rules?: string; archived?: boolean; policy?: Partial<ProjectPolicy> } }) {
    const cur = this.store.getProject(input.projectId);
    if (!cur) throw new AppError('NOT_FOUND', 'Project not found');
    const policy = input.patch.policy ? ProjectPolicySchema.parse({ ...cur.policy, ...input.patch.policy }) : cur.policy;
    const updated = this.store.updateProject(cur.id, {
      name: input.patch.name,
      description: input.patch.description,
      rules: input.patch.rules,
      archived: input.patch.archived,
      policy,
    });
    this.turnEngine.emitStream({ kind: 'project_upsert', projectId: updated.id, data: updated });
    return updated;
  }

  async projectDelete(input: { projectId: string }) {
    for (const c of this.store.listConversations(input.projectId, true)) {
      await this.turnEngine.closeSessionsForConversation(c.id);
      this.store.deleteConversation(c.id);
    }
    this.store.deleteProject(input.projectId);
    this.turnEngine.emitStream({ kind: 'project_upsert', projectId: input.projectId, data: { id: input.projectId, deleted: true } });
    return { deleted: true };
  }

  async repoAdd(input: { projectId: string; path?: string }) {
    if (!input.path) throw new AppError('PATH_REQUIRED', 'Select a repository folder');
    const project = this.store.getProject(input.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    const inspect = await inspectGitRepo(input.path);
    const repo = this.store.addRepo({
      projectId: project.id,
      canonicalPath: inspect.canonicalPath,
      remoteUrl: inspect.remoteUrl,
      defaultRef: inspect.defaultRef,
      branch: inspect.branch,
      isGit: inspect.isGit,
    });
    this.turnEngine.emitStream({ kind: 'project_upsert', projectId: project.id, data: this.store.getProject(project.id) });
    return repo;
  }

  repoRemove(input: { repoId: string }) {
    const repo = this.store.getRepo(input.repoId);
    this.store.removeRepo(input.repoId);
    if (repo) this.turnEngine.emitStream({ kind: 'project_upsert', projectId: repo.projectId, data: this.store.getProject(repo.projectId) });
    return { removed: true };
  }

  async repoInspect(input: { repoId: string }) {
    const repo = this.store.getRepo(input.repoId);
    if (!repo) throw new AppError('NOT_FOUND', 'Repository not found');
    const info = await inspectGitRepo(repo.canonicalPath);
    const branches = info.isGit ? await listBranches(repo.canonicalPath).catch(() => []) : [];
    return { ...info, branches };
  }

  private async resolveRepoCwd(repoId: string, cwd?: string, worktreeId?: string): Promise<{ path: string; branch: string | null; worktreeId: string | null }> {
    const repo = this.store.getRepo(repoId);
    if (!repo) throw new AppError('NOT_FOUND', 'Repository not found');
    if (worktreeId) {
      const wt = this.store.getWorktree(worktreeId);
      if (!wt || wt.repoId !== repoId) throw new AppError('SCOPE_VIOLATION', 'Worktree does not belong to this repository');
      if (!fs.existsSync(wt.path)) throw new AppError('WORKTREE_MISSING', 'Selected worktree directory no longer exists; refusing to fall back to main checkout');
      const canonicalWt = canonicalExisting(wt.path);
      const registered = await listRegisteredWorktreePaths(repo.canonicalPath);
      if (!registered.includes(canonicalWt)) {
        throw new AppError('WORKTREE_UNREGISTERED', 'Selected worktree is not a registered git worktree of this repository');
      }
      if (cwd && canonicalExisting(cwd) !== canonicalWt) {
        throw new AppError('SCOPE_VIOLATION', 'cwd and worktreeId refer to different directories');
      }
      const info = await inspectGitRepo(canonicalWt);
      return { path: canonicalWt, branch: info.branch ?? wt.branch, worktreeId: wt.id };
    }
    if (cwd) {
      const target = canonicalExisting(cwd);
      assertWithinScope(target, [repo.canonicalPath]);
      return { path: target, branch: (await inspectGitRepo(target)).branch, worktreeId: null };
    }
    // Explicit main-checkout default only when neither worktreeId nor cwd was supplied.
    const canonicalMain = canonicalExisting(repo.canonicalPath);
    return { path: canonicalMain, branch: (await inspectGitRepo(canonicalMain)).branch ?? repo.branch, worktreeId: null };
  }

  async repoDiff(input: { repoId: string; cwd?: string; baseRef?: string; worktreeId?: string }) {
    const target = await this.resolveRepoCwd(input.repoId, input.cwd, input.worktreeId);
    const cwd = target.path;
    const status = await inspectGitRepo(cwd);
    const d = await getRepoDiff(cwd, input.baseRef);
    const repo = this.store.getRepo(input.repoId);
    return { cwd, branch: status.branch, remoteUrl: repo?.remoteUrl ?? status.remoteUrl, worktreeId: target.worktreeId, dirty: status.dirty, statusSummary: status.statusSummary, changedFiles: status.changedFiles, ...d };
  }

  async repoCommit(input: { repoId: string; cwd?: string; worktreeId?: string; message: string; includeAllTracked: boolean; confirmed: true }) {
    if (input.confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Commit requires explicit confirmation');
    const target = await this.resolveRepoCwd(input.repoId, input.cwd, input.worktreeId);
    const cwd = target.path;
    const res = await commitInDir(cwd, input.message, input.includeAllTracked);
    this.store.addAudit({ projectId: this.store.getRepo(input.repoId)?.projectId ?? null, actionClass: 'git_commit', target: cwd, outcome: res.commit.slice(0, 12), metadata: { branch: target.branch, worktreeId: target.worktreeId } });
    return { ...res, cwd, branch: target.branch, worktreeId: target.worktreeId };
  }

  async repoCreateDraftPr(input: { repoId: string; cwd?: string; worktreeId?: string; title: string; body: string; base?: string; confirmed: true }) {
    if (input.confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Draft PR creation requires explicit confirmation');
    const repo = this.store.getRepo(input.repoId);
    if (!repo) throw new AppError('NOT_FOUND', 'Repository not found');
    if (!repo.remoteUrl) throw new AppError('NO_REMOTE', 'Repository has no origin remote configured');
    const target = await this.resolveRepoCwd(input.repoId, input.cwd, input.worktreeId);
    const cwd = target.path;
    const defaultBranch = repo.defaultRef ? repo.defaultRef.replace(/^origin\//, '') : undefined;
    const res = await pushAndCreateDraftPr(cwd, input.title, input.body, input.base, defaultBranch);
    this.store.addAudit({ projectId: repo.projectId, actionClass: 'git_push_draft_pr', target: cwd, outcome: res.prUrl, metadata: { branch: res.branch, worktreeId: target.worktreeId } });
    return { ...res, cwd, worktreeId: target.worktreeId };
  }

  worktreeList(opts?: { repoId?: string; projectId?: string }) {
    return this.store.listWorktrees(opts);
  }

  async worktreeCreate(input: { repoId: string; taskId?: string; branch: string }) {
    const repo = this.store.getRepo(input.repoId);
    if (!repo || !repo.isGit) throw new AppError('NOT_GIT_REPO', 'Selected repository is not a git repository');
    const root = path.join(this.appDataDir, 'worktrees');
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const created = await createGitWorktree(repo.canonicalPath, root, input.branch, repo.defaultRef ?? undefined);
    const wt = this.store.createWorktree({ repoId: repo.id, taskId: input.taskId ?? null, path: created.path, branch: created.branch, baseCommit: created.baseCommit });
    this.store.addAudit({ projectId: repo.projectId, actionClass: 'worktree_create', target: wt.path, outcome: 'ok' });
    return wt;
  }

  async worktreeRemove(input: { worktreeId: string; forceDirty: boolean }) {
    const wt = this.store.getWorktree(input.worktreeId);
    if (!wt) throw new AppError('NOT_FOUND', 'Worktree not found');
    assertWithinScope(wt.path, [path.join(this.appDataDir, 'worktrees')]);
    const repo = this.store.getRepo(wt.repoId);
    if (!repo) throw new AppError('REPO_MISSING', 'Owning repository record missing');
    await removeGitWorktree(repo.canonicalPath, wt.path, input.forceDirty);
    this.store.deleteWorktreeRecord(wt.id);
    this.store.addAudit({ projectId: repo.projectId, actionClass: 'worktree_remove', target: wt.path, outcome: input.forceDirty ? 'forced' : 'clean' });
    return { removed: true };
  }

  // ---------------------------------------------------------------- Agents

  private decorateAgents(projectId?: string, includeArchived = false): Agent[] {
    const agents = this.store.listAgents(projectId, includeArchived);
    const { pendingConversationIds, waitingAgentIds } = this.store.getPendingPresenceSets(projectId);
    const activeJobs = this.turnEngine.activeJobSummaries();
    const runningAgentIds = new Set(activeJobs.map((a) => a.agentId));
    const busyConvIds = new Set(activeJobs.map((a) => a.conversationId));

    // Load conversations once per distinct project (never per agent) and group membership in memory.
    const convIdsByProjectAgent = new Map<string, Map<string, string[]>>();
    const pids = projectId ? [projectId] : [...new Set(agents.map((a) => a.projectId))];
    for (const pid of pids) {
      const convs = this.store.listConversations(pid, false);
      const byAgent = new Map<string, string[]>();
      for (const c of convs) {
        for (const aid of c.agentIds) {
          const arr = byAgent.get(aid);
          if (arr) arr.push(c.id);
          else byAgent.set(aid, [c.id]);
        }
      }
      convIdsByProjectAgent.set(pid, byAgent);
    }

    return agents.map((a) => {
      const convs = convIdsByProjectAgent.get(a.projectId)?.get(a.id) ?? [];
      const needsYou = convs.some((cid) => pendingConversationIds.has(cid)) || waitingAgentIds.has(a.id);
      const status: Agent['status'] =
        a.archivedAt || this.turnEngine.engineStatus.authState === 'auth_required'
          ? 'unavailable'
          : needsYou
            ? 'needs_you'
            : runningAgentIds.has(a.id) || convs.some((c) => busyConvIds.has(c))
              ? 'working'
              : 'idle';
      return { ...a, status };
    });
  }

  agentsList(opts?: { projectId?: string; includeArchived?: boolean } | null) {
    const projectId = opts && 'projectId' in opts && opts.projectId ? opts.projectId : undefined;
    return this.decorateAgents(projectId, Boolean(opts?.includeArchived));
  }

  agentCreate(input: {
    projectId: string;
    name: string;
    role: AgentRole;
    instructions: string;
    modelPref?: string | null;
    thinkingPref?: string | null;
    modePref?: string | null;
    scope?: Partial<Agent['scope']>;
    toolSettings?: Partial<Agent['toolSettings']>;
    avatarSeed?: string;
  }) {
    const project = this.store.getProject(input.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    const modePref = input.modePref && ['default', 'plan'].includes(input.modePref) ? input.modePref : null;
    const scope = AgentScopeSchema.parse({ allowDelegation: input.role === 'tech-lead', ...input.scope });
    const toolSettings = ToolSettingsSchema.parse(input.toolSettings ?? {});
    const agent = this.store.createAgent({
      projectId: project.id,
      name: input.name.trim().slice(0, 80),
      role: input.role,
      avatarSeed: input.avatarSeed ?? crypto.randomBytes(4).toString('hex'),
      instructions: input.instructions || AGENT_ROLE_TEMPLATES[input.role].instructions,
      modelPref: input.modelPref ?? null,
      thinkingPref: input.thinkingPref ?? null,
      modePref,
      scope,
      toolSettings,
    });
    return this.decorateAgents(project.id).find((a) => a.id === agent.id)!;
  }

  async agentGenerateDraft(input: { projectId: string; description: string }) {
    const project = this.store.getProject(input.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    const binary = this.turnEngine.engineStatus.path;
    if (!binary) throw new AppError('ENGINE_NOT_FOUND', 'Kimi CLI is not detected yet; configure engine first');

    const draftCwd = fs.mkdtempSync(path.join(this.appDataDir, 'draft-work-'));
    try {
      const prompt = `You are generating a Kimia teammate profile draft. Based on the user's role description below, output ONLY a valid JSON object with keys:
- "name": short English teammate name (2-4 words, no quotes inside)
- "role": one of ["tech-lead", "backend", "frontend", "qa", "devops", "general"]
- "instructions": concise operational system instructions (80-250 words) covering responsibilities, boundaries (no git push/merge without user approval), and how it collaborates via available tools.
No markdown fences, no commentary, JSON only.

Role description from user:
${input.description}`;

      const text = await this.turnEngine.runOneShotPrompt({
        binaryPath: binary,
        cwd: draftCwd,
        prompt,
        modelPref: project.policy.defaultModel ?? this.store.getSettings().defaultModel ?? undefined,
        timeoutMs: 120_000,
      });
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) throw new AppError('DRAFT_PARSE_FAILED', 'Model did not return a JSON draft. Try again or use a template.');
      const parsed = JSON.parse(m[0]) as Record<string, unknown>;
      const role = AgentRoleSchema.safeParse(parsed.role);
      const cleanRole = role.success ? role.data : 'general';
      return {
        name: String(parsed.name ?? 'Teammate').slice(0, 80),
        role: cleanRole,
        instructions: String(parsed.instructions ?? AGENT_ROLE_TEMPLATES[cleanRole].instructions).slice(0, 6000),
        modelPref: project.policy.defaultModel ?? null,
        scope: AgentScopeSchema.parse({ allowDelegation: cleanRole === 'tech-lead' }),
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError('DRAFT_FAILED', `Could not generate draft with Kimi: ${(err as Error).message}`);
    } finally {
      fs.rmSync(draftCwd, { recursive: true, force: true });
    }
  }

  agentUpdate(input: {
    agentId: string;
    patch: {
      name?: string;
      role?: AgentRole;
      instructions?: string;
      avatarSeed?: string;
      modelPref?: string | null;
      thinkingPref?: string | null;
      modePref?: string | null;
      pinned?: boolean;
      archived?: boolean;
      scope?: Partial<Agent['scope']>;
      toolSettings?: Partial<Agent['toolSettings']>;
    };
  }) {
    const cur = this.store.getAgent(input.agentId);
    if (!cur) throw new AppError('NOT_FOUND', 'Agent not found');
    const p = input.patch;
    const nextScope = p.scope ? AgentScopeSchema.parse({ ...cur.scope, ...p.scope }) : cur.scope;
    const nextToolSettings = p.toolSettings ? ToolSettingsSchema.parse({ ...cur.toolSettings, ...p.toolSettings }) : cur.toolSettings;
    const scopeChanged = JSON.stringify(nextScope) !== JSON.stringify(cur.scope);
    const mcpAllowedChanged = JSON.stringify(nextToolSettings.allowedMcpServerIds) !== JSON.stringify(cur.toolSettings.allowedMcpServerIds);
    const modePref = p.modePref === undefined ? cur.modePref : p.modePref && ['default', 'plan'].includes(p.modePref) ? p.modePref : null;
    this.store.updateAgent(cur.id, {
      name: p.name,
      role: p.role,
      instructions: p.instructions,
      avatarSeed: p.avatarSeed,
      modelPref: p.modelPref === undefined ? cur.modelPref : p.modelPref,
      thinkingPref: p.thinkingPref === undefined ? cur.thinkingPref : p.thinkingPref,
      modePref,
      pinned: p.pinned,
      archivedAt: p.archived === undefined ? cur.archivedAt : p.archived ? nowIso() : null,
      scope: p.scope ? nextScope : undefined,
      toolSettings: p.toolSettings ? nextToolSettings : undefined,
    });
    if (scopeChanged || mcpAllowedChanged) {
      // Immediately invalidate existing gateway tokens and close live sessions so stale scope/MCP tools cannot be used.
      this.gateway.revokeForAgent(cur.id);
      void this.turnEngine.closeSessionsForAgent(cur.id).then(() => {
        this.turnEngine.emitStream({ kind: 'run_event', data: { type: 'sessions_reloaded_for_scope', agentId: cur.id } });
      }).catch(() => undefined);
    }
    return this.decorateAgents(cur.projectId).find((a) => a.id === cur.id)!;
  }

  async agentDelete(input: { agentId: string; deleteProviderSessions: boolean }) {
    const agent = this.store.getAgent(input.agentId);
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    const convs = this.store.listConversations(agent.projectId, true).filter((c) => c.agentIds.includes(agent.id));
    for (const c of convs) {
      await this.turnEngine.closeSessionsForConversation(c.id, { deleteProviderSession: input.deleteProviderSessions });
      if (c.kind === 'direct') this.store.updateConversation(c.id, { archived: true });
    }
    this.store.deleteAgent(agent.id);
    return { deleted: true, archivedConversations: convs.length };
  }

  // ---------------------------------------------------------------- Conversations

  conversationsList(input: { projectId: string; includeArchived?: boolean }) {
    return this.store.listConversations(input.projectId, Boolean(input.includeArchived));
  }

  conversationPreviewsList(input: { projectId: string; limit?: number }) {
    return this.store.listConversationPreviews(input.projectId, input.limit ?? 1000);
  }

  conversationCreate(input: { projectId: string; kind: 'direct' | 'group'; agentIds: string[]; title?: string }) {
    if (input.agentIds.length === 0) throw new AppError('AGENTS_REQUIRED', 'Choose at least one agent');
    for (const id of input.agentIds) {
      const a = this.store.getAgent(id);
      if (!a || a.projectId !== input.projectId) throw new AppError('SCOPE_VIOLATION', 'Selected agent does not belong to this project');
    }
    const defaultTitle =
      input.kind === 'direct'
        ? this.store.getAgent(input.agentIds[0])?.name ?? 'Chat'
        : input.agentIds.map((id) => this.store.getAgent(id)?.name ?? '').filter(Boolean).join(' + ');
    const c = this.store.createConversation({
      projectId: input.projectId,
      kind: input.kind,
      title: (input.title ?? defaultTitle).slice(0, 200) || 'Conversation',
      agentIds: [...new Set(input.agentIds)],
    });
    this.turnEngine.emitStream({ kind: 'conversation_upsert', projectId: c.projectId, conversationId: c.id, data: c });
    return c;
  }

  conversationUpdate(input: { conversationId: string; patch: { title?: string; pinned?: boolean; archived?: boolean } }) {
    const c = this.store.updateConversation(input.conversationId, input.patch);
    this.turnEngine.emitStream({ kind: 'conversation_upsert', projectId: c.projectId, conversationId: c.id, data: c });
    return c;
  }

  async conversationDelete(input: { conversationId: string; deleteProviderSession: boolean }) {
    await this.turnEngine.closeSessionsForConversation(input.conversationId, { deleteProviderSession: input.deleteProviderSession });
    this.store.deleteConversation(input.conversationId);
    return { deleted: true };
  }

  messagesGet(input: { conversationId: string; beforeCreatedAt?: string; limit?: number }) {
    this.turnEngine.flushPendingStreams();
    return this.store.listMessages(input.conversationId, { beforeCreatedAt: input.beforeCreatedAt, limit: input.limit });
  }

  activitiesGet(input: { conversationId: string; limit?: number }) {
    this.turnEngine.flushPendingStreams();
    return this.store.listActivities(input.conversationId, input.limit);
  }

  async conversationSend(input: {
    conversationId: string;
    text: string;
    mentions: string[];
    clientRequestId: string;
    attachmentIds: string[];
    asTask: boolean;
  }) {
    if (this.isUpdateMaintenanceMode()) throw new AppError('UPDATE_INSTALL_IN_PROGRESS', 'Update installation in progress; please retry after the update completes');
    const conv = this.store.getConversation(input.conversationId);
    if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found');
    const project = this.store.getProject(conv.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    if (!input.text.trim() && input.attachmentIds.length === 0) throw new AppError('EMPTY_MESSAGE', 'Message text cannot be empty');
    const validatedAtt = this.resolveValidatedAttachments(project.id, input.attachmentIds);
    const promptWithAttachments = validatedAtt.contextText ? `${input.text.trim() || 'Review the attached file(s).'}\n\n${validatedAtt.contextText}` : input.text;

    // Idempotency check before any side effects
    const res = this.store.insertMessage({
      conversationId: conv.id,
      senderType: 'user',
      senderId: 'local-user',
      agentName: 'You',
      content: input.text,
      kind: 'text',
      threadId: null,
      turnId: null,
      externalMessageId: null,
      clientRequestId: input.clientRequestId,
      metadata: input.attachmentIds.length ? { attachmentIds: input.attachmentIds } : null,
    });
    this.turnEngine.emitStream({ kind: 'message_upsert', projectId: conv.projectId, conversationId: conv.id, data: res.message });
    if (!res.created) {
      return { message: res.message, recipients: [] as string[], taskIds: [] as string[], deduplicated: true };
    }

    const participants: Agent[] = conv.agentIds.map((id) => this.store.getAgent(id)).filter((a): a is Agent => a !== null && !a.archivedAt);
    let recipientIds: string[] = [];
    if (conv.kind === 'direct') {
      recipientIds = [conv.primaryAgentId ?? conv.agentIds[0]].filter((x): x is string => Boolean(x));
    } else {
      const explicit = new Set(input.mentions.filter((id) => participants.some((p) => p.id === id)));
      const namesMentioned = parseMentions(input.text);
      for (const p of participants) {
        const nameKey = p.name.toLowerCase().replace(/\s+/g, '');
        const rawKey = p.name.toLowerCase();
        if (namesMentioned.includes(nameKey) || namesMentioned.includes(rawKey)) explicit.add(p.id);
      }
      recipientIds = [...explicit];
    }

    // Build attachment resource links (ACP baseline block)
    const attachmentBlocks: ContentBlock[] = [];
    for (const artId of input.attachmentIds) {
      const art = this.store.getArtifact(artId);
      if (art && art.projectId === project.id && fs.existsSync(art.canonicalPath)) {
        attachmentBlocks.push({
          type: 'resource_link',
          uri: pathToFileURL(art.canonicalPath).href,
          name: art.name,
          mimeType: art.contentType,
        });
      }
    }

    const taskIds: string[] = [];
    if (recipientIds.length === 0) {
      this.turnEngine.addNoticeMessage(conv.id, 'Channel message saved. Agents stay silent until @mentioned by name (or delegated via Coordinator).');
      this.turnEngine.emitConversationUpsert(conv.id);
      return { message: res.message, recipients: [], taskIds, deduplicated: false };
    }

    for (const aid of recipientIds) {
      if (input.asTask) {
        const t = await this.taskCreate({
          projectId: project.id,
          agentId: aid,
          brief: promptWithAttachments,
          priority: 50,
          dependsOnIds: [],
          useWorktree: false,
          conversationId: conv.id,
          attachmentIds: input.attachmentIds,
        });
        taskIds.push(t.id);
      } else {
        this.turnEngine.enqueueJob({
          jobId: newId(),
          conversationId: conv.id,
          agentId: aid,
          projectId: project.id,
          text: promptWithAttachments,
          attachmentBlocks: attachmentBlocks.length ? attachmentBlocks : undefined,
          taskId: null,
          priority: 50,
          groupMode: conv.kind === 'group',
        });
      }
    }
    this.turnEngine.emitConversationUpsert(conv.id);
    return { message: res.message, recipients: recipientIds, taskIds, deduplicated: false };
  }

  conversationCancel(input: { conversationId: string; agentId?: string }) {
    return this.turnEngine.conversationCancel(input);
  }

  conversationSteer(input: { conversationId: string; agentId?: string; text: string }) {
    return this.turnEngine.conversationSteer(input);
  }

  conversationSetOption(input: { conversationId: string; agentId?: string; configId: string; value: string }) {
    return this.turnEngine.conversationSetOption(input);
  }

  conversationSetMode(input: { conversationId: string; agentId?: string; modeId: string }) {
    return this.turnEngine.conversationSetMode(input);
  }

  conversationRecoverSession(input: { conversationId: string; agentId?: string; mode: 'resume' | 'new' }) {
    return this.turnEngine.conversationRecoverSession(input);
  }

  sessionConfigSnapshot(conversationId: string) {
    return this.turnEngine.sessionConfigSnapshot(conversationId);
  }

  groupDelegationRun(input: { conversationId: string; coordinatorAgentId: string; brief: string; specialistAgentIds: string[]; parallel: boolean }) {
    const conv = this.store.getConversation(input.conversationId);
    if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found');
    if (!conv.agentIds.includes(input.coordinatorAgentId)) throw new AppError('SCOPE_VIOLATION', 'Coordinator must belong to this group');
    for (const sid of input.specialistAgentIds) {
      if (!conv.agentIds.includes(sid)) throw new AppError('SCOPE_VIOLATION', 'Specialist must belong to this group');
    }
    const coord = this.store.getAgent(input.coordinatorAgentId)!;
    const names = input.specialistAgentIds.map((id) => {
      const a = this.store.getAgent(id)!;
      return `${a.name} (agentId: ${a.id})`;
    });
    const modeLine = input.parallel
      ? 'Delegate to these specialists in parallel using delegate_task calls so they run concurrently within concurrency limits, then gather their results and summarize a unified outcome.'
      : 'Delegate to these specialists sequentially (wait for each result before delegating the next) and summarize the combined outcome.';
    const directive = `User delegation request:\n${input.brief}\n\nDelegate real subtasks to: ${names.join(', ')}. ${modeLine} Verify reported results and reference task IDs in your final summary.`;
    this.agentUpdate({
      agentId: coord.id,
      patch: { scope: { allowDelegation: true, maxDelegationDepth: Math.max(2, coord.scope.maxDelegationDepth) } },
    });
    const msg = this.store.insertMessage({
      conversationId: conv.id,
      senderType: 'user',
      senderId: 'local-user',
      agentName: 'You',
      content: `Delegate via ${coord.name}: ${input.brief}`,
      kind: 'text',
      threadId: null,
      turnId: null,
      externalMessageId: null,
      clientRequestId: `group-del-${newId()}`,
      metadata: { specialistAgentIds: input.specialistAgentIds },
    });
    this.turnEngine.emitStream({ kind: 'message_upsert', projectId: conv.projectId, conversationId: conv.id, data: msg.message });
    this.turnEngine.enqueueJob({
      jobId: newId(),
      conversationId: conv.id,
      agentId: coord.id,
      projectId: conv.projectId,
      text: directive,
      taskId: null,
      priority: 60,
      groupMode: false,
    });
    return { coordinatorId: coord.id, delegated: true };
  }

  // ---------------------------------------------------------------- Tasks, DAG, runs

  tasksList(opts?: { projectId?: string; status?: TaskStatus[]; agentId?: string }) {
    return this.store.listTasks({ projectId: opts?.projectId, statuses: opts?.status, agentId: opts?.agentId });
  }

  taskDetail(input: { taskId: string }) {
    const task = this.store.getTask(input.taskId);
    if (!task) throw new AppError('NOT_FOUND', 'Task not found');
    const children = this.store.listChildTasks(task.id, task.projectId, 500);
    const parent = task.parentId ? this.store.getTask(task.parentId) : null;
    const worktree = task.worktreeId ? this.store.getWorktree(task.worktreeId) : null;
    const repo = task.repoId ? this.store.getRepo(task.repoId) : null;
    return {
      task,
      children,
      parent,
      dependsOn: this.store.taskDeps(task.id).map((id) => this.store.getTask(id)).filter(Boolean),
      runs: this.store.listRunsForTask(task.id),
      worktree,
      repo,
      messages: task.conversationId ? this.store.listMessages(task.conversationId, { limit: 100 }) : [],
      artifacts: this.store.listArtifacts({ taskId: task.id }),
    };
  }

  async taskCreate(input: TaskCreateInternalInput): Promise<Task> {
    const key = input.clientRequestId ? `${input.projectId}:${input.clientRequestId}` : null;
    if (key) {
      const existingRun = this.taskCreationInFlight.get(key);
      if (existingRun) return existingRun;
    }
    const run = this.performTaskCreate(input).finally(() => {
      if (key && this.taskCreationInFlight.get(key) === run) this.taskCreationInFlight.delete(key);
    });
    if (key) this.taskCreationInFlight.set(key, run);
    return run;
  }

  private async performTaskCreate(input: TaskCreateInternalInput): Promise<Task> {
    if (this.isUpdateMaintenanceMode()) throw new AppError('UPDATE_INSTALL_IN_PROGRESS', 'Update installation in progress; please retry after the update completes');
    if (this.isEmergencyStopped()) throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency stop is active. Resume safety state before starting new runs.');

    const project = this.store.getProject(input.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    const agent = this.store.getAgent(input.agentId);
    if (!agent || agent.projectId !== input.projectId) throw new AppError('SCOPE_VIOLATION', 'Task agent does not belong to project');
    if (input.repoId) {
      const r = this.store.getRepo(input.repoId);
      if (!r || r.projectId !== input.projectId) throw new AppError('SCOPE_VIOLATION', 'Task repo does not belong to project');
    }
    if (input.clientRequestId) {
      const dup = this.store.getTaskByClientRequestId(input.projectId, input.clientRequestId);
      if (dup) return dup;
    }
    const parentTask = input.parentId ? this.store.getTask(input.parentId) : null;
    if (input.parentId && !parentTask) throw new AppError('NOT_FOUND', 'Parent task not found');
    if (parentTask && parentTask.projectId !== input.projectId) throw new AppError('SCOPE_VIOLATION', 'Parent task belongs to a different project');
    const depth = parentTask ? parentTask.depth + 1 : input.depth ?? 0;
    if (depth > 4) throw new AppError('DELEGATION_DEPTH_EXCEEDED', 'Maximum task delegation depth exceeded');

    const taskId = newId();
    for (const dep of input.dependsOnIds) {
      const dt = this.store.getTask(dep);
      if (!dt || dt.projectId !== input.projectId) throw new AppError('SCOPE_VIOLATION', 'Dependency task does not belong to project');
    }
    if (wouldCreateDependencyCycle(taskId, input.dependsOnIds, (id) => this.store.taskDeps(id), (id) => this.store.getTask(id)?.parentId ?? null)) {
      throw new AppError('DAG_CYCLE', 'Task dependencies would create a cycle');
    }

    const providedConvId = input.conversationId ?? null;
    if (providedConvId) {
      const c = this.store.getConversation(providedConvId);
      if (!c || c.projectId !== project.id) throw new AppError('SCOPE_VIOLATION', 'Task conversation does not belong to project');
    }
    const attIds = input.attachmentIds ?? [];
    if (attIds.length) this.resolveValidatedAttachments(project.id, attIds);

    const repoId = input.repoId ?? (input.useWorktree ? project.repos.find((r) => r.isGit)?.id ?? null : null);
    const repoForWt = repoId ? this.store.getRepo(repoId) : null;
    const useWt = Boolean(input.useWorktree && repoForWt && repoForWt.isGit);
    if (input.useWorktree && repoId && (!repoForWt || !repoForWt.isGit)) {
      throw new AppError('NOT_GIT_REPO', 'Selected repository is not a git repository');
    }

    if (!useWt) {
      const { task, convId, depsMet } = this.commitFinalTaskTx({
        taskId,
        project,
        agentId: input.agentId,
        input,
        providedConvId,
        worktreeId: null,
        attIds,
        depth,
        repoId,
        existingReservation: false,
      });
      this.emitTask(task);
      this.dispatchCommittedTask(task, depsMet, convId);
      return task;
    }

    // Durable reservation across the Git await (not enqueued, not pumped, safe against crash replay).
    const branch = `kb/task-${crypto.randomBytes(6).toString('hex')}`;
    this.store.db.tx(() => {
      this.store.createTask({
        id: taskId,
        projectId: project.id,
        agentId: input.agentId,
        conversationId: providedConvId,
        parentId: input.parentId ?? null,
        rootId: parentTask ? parentTask.rootId : taskId,
        brief: input.brief,
        priority: input.priority,
        status: 'WAITING_FOR_USER',
        attempt: 1,
        repoId,
        worktreeId: null,
        depth,
        clientRequestId: input.clientRequestId ?? null,
        dependsOnIds: [],
      });
      this.store.db.run('UPDATE tasks SET blocked_reason = ? WHERE id = ?', 'WORKTREE_PREPARING', taskId);
    });

    let worktreeId: string | null = null;
    try {
      const wtObj = await this.worktreeCreate({ repoId: repoForWt!.id, taskId, branch });
      worktreeId = wtObj.id;
    } catch (wtErr) {
      // Determine whether Git already created branch/worktree side effects (uncertain outcome vs clean failure).
      const porcelain = await runGit(repoForWt!.canonicalPath, ['worktree', 'list', '--porcelain']).then((r) => r.stdout, () => '');
      let registeredPath: string | null = null;
      for (const block of porcelain.split('\n\n')) {
        if (block.includes(`branch refs/heads/${branch}`)) {
          const line = block.split('\n').find((l) => l.startsWith('worktree '));
          if (line) registeredPath = line.slice('worktree '.length).trim();
        }
      }
      const branchRef = await runGit(repoForWt!.canonicalPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then((r) => r.stdout.trim(), () => '');

      if (registeredPath || branchRef) {
        const wtIdRow = registeredPath ? this.store.db.get('SELECT id FROM worktrees WHERE path = ?', registeredPath) : undefined;
        const linkedWtId = wtIdRow ? String(wtIdRow.id) : worktreeId;
        const safeDetailPath = registeredPath ?? `branch ${branch}`;
        const message = `Worktree preparation outcome is uncertain and was preserved for manual recovery (${safeDetailPath}, branch ${branch}). Task was not started and worktree files were not deleted. Cause: ${String((wtErr as Error)?.message || wtErr).slice(0, 160)}`;
        this.store.updateTask(taskId, { status: 'INTERRUPTED', worktreeId: linkedWtId, blockedReason: null, error: message, finishedAt: nowIso() });
        try {
          this.store.addAudit({ projectId: project.id, actionClass: 'worktree_create', target: registeredPath || branch, outcome: 'uncertain_preserved', metadata: { taskId, branch } });
        } catch { /* audit best-effort */ }
        this.emitTask(this.store.getTask(taskId)!);
        throw new AppError('TASK_WORKTREE_UNCERTAIN', message, { taskId, branch, worktreePath: registeredPath });
      }

      // Clean Git failure with no branch/worktree side effect: remove our reservation row only.
      this.store.db.tx(() => {
        this.store.db.run('DELETE FROM task_dependencies WHERE task_id = ?', taskId);
        this.store.db.run("DELETE FROM tasks WHERE id = ? AND status = 'WAITING_FOR_USER' AND blocked_reason = 'WORKTREE_PREPARING'", taskId);
      });
      throw wtErr;
    }

    if (this.isEmergencyStopped() || this.isUpdateMaintenanceMode()) {
      const why = this.isEmergencyStopped() ? 'Emergency Stop became active' : 'Maintenance mode became active';
      this.store.updateTask(taskId, { status: 'CANCELLED', worktreeId, blockedReason: null, error: `${why} during worktree preparation; task was not started (worktree preserved)`, finishedAt: nowIso() });
      this.emitTask(this.store.getTask(taskId)!);
      throw new AppError(this.isEmergencyStopped() ? 'EMERGENCY_STOP_ACTIVE' : 'UPDATE_INSTALL_IN_PROGRESS', `Task cancelled after worktree creation: ${why}; worktree preserved`);
    }

    const { task, convId, depsMet } = this.commitFinalTaskTx({
      taskId,
      project,
      agentId: input.agentId,
      input,
      providedConvId,
      worktreeId,
      attIds,
      depth,
      repoId,
      existingReservation: true,
    });
    this.emitTask(task);
    this.dispatchCommittedTask(task, depsMet, convId);
    return task;
  }

  private commitFinalTaskTx(args: {
    taskId: string;
    project: { id: string };
    agentId: string;
    input: TaskCreateInternalInput;
    providedConvId: string | null;
    worktreeId: string | null;
    attIds: string[];
    depth: number;
    repoId: string | null;
    existingReservation: boolean;
  }): { task: Task; convId: string; depsMet: boolean } {
    return this.store.db.tx(() => {
      const { taskId, project, input } = args;
      let convId = args.providedConvId;
      if (!convId) {
        const conv = this.store.createConversation({
          projectId: project.id,
          kind: 'task',
          title: input.brief.slice(0, 80) || 'Task thread',
          agentIds: [args.agentId],
        });
        convId = conv.id;
        this.store.db.run('UPDATE conversations SET task_id = ? WHERE id = ?', taskId, convId);
      }
      const depsMet = input.dependsOnIds.every((d) => this.store.getTask(d)?.status === 'COMPLETED');
      const status: TaskStatus = depsMet ? 'QUEUED' : 'WAITING_FOR_DEPENDENCY';
      if (args.existingReservation) {
        this.store.updateTask(taskId, {
          status,
          worktreeId: args.worktreeId,
          conversationId: convId,
          blockedReason: null,
          error: null,
        });
        for (const dep of input.dependsOnIds) {
          this.store.db.run('INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_id) VALUES (?,?)', taskId, dep);
        }
      } else {
        this.store.createTask({
          id: taskId,
          projectId: project.id,
          agentId: args.agentId,
          conversationId: convId,
          parentId: input.parentId ?? null,
          rootId: input.parentId ? this.store.getTask(input.parentId)?.rootId ?? taskId : taskId,
          brief: input.brief,
          priority: input.priority,
          status,
          attempt: 1,
          repoId: args.repoId,
          worktreeId: args.worktreeId,
          depth: args.depth,
          clientRequestId: input.clientRequestId ?? null,
          dependsOnIds: input.dependsOnIds,
        });
      }
      if (args.attIds.length) this.store.setArtifactsTaskId(args.attIds, taskId);

      if (input.routineOccurrence) {
        const link = this.store.db.run(
          "UPDATE routine_runs SET task_id = ? WHERE routine_id = ? AND scheduled_at = ? AND status = 'started' AND (task_id IS NULL OR task_id = ?)",
          taskId,
          input.routineOccurrence.routineId,
          input.routineOccurrence.scheduledAt,
          taskId,
        );
        if (Number((link as { changes?: number })?.changes ?? 0) !== 1) {
          throw new AppError('ROUTINE_CLAIM_LINK_FAILED', 'Routine occurrence claim could not be linked atomically to its task');
        }
      }
      return { task: this.store.getTask(taskId)!, convId: convId!, depsMet };
    });
  }

  private dispatchCommittedTask(task: Task, depsMet: boolean, convId: string): void {
    try {
      if (depsMet) {
        this.turnEngine.enqueueJob({
          jobId: newId(),
          conversationId: convId,
          agentId: task.agentId,
          projectId: task.projectId,
          text: this.taskBriefWithAttachments(task),
          attachmentBlocks: this.attachmentBlocksForTask(task.id, task.projectId),
          taskId: task.id,
          priority: task.priority,
          groupMode: false,
          childLane: task.depth > 0 || Boolean(task.parentId),
        });
      }
    } catch (err) {
      if (['QUEUED'].includes(task.status)) {
        try {
          const upd = this.store.updateTask(task.id, { status: 'CANCELLED', error: `Task committed but job could not be enqueued: ${String((err as Error)?.message || err).slice(0, 200)}` });
          this.emitTask(upd);
        } catch { /* ignore status cleanup failure */ }
      }
      throw err;
    }
    this.pumpBlockedTasks();
  }

  private emitTask(task: Task): void {
    this.turnEngine.emitStream({ kind: 'task_upsert', projectId: task.projectId, conversationId: task.conversationId, data: task });
  }

  taskCancel(input: { taskId: string }) {
    const t = this.store.getTask(input.taskId);
    if (!t) throw new AppError('NOT_FOUND', 'Task not found');
    if (['COMPLETED', 'CANCELLED', 'FAILED', 'INTERRUPTED'].includes(t.status)) throw new AppError('TASK_TERMINAL', `Task is already ${t.status}`);
    if (t.conversationId) {
      void this.turnEngine.conversationCancel({ conversationId: t.conversationId, agentId: t.agentId });
    }
    const fresh = this.store.getTask(t.id)!;
    if (['QUEUED', 'WAITING_FOR_DEPENDENCY', 'RATE_LIMITED', 'WAITING_FOR_USER', 'NEEDS_REVIEW'].includes(fresh.status)) {
      try {
        assertTaskTransition(fresh.status, 'CANCELLED');
        const updated = this.store.updateTask(fresh.id, { status: 'CANCELLED', finishedAt: nowIso() });
        this.emitTask(updated);
        this.store.completeRoutineRunByTask(t.id, 'cancelled');
        this.pumpBlockedTasks();
      } catch {
        // handled by turn engine
      }
    }
    return this.store.getTask(t.id)!;
  }

  taskRetry(input: { taskId: string; confirmed: true }) {
    if (input.confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Retry requires explicit confirmation');
    if (this.isEmergencyStopped()) throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop is active. Resume before retrying tasks.');
    const t = this.store.getTask(input.taskId);
    if (!t) throw new AppError('NOT_FOUND', 'Task not found');
    assertTaskTransition(t.status, 'QUEUED', { allowNewAttempt: true });
    const updated = this.store.updateTask(t.id, { status: 'QUEUED', attempt: t.attempt + 1, error: null, blockedReason: null, finishedAt: null, startedAt: null });
    this.emitTask(updated);
    this.turnEngine.enqueueJob({
      jobId: newId(),
      conversationId: updated.conversationId ?? this.ensureTaskConversation(updated),
      agentId: updated.agentId,
      projectId: updated.projectId,
      text: this.taskBriefWithAttachments(updated),
      attachmentBlocks: this.attachmentBlocksForTask(updated.id, updated.projectId),
      taskId: updated.id,
      priority: updated.priority,
      groupMode: false,
      childLane: updated.depth > 0 || Boolean(updated.parentId),
    });
    return updated;
  }

  taskAcceptReview(input: { taskId: string }) {
    const t = this.store.getTask(input.taskId);
    if (!t) throw new AppError('NOT_FOUND', 'Task not found');
    assertTaskTransition(t.status, 'COMPLETED');
    const updated = this.store.updateTask(t.id, { status: 'COMPLETED', finishedAt: nowIso() });
    this.emitTask(updated);
    this.store.completeRoutineRunByTask(t.id, 'completed');
    this.pumpBlockedTasks();
    this.postParentReceipt(updated, 'COMPLETED');
    return updated;
  }

  taskSetDependencies(input: { taskId: string; dependsOnIds: string[] }) {
    const t = this.store.getTask(input.taskId);
    if (!t) throw new AppError('NOT_FOUND', 'Task not found');
    if (wouldCreateDependencyCycle(t.id, input.dependsOnIds, (id) => this.store.taskDeps(id), (id) => this.store.getTask(id)?.parentId ?? null)) {
      throw new AppError('DAG_CYCLE', 'Dependencies would create a cycle');
    }
    for (const d of input.dependsOnIds) {
      const dt = this.store.getTask(d);
      if (!dt || dt.projectId !== t.projectId) throw new AppError('SCOPE_VIOLATION', 'Dependency belongs to a different project');
    }
    this.store.setTaskDeps(t.id, input.dependsOnIds);
    return this.pumpBlockedTasks();
  }

  private ensureTaskConversation(task: Task): string {
    if (task.conversationId && this.store.getConversation(task.conversationId)) return task.conversationId;
    const c = this.store.createConversation({ projectId: task.projectId, kind: 'task', title: task.brief.slice(0, 80), agentIds: [task.agentId] });
    this.store.updateTask(task.id, { conversationId: c.id });
    return c.id;
  }

  private pumpBlockedTasks(): void {
    if (this.isEmergencyStopped()) return;
    const allWaiting = this.store.listTasks({ statuses: ['WAITING_FOR_DEPENDENCY'], limit: 500 });
    for (const t of allWaiting) {
      const deps = this.store.taskDeps(t.id).map((id) => this.store.getTask(id)).filter(Boolean) as Task[];
      const failedDep = deps.find((d) => ['FAILED', 'CANCELLED', 'INTERRUPTED'].includes(d.status));
      if (failedDep) {
        assertTaskTransition(t.status, 'INTERRUPTED');
        const upd = this.store.updateTask(t.id, { status: 'INTERRUPTED', error: `Dependency task ${failedDep.id} ${failedDep.status.toLowerCase()}` });
        this.emitTask(upd);
        continue;
      }
      const allDone = deps.length > 0 && deps.every((d) => d.status === 'COMPLETED');
      if (allDone) {
        assertTaskTransition(t.status, 'QUEUED');
        const upd = this.store.updateTask(t.id, { status: 'QUEUED' });
        this.emitTask(upd);
        if (!this.turnEngine.hasJobForTask(upd.id)) {
          this.turnEngine.enqueueJob({
            jobId: newId(),
            conversationId: upd.conversationId ?? this.ensureTaskConversation(upd),
            agentId: upd.agentId,
            projectId: upd.projectId,
            text: this.taskBriefWithAttachments(upd),
            attachmentBlocks: this.attachmentBlocksForTask(upd.id, upd.projectId),
            taskId: upd.id,
            priority: upd.priority,
            groupMode: false,
            childLane: upd.depth > 0 || Boolean(upd.parentId),
          });
        }
      }
    }
  }

  private handleTaskSettled(taskId: string, outcome: { status: 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'rate_limited'; stopReason: string | null; resultSummary: string | null; error: string | null }): void {
    const dl = this.routineDeadlines.get(taskId);
    if (dl) { clearTimeout(dl.timer); this.routineDeadlines.delete(taskId); }
    const t = this.store.getTask(taskId);
    if (!t) return;
    // Persist routine run outcome if this task came from a routine
    const rr = this.store.getRoutineRunByTask(taskId);
    if (rr) {
      const rStatus = outcome.status === 'completed' ? 'completed' : outcome.status === 'cancelled' ? 'cancelled' : 'failed';
      this.store.completeRoutineRunByTask(taskId, rStatus, outcome.error ?? undefined);
      const r = this.store.getRoutine(rr.routineId);
      if (r) this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: r.projectId, data: this.store.getRoutine(r.id) });
    }

    const cur = this.store.getTask(taskId)!;
    if (cur.status === 'NEEDS_REVIEW') {
      this.postParentReceipt(cur, 'NEEDS_REVIEW');
      this.notifyListener?.({ title: 'Task ready for review', body: cur.brief.slice(0, 120), kind: 'complete' });
    } else if (['FAILED', 'INTERRUPTED', 'CANCELLED'].includes(cur.status)) {
      this.postParentReceipt(cur, cur.status);
    }
    if (cur.status !== 'COMPLETED') {
      this.pumpBlockedTasks();
    }
  }

  private postParentReceipt(task: Task, status: string): void {
    const parent = task.parentId ? this.store.getTask(task.parentId) : null;
    let targetConversationId: string | null = parent?.conversationId ?? null;
    if (!targetConversationId) targetConversationId = this.taskOriginConversation.get(task.id) ?? null;
    if (!targetConversationId || !this.store.getConversation(targetConversationId)) return;
    const summary = task.resultSummary ?? task.error ?? '';
    const m = this.store.insertMessage({
      conversationId: targetConversationId,
      senderType: 'system',
      senderId: null,
      agentName: null,
      content: `${status === 'NEEDS_REVIEW' ? 'Task result' : `Task ${status.toLowerCase()}`}: ${summary.slice(0, 1200)}`,
      kind: 'task_receipt',
      threadId: null,
      turnId: null,
      externalMessageId: null,
      clientRequestId: `receipt-${task.id}-${status}-${task.attempt}`,
      metadata: { taskId: task.id, status, brief: task.brief.slice(0, 300), worktreeId: task.worktreeId },
    });
    this.turnEngine.emitStream({ kind: 'message_upsert', projectId: task.projectId, conversationId: targetConversationId, data: m.message });
  }

  // ---------------------------------------------------------------- Approvals & security

  approvalsList(opts?: { projectId?: string; status?: ApprovalStatus; limit?: number }) {
    return this.store.listApprovals(opts);
  }

  approvalDecide(input: { approvalId: string; optionId?: string; data?: Record<string, unknown>; digest: string }) {
    return this.turnEngine.approvalDecide(input);
  }

  auditList(opts?: { projectId?: string; limit?: number }) {
    return this.store.listAudit(opts);
  }

  securityGetState() {
    return {
      emergencyStopped: Boolean(this.store.getKv('security.emergencyStopped', false)),
      activeRuns: this.turnEngine.activeJobSummaries().length,
      pendingApprovals: this.store.countApprovals('pending'),
      permissionModel: 'always-ask-default-plan-only',
      isolationLabel: 'trusted-local',
      isolationDisclosure: 'Kimi built-in tools run on this Mac under your OS user after permission prompts. API/local run_command uses a best-effort macOS sandbox-exec deny-list (blocks Kimia app data and common credential folders, NOT a full VM/container sandbox — network access and other readable paths remain accessible) and fails closed if sandbox-exec is unavailable. Git worktrees isolate git edits only. Modes auto/yolo are blocked by policy.',
    };
  }

  securityEmergencyStop(input?: { reason?: string }): Promise<ReturnType<Orchestrator['securityGetState']> & { cleanupErrors: string[] }> {
    if (this.emergencyStopInFlight) return this.emergencyStopInFlight;
    // Halt scheduling and future work synchronously BEFORE awaiting turn cancellation.
    this.store.setKv('security.emergencyStopped', true);
    this.routines.stop();
    for (const dl of this.routineDeadlines.values()) clearTimeout(dl.timer);
    this.routineDeadlines.clear();

    const cleanupErrors: string[] = [];
    const attempt = async (label: string, fn: () => void | Promise<void>) => {
      try {
        await fn();
      } catch (err) {
        cleanupErrors.push(`${label}: ${(err as Error)?.message || String(err)}`);
      }
    };

    const run = (async () => {
      await Promise.all([
        attempt('gateway_revoke', () => { this.gateway.revokeAll(); }),
        attempt('cu_stop_lease', () => { this.cu.stopLease(); }),
        attempt('browser_stop_leases', () => { this.browserBridge?.stopAllAgentLeases?.(); }),
        attempt('cancel_turns', () => this.turnEngine.cancelAllForEmergencyStop()),
      ]);
      this.store.addAudit({
        actionClass: 'emergency_stop',
        target: 'workspace',
        outcome: cleanupErrors.length ? 'partial_failure' : 'stopped',
        metadata: { reason: input?.reason ?? 'user requested', ...(cleanupErrors.length ? { cleanupErrors } : {}) },
      });
      this.turnEngine.emitStream({ kind: 'run_event', data: { type: 'emergency_stop', active: true } });
      return { ...this.securityGetState(), cleanupErrors };
    })();
    const finalPromise = run.finally(() => {
      if (this.emergencyStopInFlight === finalPromise) this.emergencyStopInFlight = null;
    });
    this.emergencyStopInFlight = finalPromise;
    return finalPromise;
  }

  securityResumeAfterStop() {
    if (this.emergencyStopInFlight) {
      // Never clear the stop flag while an in-flight stop cancellation is still running.
      throw new AppError('EMERGENCY_STOP_IN_PROGRESS', 'Emergency Stop cancellation is still in progress; retry Resume once it completes');
    }
    this.store.setKv('security.emergencyStopped', false);
    this.routines.start();
    this.store.addAudit({ actionClass: 'emergency_resume', target: 'workspace', outcome: 'resumed' });
    this.turnEngine.emitStream({ kind: 'run_event', data: { type: 'emergency_stop', active: false } });
    return this.securityGetState();
  }

  // ---------------------------------------------------------------- Memory

  memoryList(input: { projectId: string; ownerType?: 'agent' | 'project' | 'user'; state?: 'candidate' | 'confirmed' | 'rejected'; query?: string }) {
    return this.store.listMemories(input);
  }

  memoryCreate(input: { projectId: string; ownerType: 'agent' | 'project' | 'user'; ownerId: string; body: string; title: string; visibility: 'private' | 'project' | 'user'; state: 'candidate' | 'confirmed' }) {
    const p = this.store.getProject(input.projectId);
    if (!p) throw new AppError('NOT_FOUND', 'Project not found');
    if (input.ownerType === 'agent') {
      const a = this.store.getAgent(input.ownerId);
      if (!a || a.projectId !== input.projectId) throw new AppError('SCOPE_VIOLATION', 'Memory owner agent does not belong to project');
    }
    const m = this.store.createMemory({
      projectId: input.projectId,
      ownerType: input.ownerType,
      ownerId: input.ownerType === 'project' ? input.projectId : input.ownerId,
      body: input.body,
      title: input.title,
      visibility: input.ownerType === 'project' ? 'project' : input.visibility,
      state: input.state,
      sourceRef: 'user-created',
    });
    this.emitMemory(m.id);
    return m;
  }

  private emitMemory(memoryId: string) {
    const m = this.store.getMemory(memoryId);
    if (m) this.turnEngine.emitStream({ kind: 'memory_upsert', projectId: m.projectId, data: m });
  }

  memoryUpdate(input: { memoryId: string; body: string; title?: string }) {
    const cur = this.store.getMemory(input.memoryId);
    if (!cur) throw new AppError('NOT_FOUND', 'Memory not found');
    const m = this.store.updateMemory(input.memoryId, { body: input.body, title: input.title });
    this.emitMemory(m.id);
    return m;
  }

  memorySetState(input: { memoryId: string; state: 'candidate' | 'confirmed' | 'rejected' }) {
    const cur = this.store.getMemory(input.memoryId);
    if (!cur) throw new AppError('NOT_FOUND', 'Memory not found');
    const m = this.store.updateMemory(input.memoryId, { state: input.state });
    this.store.addAudit({ projectId: m.projectId, actionClass: 'memory_state_change', target: `memory:${m.id}`, outcome: m.state });
    this.emitMemory(m.id);
    return m;
  }

  memoryDelete(input: { memoryId: string }) {
    const m = this.store.getMemory(input.memoryId);
    this.store.deleteMemory(input.memoryId);
    if (m) this.turnEngine.emitStream({ kind: 'memory_upsert', projectId: m.projectId, data: { id: m.id, deleted: true, projectId: m.projectId } });
    return { deleted: true };
  }

  // ---------------------------------------------------------------- Routines

  routinesList(opts?: { projectId?: string }) {
    return this.store.listRoutines(opts?.projectId).map((r) => ({
      ...r,
      missedNote: this.store.getKv<{ at: string; reason: string } | null>(`routine.lastMissed.${r.id}`, null),
      lastFiveRuns: this.store.listRoutineRuns({ routineId: r.id, limit: 5 }),
    }));
  }

  routinePreview(input: { cron: string; timezone: string; count?: number }) {
    return { runs: previewCronRuns(input.cron, input.timezone, input.count ?? 5), timezone: input.timezone };
  }

  routineCreate(input: {
    projectId: string;
    agentId: string;
    name: string;
    prompt: string;
    cron: string;
    timezone: string;
    missedPolicy: 'skip' | 'catch_up_once';
    cooldownMinutes: number;
    maxRunMinutes: number;
    enabled: boolean;
  }) {
    validateCronAndTimezone(input.cron, input.timezone);
    const project = this.store.getProject(input.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    const agent = this.store.getAgent(input.agentId);
    if (!agent || agent.projectId !== project.id) throw new AppError('SCOPE_VIOLATION', 'Routine agent not in project');
    const enabled = Boolean(input.enabled);
    const nextAt = enabled ? nextCronAfter(input.cron, input.timezone, new Date()) : null;
    const r = this.store.createRoutine({
      projectId: project.id,
      agentId: agent.id,
      name: input.name,
      prompt: input.prompt,
      cron: input.cron,
      timezone: input.timezone,
      enabled,
      missedPolicy: input.missedPolicy,
      cooldownMinutes: input.cooldownMinutes,
      maxRunMinutes: input.maxRunMinutes,
      maxCostTokens: null,
      nextAt,
    });
    this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: r.projectId, data: r });
    return r;
  }

  routineUpdate(input: {
    routineId: string;
    patch: {
      name?: string;
      prompt?: string;
      cron?: string;
      timezone?: string;
      missedPolicy?: 'skip' | 'catch_up_once';
      cooldownMinutes?: number;
      maxRunMinutes?: number;
      enabled?: boolean;
    };
  }) {
    const cur = this.store.getRoutine(input.routineId);
    if (!cur) throw new AppError('NOT_FOUND', 'Routine not found');
    const cron = input.patch.cron ?? cur.cron;
    const timezone = input.patch.timezone ?? cur.timezone;
    validateCronAndTimezone(cron, timezone);
    const enabled = input.patch.enabled ?? cur.enabled;
    const nextAt = enabled ? nextCronAfter(cron, timezone, new Date()) : null;
    const r = this.store.updateRoutine(cur.id, { ...input.patch, enabled, nextAt });
    this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: r.projectId, data: r });
    return r;
  }

  routineDelete(input: { routineId: string }) {
    this.store.deleteRoutine(input.routineId);
    return { deleted: true };
  }

  async routineRunNow(input: { routineId: string }) {
    if (this.isEmergencyStopped()) throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop is active. Resume before running routines.');
    if (this.isUpdateMaintenanceMode()) throw new AppError('UPDATE_INSTALL_IN_PROGRESS', 'Maintenance or restore is in progress; routines cannot start right now.');
    const r = this.store.getRoutine(input.routineId);
    if (!r) throw new AppError('NOT_FOUND', 'Routine not found');
    const scheduledAt = new Date().toISOString();
    const claim = this.store.claimRoutineRun({ routineId: r.id, scheduledAt, nextAt: r.nextAt, status: 'started' });
    if (!claim.claimed) throw new AppError('ROUTINE_DUPLICATE_CLAIM', 'Manual routine run collided with an existing claim; retry in a moment');
    if (this.isEmergencyStopped()) {
      this.store.failRoutineRunOccurrence(r.id, scheduledAt, 'Cancelled before routine dispatch: Emergency Stop is active', 'cancelled');
      throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop is active. Resume before running routines.');
    }
    try {
      const taskId = await this.runRoutineTask(r, true, scheduledAt);
      this.store.attachRoutineRunTask(r.id, scheduledAt, taskId);
      if (this.isEmergencyStopped()) {
        this.store.failRoutineRunOccurrence(r.id, scheduledAt, 'Interrupted by Emergency Stop; task was cancelled and will not be replayed', 'cancelled');
        this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: r.projectId, data: this.store.getRoutine(r.id)! });
        throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop became active while the routine was starting; task cancelled');
      }
      this.store.updateRoutine(r.id, { lastRunAt: nowIso(), lastStatus: 'started' });
      const updated = this.store.getRoutine(r.id)!;
      this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: r.projectId, data: updated });
      return { routine: updated, taskId };
    } catch (err) {
      if ((err as { code?: string })?.code !== 'EMERGENCY_STOP_ACTIVE') {
        this.store.failRoutineRunOccurrence(r.id, scheduledAt, (err as Error).message || String(err));
      } else if (this.store.failRoutineRunOccurrence(r.id, scheduledAt, (err as Error).message || 'Emergency Stop is active', 'cancelled')) {
        this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: r.projectId, data: this.store.getRoutine(r.id)! });
      }
      throw err;
    }
  }

  private async runRoutineTask(routine: import('@kimi-bot/protocol').Routine, _manual: boolean, scheduledAtArg?: string): Promise<string> {
    if (this.isEmergencyStopped()) throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop is active. Resume before running routines.');
    if (this.isUpdateMaintenanceMode()) throw new AppError('UPDATE_INSTALL_IN_PROGRESS', 'Maintenance is in progress; routines cannot start right now.');
    const occAt = scheduledAtArg ?? new Date().toISOString();
    const t = await this.taskCreate({
      projectId: routine.projectId,
      agentId: routine.agentId,
      brief: `[Routine: ${routine.name}]\n${routine.prompt}`,
      priority: 40,
      dependsOnIds: [],
      useWorktree: false,
      clientRequestId: `routine-occ:${routine.id}:${occAt}`,
      routineOccurrence: { routineId: routine.id, scheduledAt: occAt },
    });
    if (!this.isEmergencyStopped() && !this.isUpdateMaintenanceMode()) this.scheduleRoutineDeadline(t.id, routine.id, routine.maxRunMinutes, Date.now());
    return t.id;
  }

  private scheduleRoutineDeadline(taskId: string, routineId: string, maxRunMinutes: number, startedAtMs: number): void {
    const prev = this.routineDeadlines.get(taskId);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      void this.checkRoutineDeadline(taskId);
    }, maxRunMinutes * 60_000);
    timer.unref?.();
    this.routineDeadlines.set(taskId, { timer, routineId, startedAtMs, maxRunMinutes });
  }

  async checkRoutineDeadline(taskId: string, nowMs = Date.now()): Promise<boolean> {
    const dl = this.routineDeadlines.get(taskId);
    if (!dl) return false;
    if (nowMs - dl.startedAtMs < dl.maxRunMinutes * 60_000) return false;
    clearTimeout(dl.timer);
    this.routineDeadlines.delete(taskId);
    const t = this.store.getTask(taskId);
    if (!t || ['COMPLETED', 'CANCELLED', 'FAILED', 'NEEDS_REVIEW', 'INTERRUPTED', 'RATE_LIMITED'].includes(t.status)) return false;

    if (t.conversationId) {
      await this.turnEngine.conversationCancel({ conversationId: t.conversationId, agentId: t.agentId }).catch(() => undefined);
    }
    const fresh = this.store.getTask(taskId)!;
    const reason = `Routine exceeded maxRunMinutes (${dl.maxRunMinutes}); run timed out`;
    if (!['CANCELLED', 'INTERRUPTED', 'FAILED', 'COMPLETED'].includes(fresh.status)) {
      try {
        const updated = this.store.updateTask(fresh.id, { status: 'INTERRUPTED', error: reason, finishedAt: nowIso() });
        this.emitTask(updated);
      } catch { /* ignore transition race */ }
    }
    this.store.completeRoutineRunByTask(taskId, 'cancelled', reason);
    const r = this.store.getRoutine(dl.routineId);
    if (r) this.turnEngine.emitStream({ kind: 'routine_upsert', projectId: r.projectId, data: this.store.getRoutine(r.id) });
    this.turnEngine.addNoticeMessage(fresh.conversationId ?? this.ensureTaskConversation(fresh), reason, { type: 'routine_max_run_minutes', taskId: fresh.id });
    return true;
  }

  routineRunsList(opts?: { routineId?: string; limit?: number }) {
    return this.store.listRoutineRuns(opts);
  }

  // ---------------------------------------------------------------- Skills & MCP

  private projectRootFor(projectId?: string | null): string | null {
    if (!projectId) return null;
    const project = this.store.getProject(projectId);
    if (!project || !project.repos.length) return null;
    return findProjectRoot(project.repos[0].canonicalPath);
  }

  skillsList(opts?: { projectId?: string }) {
    const projectRoot = this.projectRootFor(opts?.projectId);
    const installs = this.store.listSkillInstalls();
    const skills = this.skills.listSkills(projectRoot, installs);
    const enriched = skills.map((s) => {
      const enabledScopes: string[] = [];
      for (const inst of installs) {
        if (inst.skillName !== s.name) continue;
        try {
          const real = canonicalExisting(inst.targetPath);
          const srcReal = canonicalExisting(s.sourcePath);
          if (real === srcReal || path.dirname(real) === srcReal) {
            enabledScopes.push(inst.scope === 'user' ? 'user' : `project:${inst.projectId}`);
          }
        } catch {
          // stale install link; ignored
        }
      }
      // Also user skills already in native directories are active by default in Kimi (user tier).
      if (s.scope === 'user' && !s.managedByApp && (s.sourcePath.startsWith(this.skills.userKimiSkillsDir) || s.sourcePath.startsWith(this.skills.userAgentsSkillsDir))) {
        enabledScopes.push('user-native');
      }
      return { ...s, enabledScopes: [...new Set(enabledScopes)] };
    });
    return enriched;
  }

  skillImport(_input?: unknown) {
    throw new AppError('MAIN_PICKER_REQUIRED', 'Import must be triggered with a native file/directory picker');
  }

  skillImportFromPath(sourcePath: string) {
    return this.skills.importFromSource(sourcePath);
  }

  skillApprove(input: { skillId: string }) {
    return this.skills.approveStaged(input.skillId);
  }

  skillReadFile(input: { skillId: string; relativePath: string; projectId?: string }) {
    return this.skills.readSkillFile(input.skillId, input.relativePath, this.projectRootFor(input.projectId));
  }

  skillSetEnabled(input: { skillId: string; scope: 'project' | 'user'; projectId?: string; enabled: boolean }) {
    const projectRoot = this.projectRootFor(input.projectId);
    const skill = this.skills.findSkillById(input.skillId, projectRoot);
    if (input.scope === 'project' && !input.projectId) throw new AppError('PROJECT_REQUIRED', 'Select a project scope');
    const dest = this.skills.setEnabled(skill, input.scope, { projectRoot, projectId: input.projectId, enabled: input.enabled });
    if (input.enabled) {
      this.store.recordSkillInstall({ skillName: skill.name, scope: input.scope, projectId: input.scope === 'project' ? input.projectId : null, targetPath: dest });
    } else {
      this.store.removeSkillInstall(dest);
    }
    this.store.addAudit({ projectId: input.projectId ?? null, actionClass: 'skill_enablement', target: skill.name, outcome: input.enabled ? 'enabled' : 'disabled' });
    return { enabled: input.enabled, targetPath: dest };
  }

  skillDeleteStaged(input: { skillId: string }) {
    const skill = this.skills.findSkillById(input.skillId, null);
    for (const inst of this.store.listSkillInstalls()) {
      if (inst.skillName === skill.name && inst.targetPath) {
        try {
          this.skills.setEnabled(skill, inst.scope === 'user' ? 'user' : 'project', { projectId: inst.projectId ?? undefined, enabled: false });
        } catch {
          // only owned symlinks removed; ignore others
        }
        this.store.removeSkillInstall(inst.targetPath);
      }
    }
    this.skills.deleteStaged(input.skillId);
    return { deleted: true };
  }

  skillWriteCustom(input: { name: string; description: string; body: string; approve: boolean }) {
    const s = this.skills.writeCustomSkill(input.name, input.description, input.body, input.approve);
    if (input.approve) {
      // Store SKILL.md inside approved library dir; allow enabling after explicit call.
    }
    return s;
  }

  async skillReplayWorkflow(input: { skillId: string; tabId: string; confirmed: true }) {
    if (input.confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Replay requires explicit user confirmation');
    if (!this.browserBridge) throw new AppError('BROWSER_UNAVAILABLE', 'Browser bridge not available');
    const skill = this.skills.findSkillById(input.skillId, null);
    const md = fs.readFileSync(path.join(skill.sourcePath, 'SKILL.md'), 'utf8');
    const m = md.match(/```json\s*([\s\S]*?)```/);
    if (!m) throw new AppError('WORKFLOW_SKILL_INVALID', 'Skill does not contain a recorded workflow JSON block');
    const steps = JSON.parse(m[1]) as Array<Record<string, unknown>>;
    if (!Array.isArray(steps) || steps.length > 200) throw new AppError('WORKFLOW_STEPS_INVALID', 'Invalid workflow steps');
    this.store.addAudit({ actionClass: 'workflow_replay', target: skill.name, outcome: 'started', metadata: { tabId: input.tabId, stepCount: steps.length } });
    return this.browserBridge.replayWorkflow(input.tabId, steps);
  }

  mcpList(opts?: { projectId?: string }) {
    return this.store.listMcpServers(opts?.projectId).map(publicMcpServer);
  }

  /** Idempotent startup migration of plaintext MCP env/header secrets written by older versions into Keychain-backed blobs. */
  migrateLegacyMcpSecrets(): { migratedServers: number; migratedSecrets: number; deferred: boolean } {
    const rows = this.store.db.all('SELECT id, project_id, transport_json, last_error FROM mcp_servers');
    let migratedServers = 0;
    let migratedSecrets = 0;
    let deferred = false;
    for (const r of rows) {
      let transport: McpTransport;
      try { transport = JSON.parse(String(r.transport_json)) as McpTransport; } catch { continue; }
      const plainEntries = findPlaintextMcpSecrets(transport);
      if (!plainEntries.length) continue;
      if (!this.secretCipher || !this.secretCipher.isAvailable()) {
        deferred = true;
        continue; // publicMcpTransport still masks these sensitive keys in IPC/UI while deferred
      }
      const plaintextValues = plainEntries.map((x) => x.value);
      const oldError = (r.last_error as string | null) ?? null;
      try {
        this.store.db.tx(() => {
          // sealMcpTransportForStorage runs in a nested savepoint inside this outer tx, keeping row + blobs atomic.
          const sealed = sealMcpTransportForStorage({ transport, previous: transport, store: this.store, cipher: this.secretCipher });
          const newError = oldError ? redactSecretsInText(oldError, plaintextValues) : null;
          this.store.db.run('UPDATE mcp_servers SET transport_json = ?, last_error = ?, updated_at = ? WHERE id = ?', JSON.stringify(sealed), newError, nowIso(), String(r.id));
        });
      } catch (err) {
        // Outer tx rolled back completely for this row; keep startup alive and migrate other rows. Never log plaintext secrets.
        const safeMsg = redactSecretsInText((err as Error)?.message ?? String(err), plaintextValues);
        this.store.addAudit({ actionClass: 'mcp_legacy_secrets_migration', target: String(r.id), outcome: 'row_failed_rolled_back', metadata: { error: safeMsg } });
        continue;
      }
      migratedServers++;
      migratedSecrets += plainEntries.length;
    }
    if (migratedServers > 0) {
      // Purge freelist / WAL remnants of overwritten plaintext pages so binary DB and fresh backups contain no old secrets.
      try {
        this.store.db.exec('PRAGMA secure_delete = ON;');
        this.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        this.store.db.exec('VACUUM;');
        this.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch (err) {
        this.store.addAudit({ actionClass: 'mcp_secret_vacuum_warning', target: 'mcp_servers', outcome: 'vacuum_deferred', metadata: { message: String((err as Error).message).slice(0, 200) } });
      }
      this.store.addAudit({ actionClass: 'mcp_legacy_secrets_migrated', target: 'mcp_servers', outcome: 'migrated_to_encrypted_store', metadata: { servers: migratedServers, secrets: migratedSecrets } });
    }
    if (deferred) {
      this.store.addAudit({ actionClass: 'mcp_legacy_secrets_migration', target: 'mcp_servers', outcome: 'deferred_cipher_unavailable' });
    }
    return { migratedServers, migratedSecrets, deferred };
  }

  mcpUpsert(input: { id?: string; name: string; scope: 'project' | 'global'; projectId?: string | null; transport: McpTransport }) {
    if (input.scope === 'project' && !input.projectId) throw new AppError('PROJECT_REQUIRED', 'Project MCP server requires projectId');
    if (input.transport.type === 'stdio') {
      // Validate executable existence or path-lookup possible; never auto-start untrusted server.
      if (!input.transport.command.trim()) throw new AppError('MCP_COMMAND_REQUIRED', 'stdio MCP server requires a command');
    } else {
      const u = new URL(input.transport.url);
      if (!['http:', 'https:'].includes(u.protocol)) throw new AppError('MCP_URL_INVALID', 'MCP URL must use http/https');
    }

    const existing = input.id ? this.store.getMcpServer(input.id) : null;
    const prevPlain = existing ? resolveMcpTransportSecrets(existing.transport, this.store, this.secretCipher) : null;
    let transportChanged = true;
    const saved = this.store.db.tx(() => {
      const sealedTransport = sealMcpTransportForStorage({ transport: input.transport, previous: existing?.transport ?? null, store: this.store, cipher: this.secretCipher });
      const nextPlain = resolveMcpTransportSecrets(sealedTransport, this.store, this.secretCipher);
      transportChanged = prevPlain ? JSON.stringify(sortTransportMaps(prevPlain)) !== JSON.stringify(sortTransportMaps(nextPlain)) : true;
      const def = {
        id: existing?.id ?? input.id ?? newId(),
        name: input.name.trim().slice(0, 100),
        scope: input.scope,
        projectId: input.scope === 'global' ? null : input.projectId ?? null,
        transport: sealedTransport,
        // Any transport or secret edit revokes trust until tested and explicitly approved again.
        enabled: !existing || transportChanged ? false : existing.enabled,
        trusted: !existing || transportChanged ? false : existing.trusted,
        lastStatus: !existing || transportChanged ? ('never-tested' as const) : existing.lastStatus,
        lastError: !existing || transportChanged ? null : existing.lastError,
        tools: !existing || transportChanged ? [] : existing.tools,
      };
      return this.store.upsertMcpServer(def);
    });
    this.mcpTestGenerations.set(saved.id, (this.mcpTestGenerations.get(saved.id) ?? 0) + 1);
    if (existing && transportChanged) this.revokeLiveMcpSessions(saved.projectId);
    const pub = publicMcpServer(saved);
    this.turnEngine.emitStream({ kind: 'mcp_upsert', projectId: saved.projectId, data: pub });
    return pub;
  }

  mcpDelete(input: { mcpId: string }) {
    this.mcpTestGenerations.set(input.mcpId, (this.mcpTestGenerations.get(input.mcpId) ?? 0) + 1);
    const existing = this.store.getMcpServer(input.mcpId);
    if (existing) {
      this.store.db.tx(() => {
        this.store.deleteSecretBlobsForRefs(extractSecretRefs(existing.transport));
        this.store.deleteMcpServer(input.mcpId);
      });
      this.revokeLiveMcpSessions(existing.projectId);
    }
    return { deleted: true };
  }

  private mcpTransportRevision(transport: McpTransport): string {
    return crypto.createHash('sha256').update(JSON.stringify(sortTransportMaps(transport))).digest('hex');
  }

  async mcpTest(input: { mcpId: string }, testFn: typeof testMcpConnection = testMcpConnection) {
    const def = this.store.getMcpServer(input.mcpId);
    if (!def) throw new AppError('NOT_FOUND', 'MCP server definition not found');
    const gen = (this.mcpTestGenerations.get(input.mcpId) ?? 0) + 1;
    this.mcpTestGenerations.set(input.mcpId, gen);
    const transportRev = this.mcpTransportRevision(def.transport);
    const resolved = resolveMcpTransportSecrets(def.transport, this.store, this.secretCipher);
    const secretVals = collectPlaintextSecrets(resolved);
    const res = await testFn(resolved);
    res.error = res.error ? redactSecretsInText(res.error, secretVals) : null;

    const current = this.store.getMcpServer(input.mcpId);
    if (!current) {
      // Never re-insert or overwrite a deleted definition; return stale result without persisting.
      return { server: null, result: res, stale: true };
    }
    const curRev = this.mcpTransportRevision(current.transport);
    if (this.mcpTestGenerations.get(input.mcpId) !== gen || curRev !== transportRev) {
      this.store.addAudit({
        projectId: current.projectId, actionClass: 'mcp_connection_test', target: current.name,
        outcome: 'stale_ignored', metadata: { mcpId: current.id },
      });
      return { server: publicMcpServer(current), result: res, stale: true };
    }

    // Apply only test status fields onto the CURRENT row (preserve transport, encryption refs, trust, enablement, name).
    const updated = this.store.upsertMcpServer({
      ...current,
      lastStatus: res.ok ? 'ok' : 'failed',
      lastError: res.error,
      tools: res.tools,
    });
    this.store.addAudit({ projectId: current.projectId, actionClass: 'mcp_connection_test', target: current.name, outcome: res.ok ? 'ok' : 'failed' });
    const pub = publicMcpServer(updated);
    this.turnEngine.emitStream({ kind: 'mcp_upsert', projectId: updated.projectId, data: pub });
    return { server: pub, result: res, stale: false };
  }

  mcpSetEnabled(input: { mcpId: string; enabled: boolean; trustConfirmed: boolean }) {
    const def = this.store.getMcpServer(input.mcpId);
    if (!def) throw new AppError('NOT_FOUND', 'MCP server not found');
    if (input.enabled) {
      if (def.lastStatus !== 'ok') throw new AppError('MCP_NOT_VERIFIED', 'Test connection successfully before enabling an MCP server');
      if (input.trustConfirmed !== true) throw new AppError('TRUST_CONFIRMATION_REQUIRED', 'Explicit trust confirmation is required to enable executable MCP code');
    }
    const updated = this.store.upsertMcpServer({ ...def, enabled: input.enabled, trusted: input.enabled ? true : def.trusted });
    if (!input.enabled) this.revokeLiveMcpSessions(def.projectId);
    this.store.addAudit({ projectId: def.projectId, actionClass: 'mcp_enablement', target: def.name, outcome: input.enabled ? 'enabled' : 'disabled' });
    const pub = publicMcpServer(updated);
    this.turnEngine.emitStream({ kind: 'mcp_upsert', projectId: updated.projectId, data: pub });
    return pub;
  }

  private revokeLiveMcpSessions(projectId: string | null): void {
    if (projectId) {
      this.gateway.revokeForProject(projectId);
      void this.turnEngine.closeSessionsForProject(projectId).catch(() => undefined);
    } else {
      this.gateway.revokeAll();
      for (const p of this.store.listProjects(true)) void this.turnEngine.closeSessionsForProject(p.id).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- Browser & Terminal & CU & Files

  setBrowserBridgeForBrowser(bridge: BrowserBridge | null): void {
    this.browserBridge = bridge;
  }

  private requireBrowserBridge(): BrowserBridge {
    if (!this.browserBridge) throw new AppError('BROWSER_UNAVAILABLE', 'Browser workspace is not initialized in this runtime');
    return this.browserBridge;
  }

  async browserProxyInvoke(method: string, payload: Record<string, unknown>): Promise<unknown> {
    const b = this.browserBridge as unknown as Record<string, ((args: Record<string, unknown>) => unknown) | undefined> | null;
    if (!b || typeof b[method] !== 'function') throw new AppError('BROWSER_UNAVAILABLE', `Browser method ${method} not available`);
    return await (b[method] as (args: Record<string, unknown>) => unknown)(payload);
  }

  terminalList(opts?: { projectId?: string }) {
    const userTerms = this.turnEngine.terminals.list().filter((t) => t.kind === 'user_terminal');
    const termMeta = this.store.getKv<Record<string, string>>('terminal.projectMap', {});
    return userTerms.filter((t) => !opts?.projectId || termMeta[t.id] === opts.projectId);
  }

  terminalCreate(input: { projectId: string; cwd?: string; repoId?: string }) {
    const project = this.store.getProject(input.projectId);
    if (!project || project.repos.length === 0) throw new AppError('NO_WORKSPACE', 'Project needs a workspace folder to open a terminal');
    const roots = project.repos.map((r) => r.canonicalPath);
    const base = input.repoId ? project.repos.find((r) => r.id === input.repoId)?.canonicalPath ?? roots[0] : roots[0];
    const cwd = input.cwd ? assertWithinScope(path.resolve(base, input.cwd), roots) : base;
    const term = this.turnEngine.terminals.create({
      kind: 'user_terminal',
      cwd,
      allowedRoots: roots,
      ptyHelperPath: this.ptyHelperPathValue(),
      title: `zsh (${path.basename(cwd)})`,
    });
    const map = this.store.getKv<Record<string, string>>('terminal.projectMap', {});
    map[term.id] = input.projectId;
    this.store.setKv('terminal.projectMap', map);
    return term;
  }

  private ptyHelperPathValue(): string | null {
    const candidates = [
      path.resolve(process.cwd(), 'resources/native/kb-pty'),
      path.join(this.appDataDir, 'native', 'kb-pty'),
      process.env.KB_NATIVE_DIR ? path.join(process.env.KB_NATIVE_DIR, 'kb-pty') : '',
    ].filter(Boolean);
    for (const c of candidates) if (fs.existsSync(c)) return c;
    return null;
  }

  terminalWrite(input: { terminalId: string; data: string }) {
    const t = this.turnEngine.terminals.list().find((x) => x.id === input.terminalId && x.kind === 'user_terminal');
    if (!t) throw new AppError('TERMINAL_NOT_FOUND', 'User terminal not found');
    this.turnEngine.terminals.write(input.terminalId, input.data);
    return { ok: true };
  }

  terminalResize(input: { terminalId: string; cols: number; rows: number }) {
    this.turnEngine.terminals.resize(input.terminalId, input.cols, input.rows);
    return { ok: true };
  }

  terminalKill(input: { terminalId: string }) {
    const t = this.turnEngine.terminals.list().find((x) => x.id === input.terminalId && x.kind === 'user_terminal');
    if (t) this.turnEngine.terminals.release(input.terminalId);
    const map = this.store.getKv<Record<string, string>>('terminal.projectMap', {});
    if (map[input.terminalId]) {
      delete map[input.terminalId];
      this.store.setKv('terminal.projectMap', map);
    }
    return { ok: true };
  }

  private resolveValidatedAttachments(projectId: string, attachmentIds: string[]) {
    if (attachmentIds.length > 20) throw new AppError('TOO_MANY_ATTACHMENTS', 'Select up to 20 attachments at a time');
    const artifacts: Artifact[] = [];
    const blocks: ContentBlock[] = [];
    const allowedRoot = path.join(canonicalExisting(this.appDataDir), 'attachments', projectId);
    for (const id of attachmentIds) {
      const art = this.store.getArtifact(id);
      if (!art) throw new AppError('ATTACHMENT_INVALID', `Attachment '${id}' does not exist`);
      if (art.projectId !== projectId) throw new AppError('SCOPE_VIOLATION', 'Attachment belongs to another project');
      if (!art.canonicalPath || !fs.existsSync(art.canonicalPath)) throw new AppError('ATTACHMENT_FILE_MISSING', `Attachment file for '${art.name}' is missing on disk`);
      const canonical = canonicalExisting(art.canonicalPath);
      assertWithinScope(canonical, [allowedRoot]);
      const st = fs.statSync(canonical);
      if (!st.isFile()) throw new AppError('ATTACHMENT_INVALID', `Attachment '${art.name}' is not a regular file`);
      artifacts.push(art);
      blocks.push({ type: 'resource_link', uri: pathToFileURL(canonical).href, name: art.name, mimeType: art.contentType });
    }
    const contextText = artifacts.length
      ? `Attached files (readable via workspace/attachment file tools):\n${artifacts.map((a) => `- ${canonicalExisting(a.canonicalPath)} (${a.contentType}, ${a.sizeBytes} bytes)`).join('\n')}`
      : '';
    return { artifacts, blocks, contextText };
  }

  private isOwnedAttachmentInProject(art: Artifact, projectId: string): boolean {
    try {
      if (art.provenance !== 'user-attachment' || art.projectId !== projectId || !art.canonicalPath) return false;
      if (!fs.existsSync(art.canonicalPath)) return false;
      const root = path.join(canonicalExisting(this.appDataDir), 'attachments', projectId);
      const canonical = canonicalExisting(art.canonicalPath);
      assertWithinScope(canonical, [root]);
      return fs.statSync(canonical).isFile();
    } catch {
      return false;
    }
  }

  private taskBriefWithAttachments(task: Task): string {
    const arts = this.store.listArtifacts({ taskId: task.id }).filter((a) => this.isOwnedAttachmentInProject(a, task.projectId));
    if (!arts.length) return task.brief;
    return `${task.brief}\n\nAttached files (readable via workspace/attachment file tools):\n${arts.map((a) => `- ${canonicalExisting(a.canonicalPath)} (${a.contentType}, ${a.sizeBytes} bytes)`).join('\n')}`;
  }

  private attachmentBlocksForTask(taskId: string, projectId: string): ContentBlock[] | undefined {
    const arts = this.store.listArtifacts({ taskId }).filter((a) => this.isOwnedAttachmentInProject(a, projectId));
    if (!arts.length) return undefined;
    return arts.map((a) => ({ type: 'resource_link', uri: pathToFileURL(canonicalExisting(a.canonicalPath)).href, name: a.name, mimeType: a.contentType }));
  }

  importAttachments(input: { projectId: string; conversationId?: string; paths: string[] }): Artifact[] {
    const project = this.store.getProject(input.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    if (input.paths.length > 20) throw new AppError('TOO_MANY_FILES', 'Select up to 20 attachments at a time');
    const root = path.join(this.appDataDir, 'attachments', project.id);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const out: Artifact[] = [];
    for (const p of input.paths) {
      const src = canonicalExisting(p);
      const st = fs.statSync(src);
      if (!st.isFile()) continue;
      if (st.size > 25 * 1024 * 1024) throw new AppError('ATTACHMENT_TOO_LARGE', `Attachment ${path.basename(src)} exceeds 25 MB limit`);
      const ext = path.extname(src).toLowerCase();
      const mime = guessMime(ext);
      const id = newId();
      const destName = `${id.slice(0, 8)}-${path.basename(src).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)}`;
      const dest = path.join(root, destName);
      fs.copyFileSync(src, dest);
      fs.chmodSync(dest, 0o600);
      const sha256 = hashFileSha256Sync(dest);
      out.push(this.store.insertArtifact({
        projectId: project.id,
        conversationId: input.conversationId ?? null,
        taskId: null,
        name: path.basename(src),
        canonicalPath: dest,
        contentType: mime,
        sizeBytes: st.size,
        sha256,
        provenance: 'user-attachment',
      }));
    }
    return out;
  }

  importAttachmentData(input: { projectId: string; conversationId?: string; name: string; dataBase64: string }): Artifact {
    const project = this.store.getProject(input.projectId);
    if (!project) throw new AppError('NOT_FOUND', 'Project not found');
    const cleanName = path.basename(input.name).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'paste-image.png';
    const ext = path.extname(cleanName).toLowerCase();
    const allowed = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.txt', '.md', '.json', '.csv', '.pdf']);
    const safeExt = allowed.has(ext) ? ext : '.png';
    const finalName = ext === safeExt ? cleanName : `${cleanName.replace(/\.[^.]*$/, '')}${safeExt}`;
    const buf = Buffer.from(input.dataBase64, 'base64');
    if (!buf.length) throw new AppError('EMPTY_ATTACHMENT', 'Pasted attachment data is empty');
    if (buf.length > 15 * 1024 * 1024) throw new AppError('ATTACHMENT_TOO_LARGE', 'Pasted attachment exceeds 15 MB limit');
    const root = path.join(this.appDataDir, 'attachments', project.id);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const id = newId();
    const dest = path.join(root, `${id.slice(0, 8)}-${finalName}`);
    fs.writeFileSync(dest, buf, { mode: 0o600 });
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    return this.store.insertArtifact({
      projectId: project.id,
      conversationId: input.conversationId ?? null,
      taskId: null,
      name: finalName,
      canonicalPath: dest,
      contentType: guessMime(safeExt),
      sizeBytes: buf.length,
      sha256,
      provenance: 'user-attachment',
    });
  }

  artifactList(opts?: { projectId?: string; conversationId?: string; taskId?: string }) {
    return this.store.listArtifacts(opts);
  }

  private assertArtifactAccess(artifactId: string, opts?: { projectId?: string; requireFile?: boolean }) {
    const art = this.store.getArtifact(artifactId);
    if (!art) throw new AppError('NOT_FOUND', 'Artifact not found');
    if (opts?.projectId && art.projectId !== opts.projectId) {
      throw new AppError('SCOPE_VIOLATION', 'Artifact belongs to a different project');
    }
    const appRoot = canonicalExisting(this.appDataDir);
    // Validate app-owned path containment on both stored path and resolved realpath so symlinks cannot escape.
    assertWithinScope(art.canonicalPath, [appRoot]);
    const requireFile = opts?.requireFile !== false;
    if (!fs.existsSync(art.canonicalPath)) {
      if (!requireFile) return { art, canonical: art.canonicalPath, st: null as fs.Stats | null };
      throw new AppError('FILE_MISSING', 'Artifact file was moved or deleted');
    }
    const canonical = canonicalExisting(art.canonicalPath);
    assertWithinScope(canonical, [appRoot]);
    const st = fs.statSync(canonical);
    if (requireFile && !st.isFile()) throw new AppError('ATTACHMENT_INVALID', 'Artifact target is not a regular file');
    return { art, canonical, st };
  }

  validateArtifactForAction(artifactId: string, op: 'preview' | 'export' | 'delete', projectId?: string): Artifact {
    return this.assertArtifactAccess(artifactId, { projectId, requireFile: op !== 'delete' }).art;
  }

  artifactPreview(input: { artifactId: string; projectId?: string }) {
    const { art, canonical, st } = this.assertArtifactAccess(input.artifactId, { projectId: input.projectId, requireFile: true });
    const size = st!.size;
    if (size > 8 * 1024 * 1024) return { type: 'too_large' as const, sizeBytes: size, path: canonical, name: art.name };
    if (art.contentType.startsWith('image/')) {
      const buf = fs.readFileSync(canonical);
      return { type: 'image' as const, dataUrl: `data:${art.contentType};base64,${buf.toString('base64')}`, name: art.name };
    }
    // Text/binary preview reads a bounded prefix (1MB covers 200k UTF-8 chars) rather than a full multi-MB file.
    const readCap = Math.min(size, 1024 * 1024);
    const fd = fs.openSync(canonical, 'r');
    let prefix: Buffer;
    try {
      const tmp = Buffer.allocUnsafe(readCap);
      let pos = 0;
      while (pos < readCap) {
        const n = fs.readSync(fd, tmp, pos, readCap - pos, pos);
        if (n <= 0) break;
        pos += n;
      }
      prefix = tmp.subarray(0, pos);
    } finally {
      fs.closeSync(fd);
    }
    if (!prefix.includes(0)) {
      return { type: 'text' as const, text: prefix.toString('utf8').slice(0, 200_000), name: art.name };
    }
    return { type: 'binary' as const, sizeBytes: size, path: canonical, name: art.name };
  }

  artifactExport(input: { artifactId: string; destPath: string; overwriteConfirmed?: boolean; projectId?: string }) {
    const { art, canonical } = this.assertArtifactAccess(input.artifactId, { projectId: input.projectId, requireFile: true });
    if (typeof input.destPath !== 'string' || !input.destPath.trim()) {
      throw new AppError('DESTINATION_REQUIRED', 'An explicit destination path is required to export an artifact');
    }
    const dest = path.resolve(input.destPath);
    // Never allow exporting over app-owned attachment storage or overwriting an existing target without consent.
    const attachmentsRoot = path.join(canonicalExisting(this.appDataDir), 'attachments');
    if (isPathInside(canonicalTarget(dest), canonicalExisting(attachmentsRoot))) {
      throw new AppError('SCOPE_VIOLATION', 'Export destination must not be inside app-owned attachment storage');
    }
    const destExists = fs.existsSync(dest);
    if (destExists && !input.overwriteConfirmed) {
      throw new AppError('OVERWRITE_CONFIRMATION_REQUIRED', 'Destination file already exists; explicit overwrite confirmation is required');
    }
    const tmp = `${dest}.partial-${crypto.randomUUID()}`;
    try {
      fs.copyFileSync(canonical, tmp);
      fs.renameSync(tmp, dest);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore temp cleanup */ }
      throw err;
    }
    this.store.addAudit({ projectId: art.projectId, actionClass: 'artifact_export', target: art.name, outcome: 'ok' });
    return { exportedTo: dest };
  }

  artifactDelete(input: { artifactId: string; projectId?: string }) {
    const { art, canonical } = this.assertArtifactAccess(input.artifactId, { projectId: input.projectId, requireFile: false });
    if (fs.existsSync(canonical)) {
      const st = fs.lstatSync(canonical);
      if (st.isFile() && !st.isSymbolicLink()) fs.rmSync(canonical, { force: true });
    }
    this.store.deleteArtifact(art.id);
    this.store.addAudit({ projectId: art.projectId, actionClass: 'artifact_delete', target: art.name, outcome: 'ok' });
    return { deleted: true };
  }

  workspaceFilesList(input: { projectId: string; relativePath: string }) {
    const project = this.store.getProject(input.projectId);
    if (!project || project.repos.length === 0) return [];
    const root = canonicalExisting(project.repos[0].canonicalPath);
    const target = input.relativePath === '.' ? root : resolveRelativeInRoot(root, input.relativePath);
    const entries = fs.readdirSync(target, { withFileTypes: true });
    const out = entries
      .filter((e) => e.name !== '.git')
      .slice(0, 500)
      .map((e) => {
        const full = path.join(target, e.name);
        let size = 0;
        let kind: 'file' | 'directory' | 'other' = 'other';
        try {
          if (e.isDirectory()) kind = 'directory';
          else if (e.isFile()) {
            kind = 'file';
            size = fs.statSync(full).size;
          }
        } catch {
          // ignore stat errors on entries
        }
        return { name: e.name, relativePath: path.relative(root, full), kind, sizeBytes: size };
      })
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1));
    return out;
  }

  workspaceFileRead(input: { projectId: string; relativePath: string }) {
    const project = this.store.getProject(input.projectId);
    if (!project || project.repos.length === 0) throw new AppError('NO_WORKSPACE', 'Project has no repository root');
    const root = canonicalExisting(project.repos[0].canonicalPath);
    const target = resolveRelativeInRoot(root, input.relativePath);
    const st = fs.statSync(target);
    if (!st.isFile()) throw new AppError('NOT_A_FILE', 'Selected path is not a regular file');
    if (st.size > 512 * 1024) throw new AppError('TOO_LARGE', 'File exceeds 512 KB preview limit');
    const buf = fs.readFileSync(target);
    if (buf.includes(0)) throw new AppError('BINARY_FILE', 'Binary files cannot be previewed as text');
    return { relativePath: input.relativePath, content: buf.toString('utf8'), sizeBytes: st.size };
  }

  async cuStatus() {
    const st = await this.cu.status();
    if (this.cu.getLease() && (!st.accessibility || !st.screenRecording)) {
      const l = this.cu.getLease()!;
      this.cu.stopLease();
      this.store.addAudit({ projectId: l.projectId, actionClass: 'cu_lease_revoked', target: l.targetName, outcome: 'macos_permission_revoked' });
      this.turnEngine.emitStream({ kind: 'cu_event', data: { type: 'lease_revoked', reason: 'macOS permission revoked' } });
    }
    return { ...st, lease: this.cu.getLease(), log: this.cu.getLog() };
  }

  async cuRequestAccess(input: { kind: 'accessibility' | 'screen' }) {
    await this.cu.requestAccess(input.kind);
    return this.cuStatus();
  }

  async cuStartLease(input: { projectId: string; targetName: string; maxMinutes: number; confirmed: true }) {
    if (input.confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Computer Use requires explicit consent');
    if (!this.store.getProject(input.projectId)) throw new AppError('NOT_FOUND', 'Project not found');
    if (this.store.getKv('security.emergencyStopped', false)) throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop is active');
    const lease = await this.cu.startLease(input);
    this.store.addAudit({ projectId: input.projectId, actionClass: 'cu_lease_start', target: input.targetName, outcome: 'active', metadata: { pid: lease.pid, windowId: lease.windowId } });
    this.turnEngine.emitStream({ kind: 'cu_event', data: { type: 'lease_started', lease } });
    return lease;
  }

  cuStopLease() {
    this.cu.stopLease();
    this.store.addAudit({ actionClass: 'cu_lease_stop', target: 'computer-use', outcome: 'stopped' });
    this.turnEngine.emitStream({ kind: 'cu_event', data: { type: 'lease_stopped' } });
    return { stopped: true };
  }

  async cuStep(input: { action: 'screenshot' | 'move' | 'click' | 'type' | 'key'; x?: number; y?: number; text?: string; button?: 'left' | 'right'; key?: string }) {
    if (this.store.getKv('security.emergencyStopped', false)) {
      this.cu.stopLease();
      throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency Stop is active; Computer Use lease revoked and actions are disabled.');
    }
    try {
      const res = await this.cu.executeStep(input.action, input, path.join(this.appDataDir, 'screenshots', 'cu'));
      let dataUrl: string | undefined;
      if (res.outputPath && fs.existsSync(res.outputPath)) {
        const buf = fs.readFileSync(res.outputPath);
        dataUrl = `data:image/png;base64,${buf.toString('base64')}`;
      }
      const lease = this.cu.getLease();
      this.turnEngine.emitStream({ kind: 'cu_event', data: { type: 'step', action: input.action, result: res.message, log: this.cu.getLog(), lease } });
      return { ...res, dataUrl, bounds: lease?.bounds ?? null };
    } catch (err) {
      const lease = this.cu.getLease();
      this.turnEngine.emitStream({ kind: 'cu_event', data: { type: 'step_error', action: input.action, error: (err as Error).message, log: this.cu.getLog(), lease } });
      throw err;
    }
  }

  // ---------------------------------------------------------------- Diagnostics, backup, lifecycle

  appGetState() {
    if (this.restoreClosedForRelaunch && this.preRestoreAppState) {
      return { ...this.preRestoreAppState, activeRuns: 0, activeJobSummaries: [], queuedJobs: 0, openingJobs: 0, pendingApprovals: 0 };
    }
    const settings = this.store.getSettings();
    return {
      version: this.appVersion,
      appDataDir: this.appDataDir,
      backgroundModeEnabled: settings.backgroundModeEnabled,
      launchAtLogin: settings.launchAtLogin,
      activeRuns: this.turnEngine.activeJobSummaries().length,
      activeJobSummaries: this.turnEngine.activeJobSummaries(),
      queuedJobs: this.turnEngine.queuedJobCount(),
      openingJobs: this.turnEngine.openingJobCount(),
      pendingApprovals: this.store.countApprovals('pending'),
      emergencyStopped: Boolean(this.store.getKv('security.emergencyStopped', false)),
      latestSeq: Number(this.store.db.get('SELECT COALESCE(MAX(seq),0) AS s FROM events')?.s ?? 0),
      schemaVersion: this.db.schemaVersion,
      sleepDisclosure: 'Background execution runs only while this Mac is awake and powered on (or on AC power without sleep). Sleeping or shutting down stops local engine execution; missed routines follow their configured missed-run policy.',
    };
  }

  async appExportDiagnostics(input?: { includeConversationTitles?: boolean }) {
    const outDir = path.join(this.appDataDir, 'exports');
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const dest = path.join(outDir, `kimi-bot-diagnostics-${Date.now()}.tar.gz`);
    return exportSanitizedDiagnostics(this.store, dest, {
      includeConversationTitles: input?.includeConversationTitles,
      appVersion: this.appVersion,
      engineInfo: { path: this.turnEngine.engineStatus.path, version: this.turnEngine.engineStatus.version, authState: this.turnEngine.engineStatus.authState },
    });
  }

  async appCreateBackup(input?: { customDir?: string; useDefaultLocation?: boolean; canceled?: boolean }): Promise<{ path: string; sha256: string; sizeBytes: number; outcome: 'completed' | 'cancelled'; canceled: boolean; coverageNote: string }> {
    if (input?.canceled) return { path: '', sha256: '', sizeBytes: 0, outcome: 'cancelled', canceled: true, coverageNote: BACKUP_COVERAGE_NOTE };
    let custom: string | undefined;
    if (input?.customDir && input.useDefaultLocation !== true) {
      const dir = canonicalExisting(input.customDir);
      if (!fs.statSync(dir).isDirectory()) throw new AppError('INVALID_BACKUP_DIR', 'Backup destination must be an existing folder');
      custom = path.join(dir, `kimi-bot-backup-${Date.now()}.sqlite`);
    }
    const b = await createBackupFile(this.db, this.appDataDir, custom);
    return { ...b, outcome: 'completed', canceled: false, coverageNote: BACKUP_COVERAGE_NOTE };
  }

  appListBackups() {
    return listBackupFiles(this.appDataDir);
  }

  appDryRunRestore(input: { backupPath: string }) {
    return dryRunRestore(input.backupPath);
  }

  async appRestoreBackup(input: { backupPath: string; confirmed: true }) {
    if (input.confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Restore requires explicit confirmation');
    if (this.restoreInProgress || this.restoreClosedForRelaunch) throw new AppError('RESTORE_IN_PROGRESS', 'A database restore is already in progress or awaiting restart');
    this.restoreInProgress = true;
    try {
      const res = await restoreBackupFile(this.db, this.appDataDir, input.backupPath, {
        prepareQuiesce: async () => {
          this.preRestoreAppState = this.appGetState();
          this.setUpdateMaintenanceMode(true);
          this.routines.stop();
          await this.turnEngine.close();
        },
      });
      this.restoreClosedForRelaunch = true;
      return { ...res, restored: true as const, relaunchRequired: true };
    } catch (err) {
      const relaunchNeeded = Boolean((err as { details?: { relaunchRequired?: boolean } })?.details?.relaunchRequired);
      if (relaunchNeeded) {
        this.restoreClosedForRelaunch = true;
      } else {
        // Preflight failure before close: live DB is still open and usable; release maintenance gate and restore scheduler if allowed.
        this.setUpdateMaintenanceMode(false);
        if (!this.store.getKv('security.emergencyStopped', false)) this.routines.start();
      }
      throw err;
    } finally {
      this.restoreInProgress = false;
    }
  }

  // ---------------------------------------------------------------- MCP gateway tool dispatcher

  async executeGatewayTool(identity: GatewayIdentity, toolName: string, args: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
    if (this.store.getKv('security.emergencyStopped', false)) return { text: 'Emergency Stop is active; teammate tools are disabled.', isError: true };
    const liveAgent = this.store.getAgent(identity.agentId);
    if (!liveAgent || liveAgent.archivedAt || liveAgent.projectId !== identity.projectId) {
      return { text: 'Agent scope is revoked or invalid for this project.', isError: true };
    }
    if (!identity.enabledTools.includes(toolName) || !this.enabledGatewayToolsForAgent(liveAgent).includes(toolName)) {
      return { text: `Tool '${toolName}' is disabled in your current or session agent scope.`, isError: true };
    }
    // Effective scope is the intersection of the session token grant and the current live DB scope (least privilege).
    const liveScope = {
      ...liveAgent.scope,
      allowDelegation: identity.scope.allowDelegation && liveAgent.scope.allowDelegation,
      allowBrowser: identity.scope.allowBrowser && liveAgent.scope.allowBrowser,
      allowMemoryWrite: identity.scope.allowMemoryWrite && liveAgent.scope.allowMemoryWrite,
      maxDelegationDepth: Math.min(identity.scope.maxDelegationDepth, liveAgent.scope.maxDelegationDepth),
      maxFanOut: Math.min(identity.scope.maxFanOut, liveAgent.scope.maxFanOut),
    };
    const activeTurn = this.turnEngine.getActiveJobForSession(identity.engineSessionKey);
    const curTaskId = activeTurn
      ? activeTurn.taskId
      : (identity.taskId && this.store.getTask(identity.taskId)?.agentId === identity.agentId ? identity.taskId : null);
    const curTask = curTaskId ? this.store.getTask(curTaskId) : null;
    const curDepth = curTask ? curTask.depth : (activeTurn ? 0 : identity.depth);
    const budgetKey = `${identity.conversationId}:${identity.agentId}:${activeTurn?.jobId ?? 'manual'}`;

    switch (toolName) {
      case 'list_agents': {
        const agents = this.decorateAgents(identity.projectId).map((a) => ({ id: a.id, name: a.name, role: a.role, status: a.status }));
        return { text: JSON.stringify({ agents, callerAgentId: identity.agentId, maxDelegationDepth: liveScope.maxDelegationDepth, note: 'Cannot delegate to yourself or cross-project.' }) };
      }
      case 'delegate_task':
      case 'send_message':
      case 'request_review': {
        if (!liveScope.allowDelegation) return { text: 'Delegation is disabled in your scope by the user.', isError: true };
        const isReview = toolName === 'request_review';
        const targetAgentId = String(isReview ? args.reviewerAgentId ?? '' : args.agentId ?? '');
        const briefText = String(isReview ? args.summary ?? '' : args.brief ?? args.message ?? '').trim();
        if (!briefText) return { text: isReview ? 'Review summary is required' : 'Task brief/message is required', isError: true };
        const target = this.store.getAgent(targetAgentId);
        if (!target || target.projectId !== identity.projectId || target.archivedAt) {
          return { text: 'Target agent is not an active teammate in this project.', isError: true };
        }
        if (target.id === identity.agentId) return { text: 'Self-delegation is blocked to prevent loops.', isError: true };
        const maxDepth = Math.min(3, liveScope.maxDelegationDepth);
        if (curDepth + 1 > maxDepth) return { text: `Delegation depth limit reached (max ${maxDepth}).`, isError: true };

        const count = this.fanoutCounts.get(budgetKey) ?? 0;
        if (count >= liveScope.maxFanOut) {
          return { text: `Fan-out budget exhausted for this turn (max ${liveScope.maxFanOut}). Synthesize with results you already have.`, isError: true };
        }

        let extraContext = '';
        if (!isReview && typeof args.context === 'string' && args.context.trim()) {
          extraContext = `\n\nContext provided by delegator:\n${args.context.slice(0, 6000)}`;
        }
        if (isReview) {
          if (args.taskId) {
            const srcTask = this.store.getTask(String(args.taskId));
            if (!srcTask || srcTask.projectId !== identity.projectId) {
              return { text: 'Source task is outside your authorized project.', isError: true };
            }
            if (srcTask.resultSummary) extraContext = `\nOriginal task result:\n${srcTask.resultSummary.slice(0, 4000)}`;
          }
        }

        const recentChildren = this.store.listTasks({ projectId: identity.projectId, statuses: ['RUNNING', 'QUEUED', 'WAITING_FOR_APPROVAL', 'CANCEL_REQUESTED'], limit: 50 });
        if (recentChildren.length >= 24) {
          return { text: 'Too many active delegated tasks in this project right now; wait for existing ones to finish.', isError: true };
        }

        const useWorktree = !isReview && Boolean(args.useWorktree) && Boolean(this.store.getProject(identity.projectId)?.repos.some((r) => r.isGit));
        const brief = isReview
          ? `Review request from ${liveAgent.name}:\n${briefText.slice(0, 6000)}${extraContext}\n\nInspect relevant files/diffs in the workspace and return concrete findings (bugs, risks, pass/fail checks). Do not push or merge.`
          : briefText + extraContext;

        const parentTask = curTask && curTask.projectId === identity.projectId ? curTask : null;
        const t = await this.taskCreate({
          projectId: identity.projectId,
          agentId: target.id,
          brief,
          priority: isReview ? 55 : 45,
          dependsOnIds: [],
          useWorktree,
          parentId: parentTask ? parentTask.id : null,
          depth: curDepth + 1,
        });
        this.taskOriginConversation.set(t.id, identity.conversationId);
        this.fanoutCounts.set(budgetKey, count + 1);
        if (this.fanoutCounts.size > 1000) {
          const oldest = this.fanoutCounts.keys().next().value;
          if (oldest !== undefined) this.fanoutCounts.delete(oldest);
        }
        this.store.addAudit({
          projectId: identity.projectId,
          agentId: identity.agentId,
          actionClass: isReview ? 'agent_review_request' : 'agent_delegation',
          target: `task:${t.id}`,
          outcome: 'created',
          metadata: { toAgent: target.id, depth: t.depth, worktreeId: t.worktreeId, turnId: activeTurn?.jobId ?? null },
        });
        if (this.store.getConversation(identity.conversationId)) {
          const handoffMsg = this.store.insertMessage({
            conversationId: identity.conversationId,
            senderType: 'system',
            senderId: identity.agentId,
            agentName: null,
            content: `${isReview ? `Review requested from ${target.name}` : `Delegated to ${target.name}`}: ${briefText.slice(0, 300)}`,
            kind: 'handoff',
            threadId: null,
            turnId: activeTurn?.jobId ?? null,
            externalMessageId: null,
            clientRequestId: `handoff-${t.id}`,
            metadata: { taskId: t.id, targetAgentId: target.id, fromAgentId: identity.agentId },
          });
          this.turnEngine.emitStream({
            kind: 'message_upsert',
            projectId: identity.projectId,
            conversationId: identity.conversationId,
            data: handoffMsg.message,
          });
        }

        const waitSeconds = clampNumber(args.waitSeconds, 0, 300, isReview ? 120 : 90);
        if (waitSeconds === 0) {
          return { text: JSON.stringify({ taskId: t.id, status: t.status, note: 'Task queued; use read_task_result to poll.' }) };
        }
        await this.waitForTaskOutcome(t.id, waitSeconds * 1000);
        return { text: JSON.stringify(this.buildTaskToolPayload(t.id)) };
      }
      case 'get_task':
      case 'read_task_result': {
        if (!liveScope.allowDelegation) return { text: 'Task lookup tools are disabled because delegation is off for this agent.', isError: true };
        const taskId = String(args.taskId ?? '');
        const task = this.store.getTask(taskId);
        if (!task || task.projectId !== identity.projectId) return { text: 'Task not found in your authorized project scope.', isError: true };
        if (toolName === 'read_task_result' && args.waitSeconds !== undefined) {
          const w = clampNumber(args.waitSeconds, 0, 180, 0);
          if (w > 0) await this.waitForTaskOutcome(task.id, w * 1000);
        }
        return { text: JSON.stringify(this.buildTaskToolPayload(task.id)) };
      }
      case 'propose_memory': {
        if (!liveScope.allowMemoryWrite) return { text: 'Memory proposals are disabled for this agent.', isError: true };
        const body = String(args.body ?? '').trim();
        if (!body) return { text: 'Memory body is required', isError: true };
        const ownerType = args.ownerType === 'project' ? 'project' : 'agent';
        const m = this.store.createMemory({
          projectId: identity.projectId,
          ownerType,
          ownerId: ownerType === 'project' ? identity.projectId : identity.agentId,
          title: String(args.title ?? '').slice(0, 200),
          body: body.slice(0, 6000),
          visibility: ownerType === 'project' ? 'project' : 'private',
          state: 'candidate',
          sourceRef: `agent:${identity.agentId} session:${identity.engineSessionKey}`,
        });
        this.emitMemory(m.id);
        return { text: JSON.stringify({ memoryId: m.id, state: 'candidate', note: 'Memory candidate saved; it activates only after user confirmation.' }) };
      }
      case 'browser_tabs':
      case 'browser_navigate':
      case 'browser_snapshot':
      case 'browser_click':
      case 'browser_type':
      case 'browser_screenshot': {
        if (!liveScope.allowBrowser) return { text: 'Browser access is disabled in this agent scope.', isError: true };
        if (!this.browserBridge) return { text: 'Embedded browser is not active right now.', isError: true };
        return this.browserBridge.agentToolCall(
          { agentId: identity.agentId, projectId: identity.projectId },
          toolName,
          args,
          async (info) => {
            const res = await this.turnEngine.requestAppActionApproval({
              projectId: identity.projectId,
              conversationId: identity.conversationId,
              engineSessionKey: identity.engineSessionKey,
              taskId: curTask?.id ?? null,
              turnId: activeTurn?.jobId ?? null,
              title: info.title,
              description: info.description,
              actionClass: 'browser_external_action',
              scope: info.scope,
              argumentsSummary: info.argumentsSummary,
              options: [
                { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' },
              ],
            });
            if (!res.approved) return false;
            const nowJob = this.turnEngine.getActiveJobForSession(identity.engineSessionKey);
            if (!nowJob || nowJob.cancelRequested) return false;
            if (activeTurn && nowJob.jobId !== activeTurn.jobId) return false;
            return true;
          },
        );
      }
      default:
        return { text: `Unknown or disabled gateway tool '${toolName}'`, isError: true };
    }
  }

  private async waitForTaskOutcome(taskId: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline && !this.closed) {
      let t: Task | null = null;
      try { t = this.store.getTask(taskId); } catch { return; }
      if (!t || TERMINALISH_STATUSES.includes(t.status)) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  private buildTaskToolPayload(taskId: string) {
    const t = this.store.getTask(taskId)!;
    const agent = this.store.getAgent(t.agentId);
    const wt = t.worktreeId ? this.store.getWorktree(t.worktreeId) : null;
    return {
      taskId: t.id,
      agentId: t.agentId,
      agentName: agent?.name ?? 'unknown',
      status: t.status,
      attempt: t.attempt,
      depth: t.depth,
      resultSummary: t.resultSummary,
      error: t.error,
      worktree: wt ? { id: wt.id, path: wt.path, branch: wt.branch, baseCommit: wt.baseCommit } : null,
      conversationId: t.conversationId,
    };
  }

  hasActiveWork(): boolean {
    return this.turnEngine.hasActiveWork();
  }

  setUpdateMaintenanceMode(active: boolean): void {
    this.turnEngine.setUpdateMaintenanceMode(active);
  }

  isUpdateMaintenanceMode(): boolean {
    return this.turnEngine.isUpdateMaintenanceMode();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.routines.stop();
    for (const dl of this.routineDeadlines.values()) clearTimeout(dl.timer);
    this.routineDeadlines.clear();
    this.cu.stopLease();
    if (!this.restoreClosedForRelaunch) {
      try { await this.turnEngine.close(); } catch { /* ignore close errors */ }
    }
    await this.gateway.close();
    this.providers.dispose();
    if (!this.restoreClosedForRelaunch) this.db.close();
  }
}

function clampNumber(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.max(min, Math.min(max, n));
}

function guessMime(ext: string): string {
  const map: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.json': 'application/json',
    '.ts': 'text/plain',
    '.tsx': 'text/plain',
    '.js': 'text/plain',
    '.css': 'text/css',
    '.html': 'text/html',
    '.csv': 'text/csv',
  };
  return map[ext] ?? 'application/octet-stream';
}

function sortTransportMaps(t: McpTransport): McpTransport {
  const sortRec = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)));
  if (t.type === 'stdio') return { ...t, env: sortRec(t.env) };
  return { ...t, headers: sortRec(t.headers) };
}
