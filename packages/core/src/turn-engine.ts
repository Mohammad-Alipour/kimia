import fs from 'node:fs';
import { buildRunErrorNotice } from './run-errors.js';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { RequestError, type ContentBlock, type McpServer } from '@agentclientprotocol/sdk';
import {
  AppError,
  DEFAULT_KIMI_CONNECTION_ID,
  type Agent,
  type AppSettings,
  type Approval,
  type ApprovalOption,
  type Conversation,
  type EngineStatus,
  type Message,
  type McpServerDef,
  type ProviderEvent,
  type SessionConfigOption,
  type Task,
  type UiStreamEvent,
} from '@kimi-bot/protocol';
import {
  KimiRuntime,
  OFFICIAL_INSTALL_COMMAND,
  classifyOperation,
  contentText,
  discoverKimiBinary,
  mcpDefsToAcp,
  safeJson,
  type LiveSessionInfo,
  type McpStdioGatewaySpec,
} from '@kimi-bot/kimi-adapter';
import { newId, nowIso, type RepositoryStore } from '@kimi-bot/storage';
import { TerminalManager, canonicalTarget, isPathInside, MAX_ACP_WRITE_INPUT_BYTES, snapshotFileVersionSync, writeFileStagedAtomic } from '@kimi-bot/tools';
import { assertTaskTransition, computeApprovalDigest } from './policy.js';
import { buildAgentContextPreamble, contextFingerprint, formatGroupTranscript } from './context.js';
import type { ExternalTurnExecutor, ExternalTurnInput } from './providers/executors.js';
import type { ToolApprovalRequest } from './providers/tool-loop.js';

export interface QueuedTurnJob {
  jobId: string;
  conversationId: string;
  agentId: string;
  projectId: string;
  text: string;
  attachmentBlocks?: ContentBlock[];
  taskId: string | null;
  priority: number;
  enqueuedAt: number;
  groupMode: boolean;
  childLane?: boolean;
}

interface ActiveTurnJob extends QueuedTurnJob {
  external?: boolean;
  engineSessionKey: string;
  runId: string | null;
  hadSideEffects: boolean;
  cancelRequested: boolean;
  lastAssistantText: string;
  startedAt: string;
}

interface OpeningTurnJob {
  job: QueuedTurnJob;
  sessionKey: string;
  cancelRequested: boolean;
  gatewayRevoke: (() => void) | null;
  childLane: boolean;
  runId: string | null;
  movedToActive: boolean;
}

class JobCancelledBeforeRun extends Error {
  constructor(public reason: 'cancelled' | 'emergency_stop') {
    super(reason === 'emergency_stop' ? 'Cancelled by emergency stop' : 'Run cancelled before execution started');
  }
}

export interface TurnEngineCallbacks {
  isEmergencyStopped(): boolean;
  buildGatewayConfig(identity: { sessionKey: string; projectId: string; agentId: string; conversationId: string; taskId: string | null; rootTaskId: string | null; depth: number }): {
    spec: McpStdioGatewaySpec;
    enabledToolNames: string[];
    revoke: () => void;
  };
  onTaskSettled(
    taskId: string,
    outcome: { status: 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'rate_limited'; stopReason: string | null; resultSummary: string | null; error: string | null },
  ): void;
  onEngineStatusChanged(status: EngineStatus): void;
  onNotify(input: { title: string; body: string; kind: 'approval' | 'complete' | 'auth' }): void;
  resolveMcpTransport?(transport: import('@kimi-bot/protocol').McpTransport): import('@kimi-bot/protocol').McpTransport;
  onAudit(input: { projectId?: string | null; agentId?: string | null; actionClass: string; target: string; outcome: string; metadata?: Record<string, unknown> }): void;
}

const SAFE_MODES = new Set(['default', 'plan']);
const APPROVAL_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_STREAM_FLUSH_INTERVAL_MS = 80;
const MAX_PENDING_TEXT_FLUSH_CHARS = 32_768;

interface PendingTurnText {
  sessionKey: string;
  conversationId: string;
  projectId: string;
  turnId: string;
  agentName: string | null;
  senderId: string;
  pendingText: string;
  message: Message | null;
  timer: NodeJS.Timeout | null;
}

interface PendingThoughtFlush {
  sessionKey: string;
  conversationId: string;
  projectId: string;
  externalId: string;
  text: string;
  dirty: boolean;
  timer: NodeJS.Timeout | null;
}

export class TurnEngine {
  readonly runtime: KimiRuntime;
  readonly terminals: TerminalManager;
  engineStatus: EngineStatus;
  private listeners = new Set<(ev: UiStreamEvent) => void>();
  private jobQueue: QueuedTurnJob[] = [];
  private activeBySession = new Map<string, ActiveTurnJob>();
  private activeJobsById = new Map<string, ActiveTurnJob>();
  private openingBySession = new Map<string, OpeningTurnJob>();
  private openingByJobId = new Map<string, OpeningTurnJob>();
  private sessionTokens = new Map<string, () => void>();
  private preApprovedWrites = new Map<string, Map<string, { uses: number; contentHash: string | null; turnJobId: string | null; expectedTargetExists: boolean; expectedTargetSha256: string | null }>>();
  private permissionWriteHints = new Map<string, { sessionKey: string; turnJobId: string | null; paths: Array<{ path: string; contentHash: string | null; expectedTargetExists: boolean; expectedTargetSha256: string | null }> }>();
  private recoveryRequiredSessions = new Set<string>();
  private promptTimeoutOverrides: { promptTimeoutMs?: number; cancelGraceMs?: number } = {};
  private contextHashes = new Map<string, string>();
  private pendingAppActionResolvers = new Map<string, (result: { approved: boolean; optionId?: string | null; data?: Record<string, unknown> | null }) => void>();
  private appActionTurnJobIds = new Map<string, string>();
  private approvalSweepTimer: NodeJS.Timeout;
  private loginTerminalId: string | null = null;
  private gatewayScriptPath: string;
  private ptyHelperPath: string | null;
  private activeProbePromise: Promise<EngineStatus> | null = null;
  private backgroundTasks = new Set<Promise<unknown>>();
  private closed = false;
  private externalTurnExecutor: ExternalTurnExecutor | null = null;
  private externalAborts = new Map<string, AbortController>();
  private toolLoopApprovalResolvers = new Map<string, (res: { approved: boolean; optionId: string | null }) => void>();
  private usageRecorder: ((ev: {
    requestId: string;
    attemptId: string;
    turnId: string | null;
    sessionId: string | null;
    conversationId: string;
    projectId: string;
    agentId: string;
    providerId: string;
    connectionId: string | null;
    requestedModel: string | null;
    servedModel: string | null;
    status: 'completed' | 'failed' | 'cancelled' | 'rate_limited' | 'timeout';
    usage: Record<string, unknown>;
    durationMs: number | null;
    apiStyle?: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'acp' | 'cli';
    isFinal?: boolean;
  }) => void) | null = null;

  setUsageRecorder(fn: TurnEngine['usageRecorder']): void {
    this.usageRecorder = fn;
  }

  setExternalTurnExecutor(executor: ExternalTurnExecutor | null): void {
    this.externalTurnExecutor = executor;
  }

  setPromptTimeoutOverrides(opts: { promptTimeoutMs?: number; cancelGraceMs?: number }): void {
    this.promptTimeoutOverrides = { ...opts };
  }

  private clearSessionThoughtBuffers(sessionKey: string, turnJobId?: string): void {
    const prefix = turnJobId !== undefined ? `${sessionKey}:${turnJobId}:` : `${sessionKey}:`;
    for (const k of [...this.thoughtBuffers.keys()]) {
      if (k.startsWith(prefix)) this.thoughtBuffers.delete(k);
    }
  }

  private clearTurnGrantsAndHints(sessionKey: string): void {
    this.preApprovedWrites.delete(sessionKey);
    for (const [id, hint] of this.permissionWriteHints) {
      if (hint.sessionKey === sessionKey) this.permissionWriteHints.delete(id);
    }
  }

  constructor(
    private store: RepositoryStore,
    private appDataDir: string,
    private gatewayScriptPathInput: string,
    ptyHelperPath: string | null,
    private callbacks: TurnEngineCallbacks,
  ) {
    this.gatewayScriptPath = gatewayScriptPathInput;
    this.ptyHelperPath = ptyHelperPath;
    this.terminals = new TerminalManager();
    this.terminals.onEvent((ev) => this.emitStream({ kind: 'terminal_output', data: ev }));
    this.engineStatus = this.defaultEngineStatus();

    this.runtime = new KimiRuntime({
      onEvent: (sessionKey, event, meta) => this.handleRuntimeEvent(sessionKey, event, meta),
      onPermissionRequest: (info) => this.handlePermissionRequest(info),
      onElicitationRequest: (info) => this.handleElicitationRequest(info),
      onFsRead: async (sessionKey, path, line, limit) => this.handleClientFsRead(sessionKey, path, line, limit),
      onFsWrite: async (sessionKey, path, content) => this.handleClientFsWrite(sessionKey, path, content),
      onProcessExit: (sessionKeys, info) => this.handleProcessExit(sessionKeys, info),
      onSessionClosed: (sessionKey) => this.handleRuntimeSessionClosed(sessionKey),
    });

    this.approvalSweepTimer = setInterval(() => this.sweepApprovals(), 10_000);
  }

  get gatewayBinaryEnvForTests() {
    return { gatewayScriptPath: this.gatewayScriptPath };
  }

  onStream(listener: (ev: UiStreamEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emitStream(input: Omit<UiStreamEvent, 'seq' | 'createdAt'>): void {
    if (this.closed) return;
    let ev: UiStreamEvent;
    try {
      ev = this.store.db.emitEvent(input);
    } catch {
      return;
    }
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch {
        // listener isolation
      }
    }
  }

  private defaultEngineStatus(): EngineStatus {
    return {
      detected: false,
      path: null,
      version: null,
      arch: null,
      source: 'none',
      healthy: false,
      authState: 'checking',
      authDetail: null,
      agentInfo: null,
      capabilities: null,
      protocolVersion: null,
      availableModels: [],
      availableThinking: [],
      availableModes: [],
      authMethods: [],
      error: null,
      officialInstallCommand: OFFICIAL_INSTALL_COMMAND,
      checkedAt: null,
    };
  }

  private settings(): AppSettings {
    return this.store.getSettings();
  }

  // ---------------------------------------------------------------- Engine probe & auth

  async engineProbe(opts?: { overridePath?: string | null; force?: boolean }): Promise<EngineStatus> {
    if (!opts?.force && this.activeProbePromise) return this.activeProbePromise;
    const p = this.doEngineProbe(opts);
    this.activeProbePromise = p;
    try {
      return await p;
    } finally {
      if (this.activeProbePromise === p) this.activeProbePromise = null;
    }
  }

  private async doEngineProbe(opts?: { overridePath?: string | null; force?: boolean }): Promise<EngineStatus> {
    void opts?.force;
    if (opts?.overridePath !== undefined) {
      this.store.updateSettings({ enginePathOverride: opts.overridePath });
    }
    try {
      const settings = this.settings();
      const override = opts?.overridePath !== undefined ? opts.overridePath : settings.enginePathOverride;
      const disc = discoverKimiBinary(override);
      if (!disc.selected) {
        this.engineStatus = {
          ...this.defaultEngineStatus(),
          source: override ? 'override' : 'none',
          error: override
            ? `Configured binary '${override}' is missing, not executable or not Kimi CLI 2.x. Select the official binary or install via official instructions.`
            : 'Kimi Code CLI 2.x was not found in standard locations. Choose its absolute path or install it with the official installer.',
          checkedAt: nowIso(),
        };
        this.emitEngineStatus();
        return this.engineStatus;
      }

      const binary = disc.selected.realPath;
      const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-engine-probe-'));
      const probeRuntime = new KimiRuntime({
        onEvent: () => undefined,
        onPermissionRequest: () => undefined,
      });
      try {
        const info = await probeRuntime.openSession({
          sessionKey: `probe-${Date.now()}`,
          binaryPath: binary,
          cwd: tempCwd,
          modeId: 'default',
          elicitationCapable: false,
        });
        const models: EngineStatus['availableModels'] = [];
        const thinking: EngineStatus['availableThinking'] = [];
        for (const opt of info.configOptions) {
          if (opt.id === 'model' || opt.category === 'model') {
            for (const o of opt.options ?? []) {
              if ('value' in o) models.push({ value: o.value, name: o.name, description: o.description });
            }
          }
          if (opt.id === 'thinking' || opt.category === 'thought_level') {
            for (const o of opt.options ?? []) {
              if ('value' in o) thinking.push({ value: o.value, name: o.name });
            }
          }
        }
        this.engineStatus = {
          detected: true,
          path: binary,
          version: disc.selected.version,
          arch: disc.selected.arch,
          source: override ? 'override' : 'auto',
          healthy: true,
          authState: 'authenticated',
          authDetail: 'Kimi CLI official OAuth session is active.',
          agentInfo: info.agentInfo ?? null,
          capabilities: (info.capabilities as unknown as Record<string, unknown>) ?? null,
          protocolVersion: info.protocolVersion ?? 1,
          availableModels: models,
          availableThinking: thinking,
          availableModes: (info.modes?.availableModes ?? []).map((m) => ({ id: m.id, name: m.name, description: m.description ?? undefined })),
          authMethods: info.authMethods,
          error: null,
          officialInstallCommand: OFFICIAL_INSTALL_COMMAND,
          checkedAt: nowIso(),
        };
        await probeRuntime.closeSession(info.sessionKey, { deleteProviderSession: true }).catch(() => undefined);
      } catch (err) {
        const e = err as { code?: string; message?: string };
        const authRequired = e.code === 'AUTH_REQUIRED' || /auth/i.test(e.message ?? '');
        this.engineStatus = {
          ...this.defaultEngineStatus(),
          detected: true,
          path: binary,
          version: disc.selected.version,
          arch: disc.selected.arch,
          source: override ? 'override' : 'auto',
          healthy: !authRequired,
          authState: authRequired ? 'auth_required' : 'unknown',
          authDetail: authRequired ? 'Kimi CLI requires login. Use Sign in to start the official device-code flow.' : null,
          error: authRequired ? 'Authentication required by Kimi CLI' : (e.message ?? String(err)),
          officialInstallCommand: OFFICIAL_INSTALL_COMMAND,
          checkedAt: nowIso(),
        };
      } finally {
        await probeRuntime.close().catch(() => undefined);
        try {
          fs.rmSync(tempCwd, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
      this.emitEngineStatus();
      return this.engineStatus;
    } finally {
      // promise cleared by wrapper
    }
  }

  private emitEngineStatus(): void {
    this.emitStream({ kind: 'engine_status', data: this.engineStatus });
    this.callbacks.onEngineStatusChanged(this.engineStatus);
  }

  engineGetStatus(): EngineStatus {
    return this.engineStatus;
  }

  async engineStartLogin(): Promise<{ terminalId: string }> {
    if (this.loginTerminalId) {
      const existing = this.terminals.list().find((t) => t.id === this.loginTerminalId && !t.exited);
      if (existing) return { terminalId: existing.id };
    }
    let binary = this.engineStatus.path;
    if (!binary) {
      const disc = discoverKimiBinary(this.settings().enginePathOverride);
      binary = disc.selected?.realPath ?? null;
    }
    if (!binary) throw new AppError('ENGINE_NOT_FOUND', 'Kimi CLI must be installed before running official login');

    const loginCwd = path.join(this.appDataDir, 'login-workdir');
    fs.mkdirSync(loginCwd, { recursive: true, mode: 0o700 });
    const term = this.terminals.create({
      kind: 'login',
      cwd: loginCwd,
      allowedRoots: [this.appDataDir],
      command: binary,
      args: ['login'],
      timeoutMs: 5 * 60_000,
      title: 'Official Kimi login (device code)',
    });
    this.loginTerminalId = term.id;
    this.emitStream({ kind: 'terminal_output', data: { terminalId: term.id, sessionId: term.id, kind: 'login', title: term.title, data: `Starting official Kimi device-code login: ${binary} login\n` } });

    // Watch for exit to refresh auth status.
    const poll = setInterval(() => {
      const t = this.terminals.list().find((x) => x.id === term.id);
      if (!t || t.exited) {
        clearInterval(poll);
        this.loginTerminalId = null;
        void this.engineProbe({ force: true });
      }
    }, 1000);
    return { terminalId: term.id };
  }

  engineCancelLogin(): { cancelled: boolean } {
    if (this.loginTerminalId) {
      this.terminals.kill(this.loginTerminalId);
      this.loginTerminalId = null;
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  // ---------------------------------------------------------------- Job scheduling

  enqueueJob(job: Omit<QueuedTurnJob, 'enqueuedAt'>): { queued: boolean } {
    if (this.maintenanceMode) {
      throw new AppError('UPDATE_INSTALL_IN_PROGRESS', 'Update installation in progress; new tasks cannot start until maintenance ends');
    }
    if (this.callbacks.isEmergencyStopped()) {
      throw new AppError('EMERGENCY_STOP_ACTIVE', 'Emergency stop is active. Resume safety state before starting new runs.');
    }
    this.jobQueue.push({ ...job, enqueuedAt: Date.now() });
    this.jobQueue.sort((a, b) => b.priority - a.priority || a.enqueuedAt - b.enqueuedAt);
    this.pumpQueue();
    return { queued: true };
  }

  private maintenanceMode = false;

  setUpdateMaintenanceMode(active: boolean): void {
    this.maintenanceMode = active;
  }

  isUpdateMaintenanceMode(): boolean {
    return this.maintenanceMode;
  }

  private concurrencyLimit(): number {
    return this.settings().concurrencyLimit;
  }

  private ensureEngineSessionRow(conversation: Conversation, agentId: string): string {
    const existing = this.store.getEngineSession(conversation.id, agentId);
    if (existing) return String(existing.id);
    const id = newId();
    this.store.upsertEngineSession({
      id,
      projectId: conversation.projectId,
      agentId,
      conversationId: conversation.id,
      cwd: this.resolveCwdFor(conversation, agentId, null),
    });
    return id;
  }

  private countOccupiedSlots(childLane: boolean): number {
    let n = 0;
    for (const a of this.activeBySession.values()) if (Boolean(a.childLane) === childLane) n++;
    for (const o of this.openingBySession.values()) if (o.childLane === childLane) n++;
    return n;
  }

  private pumpQueue(): void {
    if (this.closed) return;
    // Drop jobs whose conversation was deleted; surface invalid-workspace jobs as failed once instead of looping.
    for (const j of [...this.jobQueue]) {
      const conv = this.store.getConversation(j.conversationId);
      if (!conv) {
        this.jobQueue = this.jobQueue.filter((x) => x.jobId !== j.jobId);
        this.handleJobFailure(j, new AppError('NOT_FOUND', 'Conversation was deleted before job started'));
        continue;
      }
      try {
        this.ensureEngineSessionRow(conv, j.agentId);
      } catch (err) {
        this.jobQueue = this.jobQueue.filter((x) => x.jobId !== j.jobId);
        this.handleJobFailure(j, err);
      }
    }
    if (this.callbacks.isEmergencyStopped()) {
      this.emitConversationAgentStatuses();
      this.emitActiveJobs();
      return;
    }

    const maxRoot = this.concurrencyLimit();
    const maxChild = Math.max(2, maxRoot * 2);
    while (true) {
      const occupiedRoot = this.countOccupiedSlots(false);
      const occupiedChild = this.countOccupiedSlots(true);
      let idx = -1;
      for (let i = 0; i < this.jobQueue.length; i++) {
        const j = this.jobQueue[i];
        const childLane = Boolean(j.childLane);
        if (childLane ? occupiedChild >= maxChild : occupiedRoot >= maxRoot) continue;
        const conv = this.store.getConversation(j.conversationId);
        if (!conv) continue;
        const sessionKey = String(this.ensureEngineSessionRow(conv, j.agentId));
        if (this.recoveryRequiredSessions.has(sessionKey)) continue;
        if (this.activeBySession.has(sessionKey) || this.openingBySession.has(sessionKey)) continue;
        idx = i;
        break;
      }
      if (idx === -1) break;
      const [job] = this.jobQueue.splice(idx, 1);
      const conv = this.store.getConversation(job.conversationId)!;
      const sessionKey = this.ensureEngineSessionRow(conv, job.agentId);
      const slot: OpeningTurnJob = {
        job: { ...job, childLane: Boolean(job.childLane) },
        sessionKey,
        cancelRequested: false,
        gatewayRevoke: null,
        childLane: Boolean(job.childLane),
        runId: null,
        movedToActive: false,
      };
      this.openingBySession.set(sessionKey, slot);
      this.openingByJobId.set(job.jobId, slot);
      this.trackBackground(this.runOpeningJob(slot));
    }
    this.emitConversationAgentStatuses();
    this.emitActiveJobs();
  }

  private async runOpeningJob(slot: OpeningTurnJob): Promise<void> {
    try {
      if (this.externalTurnExecutor && this.externalTurnExecutor.handlesAgent(slot.job.agentId)) {
        await this.runExternalTurnJob(slot);
        return;
      }
      await this.startJob(slot);
    } catch (err) {
      if (!slot.movedToActive) {
        await this.runtime.closeSession(slot.sessionKey).catch(() => undefined);
        slot.gatewayRevoke?.();
      }
      if (err instanceof JobCancelledBeforeRun) {
        this.handleOpeningJobCancelled(slot, err);
      } else {
        if (slot.runId) {
          const r = this.store.getRun(slot.runId);
          if (r && r.status === 'running') this.store.finishRun(r.id, 'failed', 'start_failed', 'unknown');
        }
        this.handleJobFailure(slot.job, err);
      }
    } finally {
      if (!slot.movedToActive) {
        if (this.openingBySession.get(slot.sessionKey) === slot) this.openingBySession.delete(slot.sessionKey);
        if (this.openingByJobId.get(slot.job.jobId) === slot) this.openingByJobId.delete(slot.job.jobId);
        slot.gatewayRevoke?.();
        this.sessionTokens.delete(slot.sessionKey);
        if (this.closed) return;
        this.store.setEngineSessionState(slot.sessionKey, 'idle');
        if (slot.runId) {
          const r = this.store.getRun(slot.runId);
          if (r && r.status === 'running') this.store.finishRun(r.id, 'cancelled', 'cancelled_before_start', 'none');
        }
      }
      if (!this.closed) {
        this.emitConversationAgentStatuses();
        this.emitActiveJobs();
        this.pumpQueue();
      }
    }
  }

  private trackBackground(p: Promise<unknown>): void {
    this.backgroundTasks.add(p);
    void p.finally(() => this.backgroundTasks.delete(p)).catch(() => undefined);
  }

  private handleOpeningJobCancelled(slot: OpeningTurnJob, err: JobCancelledBeforeRun): void {
    if (this.closed) return;
    if (slot.job.taskId) {
      const t = this.store.getTask(slot.job.taskId);
      if (t && !['CANCELLED', 'COMPLETED', 'FAILED', 'INTERRUPTED'].includes(t.status)) {
        try {
          this.transitionTask(t, 'CANCELLED', { error: err.message });
        } catch {
          // ignore transition race
        }
        this.callbacks.onTaskSettled(t.id, { status: 'cancelled', stopReason: 'cancelled', resultSummary: null, error: err.message });
      }
    }
    if (err.reason !== 'emergency_stop') {
      this.addNoticeMessage(slot.job.conversationId, 'Run cancelled before engine execution started.');
    }
  }

  private assertSlotCanRun(slot: OpeningTurnJob): void {
    if (this.closed || slot.cancelRequested) throw new JobCancelledBeforeRun('cancelled');
    if (this.callbacks.isEmergencyStopped()) throw new JobCancelledBeforeRun('emergency_stop');
  }

  private resolveCwdFor(conversation: Conversation, agentId: string, task: Task | null): string {
    const project = this.store.getProject(conversation.projectId);
    if (!project) throw new AppError('PROJECT_NOT_FOUND', 'Project no longer exists');
    const agent = this.store.getAgent(agentId);
    const repos = project.repos;
    if (task?.worktreeId) {
      const wt = this.store.getWorktree(task.worktreeId);
      if (wt && fs.existsSync(wt.path)) return wt.path;
    }
    if (task?.repoId) {
      const repo = repos.find((r) => r.id === task.repoId);
      if (repo) return repo.canonicalPath;
    }
    if (agent && agent.scope.repoIds.length > 0) {
      const scoped = repos.filter((r) => agent.scope.repoIds.includes(r.id));
      if (scoped.length > 0) return scoped[0].canonicalPath;
    }
    if (repos.length === 0) throw new AppError('NO_WORKSPACE_FOLDER', 'Project has no workspace repository/folder configured');
    return repos[0].canonicalPath;
  }

  private async runExternalTurnJob(slot: OpeningTurnJob): Promise<void> {
    const executor = this.externalTurnExecutor;
    if (!executor) throw new AppError('INTERNAL_ERROR', 'External turn executor is not configured');
    this.assertSlotCanRun(slot);
    const job = slot.job;
    const sessionKey = slot.sessionKey;
    const conversation = this.store.getConversation(job.conversationId);
    const agent = this.store.getAgent(job.agentId);
    if (!conversation || !agent || agent.archivedAt) throw new AppError('NOT_FOUND', 'Conversation or agent is unavailable for turn');
    const project = this.store.getProject(job.projectId);
    if (!project || project.archivedAt) throw new AppError('PROJECT_NOT_FOUND', 'Project is archived or no longer exists');
    const task = job.taskId ? this.store.getTask(job.taskId) : null;
    if (job.taskId && (!task || ['CANCELLED', 'COMPLETED', 'FAILED', 'INTERRUPTED'].includes(task.status))) throw new JobCancelledBeforeRun('cancelled');

    const connectionId = executor.getConnectionIdForAgent(job.agentId) || '';
    const ctxPolicy = executor.getSessionAndContext(conversation.id, job.agentId, connectionId);
    let cwd = '';
    let workspaceError: string | null = null;
    try { cwd = this.resolveCwdFor(conversation, agent.id, task); } catch (err) { workspaceError = (err as Error)?.message || 'Workspace unavailable'; cwd = ''; }
    if (cwd && (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) { workspaceError = `Workspace folder is missing on disk: ${cwd}`; cwd = ''; }
    if (!cwd || workspaceError) {
      if (!executor.allowChatSandboxWithoutWorkspace(job.agentId)) {
        throw new AppError('WORKSPACE_INVALID', `Workspace is missing or invalid; agent run stopped without fallback (${workspaceError || 'no workspace folder'}).`);
      }
      // Standalone chat-only fallback uses an isolated empty sandbox folder, never Kimia's internal appDataDir root.
      cwd = path.join(this.appDataDir, 'chat-sandbox', conversation.id);
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    }
    const isChatSandbox = cwd.startsWith(path.join(this.appDataDir, 'chat-sandbox') + path.sep);
    if (!isChatSandbox && (path.resolve(cwd) === path.resolve(this.appDataDir) || cwd.startsWith(path.resolve(this.appDataDir) + path.sep))) {
      throw new AppError('WORKSPACE_INVALID', 'External agent is not allowed to run inside Kimia application data directory.');
    }

    const run = this.store.createRun({ taskId: job.taskId ?? null, engineSessionId: sessionKey, conversationId: job.conversationId, attempt: task?.attempt ?? 1 });
    slot.runId = run.id;

    const active: ActiveTurnJob = {
      ...job,
      external: true,
      engineSessionKey: sessionKey,
      runId: run.id,
      hadSideEffects: false,
      cancelRequested: false,
      lastAssistantText: '',
      startedAt: nowIso(),
    };

    if (this.openingBySession.get(sessionKey) !== slot) throw new JobCancelledBeforeRun('cancelled');
    this.openingBySession.delete(sessionKey);
    this.openingByJobId.delete(job.jobId);
    slot.movedToActive = true;
    this.activeBySession.set(sessionKey, active);
    this.activeJobsById.set(job.jobId, active);

    const controller = new AbortController();
    this.externalAborts.set(sessionKey, controller);

    try {
      this.assertSlotCanRun(slot);
      if (task) this.transitionTask(task, 'RUNNING');
      this.store.setEngineSessionState(sessionKey, 'running');
      this.store.upsertEngineSession({ id: sessionKey, projectId: project.id, agentId: agent.id, conversationId: conversation.id, cwd, state: 'running' });
      this.emitConversationAgentStatuses();
      this.emitActiveJobs();

      // Fresh mode keeps only messages sent after the provider switch (session-local continuity for stateless APIs).
      // Prior conversation history and memory are included ONLY when the user explicitly approved context transfer.
      const rawHistory = this.store.listMessages(conversation.id, { limit: 40 })
        .filter((m) => (m.senderType === 'user' || m.senderType === 'agent') && (ctxPolicy.includeHistory || !ctxPolicy.contextSinceIso || m.createdAt >= ctxPolicy.contextSinceIso))
        .map((m) => ({ role: m.senderType === 'user' ? 'user' as const : 'assistant' as const, content: m.content }));
      if (rawHistory.length && rawHistory[rawHistory.length - 1].role === 'user' && rawHistory[rawHistory.length - 1].content === job.text) rawHistory.pop();

      const memories = ctxPolicy.includeHistory ? this.store.retrieveContextMemories(project.id, agent.id, job.text, 6000) : [];
      const participants = conversation.agentIds.map((id) => this.store.getAgent(id)).filter((a): a is Agent => Boolean(a));
      const fullPreamble = buildAgentContextPreamble({
        project,
        agent,
        repos: project.repos,
        memories,
        participants,
        isGroup: job.groupMode || conversation.kind === 'group',
      });
      // Context, memory and external session IDs are only passed when explicitly approved for THIS connection.
      const input: ExternalTurnInput = {
        connectionId,
        model: executor.getModelForAgent(job.agentId),
        turnId: job.jobId,
        conversationId: conversation.id,
        agentId: job.agentId,
        projectId: project.id,
        promptText: (job.groupMode || conversation.kind === 'group') && ctxPolicy.includeHistory ? `${formatGroupTranscript(this.store.listMessages(conversation.id, { limit: 30 }), agent.name)}New message for you to respond to now:\n${job.text}` : job.text,
        systemPreamble: fullPreamble,
        history: rawHistory,
        cwd,
        readOnlyPolicy: project.policy.permissionMode === 'plan' || agent.modePref === 'plan',
        signal: controller.signal,
        emitEvent: (ev) => this.handleRuntimeEvent(sessionKey, ev),
        requestApproval: (req) => this.requestToolLoopApproval(sessionKey, req, controller.signal),
        emitNotice: (text) => this.addNoticeMessage(conversation.id, text),
        promptTimeoutMs: this.promptTimeoutOverrides.promptTimeoutMs,
        cancelGraceMs: this.promptTimeoutOverrides.cancelGraceMs,
      };

      const result = await executor.execute(sessionKey, input);
      if (this.activeBySession.get(sessionKey)?.jobId === job.jobId) {
        executor.recordExternalSession(conversation.id, agent.id, connectionId, result.externalSessionId ?? null);
        this.store.upsertEngineSession({ id: sessionKey, projectId: project.id, agentId: agent.id, conversationId: conversation.id, cwd, state: 'idle' });
        const stopReason = controller.signal.aborted && result.stopReason !== 'cancelled' ? 'cancelled' : result.stopReason;
        this.handleRuntimeEvent(sessionKey, { type: 'turn_finished', turnId: job.jobId, stopReason, error: result.error ?? null });
      }
    } catch (err) {
      if (this.activeBySession.get(sessionKey)?.jobId === job.jobId) {
        if (err instanceof JobCancelledBeforeRun || controller.signal.aborted) {
          this.handleRuntimeEvent(sessionKey, { type: 'turn_finished', turnId: job.jobId, stopReason: 'cancelled', error: null });
        } else {
          const msg = (err as { message?: string })?.message || String(err);
          const code = (err as { code?: string })?.code;
          this.handleRuntimeEvent(sessionKey, { type: 'turn_finished', turnId: job.jobId, stopReason: 'error', error: { dataCode: code || 'EXTERNAL_TURN_ERROR', message: msg } });
        }
      } else {
        throw err;
      }
    } finally {
      this.externalAborts.delete(sessionKey);
    }
  }

  private async startJob(slot: OpeningTurnJob): Promise<void> {
    const job = slot.job;
    const sessionKey = slot.sessionKey;
    if (this.recoveryRequiredSessions.has(sessionKey)) {
      throw new AppError('SESSION_RECOVERY_REQUIRED', 'Session timed out and requires explicit recovery before new work');
    }
    this.assertSlotCanRun(slot);
    const conversation = this.store.getConversation(job.conversationId);
    const agent = this.store.getAgent(job.agentId);
    if (!conversation || !agent || agent.archivedAt) throw new AppError('NOT_FOUND', 'Conversation or agent is unavailable for turn');
    const project = this.store.getProject(job.projectId);
    if (!project || project.archivedAt) throw new AppError('PROJECT_NOT_FOUND', 'Project is archived or no longer exists');
    const settings = this.settings();
    const task = job.taskId ? this.store.getTask(job.taskId) : null;
    if (job.taskId && !task) throw new AppError('NOT_FOUND', 'Task no longer exists');
    if (task && ['CANCELLED', 'COMPLETED', 'FAILED', 'INTERRUPTED'].includes(task.status)) {
      throw new JobCancelledBeforeRun('cancelled');
    }

    const cwd = this.resolveCwdFor(conversation, agent.id, task);
    const attachmentRoot = path.join(this.appDataDir, 'attachments', project.id);
    fs.mkdirSync(attachmentRoot, { recursive: true, mode: 0o700 });

    let info: LiveSessionInfo;
    let existingLive = this.runtime.getSessionInfo(sessionKey);
    if (existingLive?.alive && path.resolve(existingLive.cwd) !== path.resolve(cwd)) {
      // Never run a worktree-scoped task inside a session bound to another cwd.
      await this.runtime.closeSession(sessionKey).catch(() => undefined);
      this.assertSlotCanRun(slot);
      existingLive = this.runtime.getSessionInfo(sessionKey);
    }

    const depth = task ? task.depth : 0;
    const rootTaskId = task ? task.rootId : null;

    if (existingLive?.alive) {
      info = existingLive;
      // Live session already holds its own gateway MCP token in its child env; keep that token valid for the turn.
      if (!this.sessionTokens.has(sessionKey)) {
        const gatewayCfg = this.callbacks.buildGatewayConfig({ sessionKey, projectId: project.id, agentId: agent.id, conversationId: conversation.id, taskId: task?.id ?? null, rootTaskId, depth });
        slot.gatewayRevoke = gatewayCfg.revoke;
        this.sessionTokens.set(sessionKey, gatewayCfg.revoke);
      }
    } else {
      if (!this.engineStatus.path || this.engineStatus.authState === 'checking' || this.engineStatus.authState === 'unknown') {
        await this.engineProbe({ force: false }).catch(() => undefined);
      }
      this.assertSlotCanRun(slot);
      if (this.engineStatus.authState === 'auth_required' || !this.engineStatus.path) {
        throw new AppError('AUTH_REQUIRED', 'Kimi engine is not authenticated or unavailable. Open Settings and sign in with official Kimi login, or select the CLI path.');
      }
      const binaryPath = this.engineStatus.path;
      this.sessionTokens.get(sessionKey)?.();
      this.sessionTokens.delete(sessionKey);
      const gatewayCfg = this.callbacks.buildGatewayConfig({ sessionKey, projectId: project.id, agentId: agent.id, conversationId: conversation.id, taskId: task?.id ?? null, rootTaskId, depth });
      slot.gatewayRevoke = gatewayCfg.revoke;

      const userMcp = this.userMcpServersFor(project.id, agent).map((d) => ({
        ...d,
        transport: this.callbacks.resolveMcpTransport ? this.callbacks.resolveMcpTransport(d.transport) : d.transport,
      }));
      const mcpServers: McpServer[] = mcpDefsToAcp(userMcp);

      const modelPref = agent.modelPref ?? project.policy.defaultModel ?? settings.defaultModel;
      const thinkingPref = agent.thinkingPref ?? project.policy.defaultThinking ?? settings.defaultThinking;
      const modeId = SAFE_MODES.has(agent.modePref ?? '') ? agent.modePref! : project.policy.permissionMode === 'plan' ? 'plan' : 'default';

      const builtinCtxPolicy = this.externalTurnExecutor?.getSessionAndContext(conversation.id, agent.id, DEFAULT_KIMI_CONNECTION_ID) ?? null;
      const currentGen = builtinCtxPolicy?.contextGeneration ?? 0;
      const isFreshAfterSwitch = Boolean(builtinCtxPolicy && !builtinCtxPolicy.includeHistory && currentGen > 0);
      const storedEngineSess = this.store.getEngineSession(conversation.id, agent.id);
      const storedSessionMeta = this.externalTurnExecutor?.getBuiltinSessionGeneration?.(conversation.id, agent.id) ?? null;
      // Validate session resume purely by explicit connectionId + contextGeneration (never updated_at, which status/state updates mutate).
      const canResumeStoredSession = Boolean(
        storedEngineSess?.external_session_id &&
        (
          !isFreshAfterSwitch ||
          (
            storedSessionMeta &&
            storedSessionMeta.connectionId === DEFAULT_KIMI_CONNECTION_ID &&
            storedSessionMeta.generation === currentGen &&
            storedSessionMeta.externalSessionId === String(storedEngineSess.external_session_id)
          )
        ),
      );

      try {
        info = await this.runtime.openSession({
          sessionKey,
          binaryPath,
          cwd,
          additionalDirectories: [attachmentRoot],
          externalSessionId: canResumeStoredSession ? (storedEngineSess!.external_session_id as string) : null,
          loadWithReplay: false,
          mcpServers,
          gatewayMcp: gatewayCfg.spec,
          modelPref,
          thinkingPref,
          modeId,
          fsCapable: true,
          elicitationCapable: true,
          initializeTimeoutMs: 30000,
          promptTimeoutMs: this.promptTimeoutOverrides.promptTimeoutMs,
          cancelGraceMs: this.promptTimeoutOverrides.cancelGraceMs,
        });
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === 'AUTH_REQUIRED') {
          this.engineStatus = { ...this.engineStatus, authState: 'auth_required', healthy: false, authDetail: (err as Error).message };
          this.emitEngineStatus();
          this.callbacks.onNotify({ title: 'Kimi sign-in required', body: 'Your Kimi session expired. Sign in via official Kimi login.', kind: 'auth' });
        }
        gatewayCfg.revoke();
        slot.gatewayRevoke = null;
        throw err;
      }

      this.assertSlotCanRun(slot);
      this.externalTurnExecutor?.recordBuiltinSessionGeneration?.(conversation.id, agent.id, info.externalSessionId, currentGen);
      this.sessionTokens.set(sessionKey, gatewayCfg.revoke);
      this.store.upsertEngineSession({
        id: sessionKey,
        projectId: project.id,
        agentId: agent.id,
        conversationId: conversation.id,
        cwd,
        additionalDirectories: [attachmentRoot],
        externalSessionId: info.externalSessionId,
        engineVersion: discVersion(this.engineStatus),
        capabilities: info.capabilities,
        configOptions: info.configOptions,
        currentModeId: info.currentModeId,
        state: 'idle',
      });
    }

    this.assertSlotCanRun(slot);
    // Re-read task after awaits to ensure it was not cancelled mid-handshake.
    const freshTask = job.taskId ? this.store.getTask(job.taskId) : null;
    if (job.taskId && (!freshTask || ['CANCELLED', 'COMPLETED', 'FAILED', 'INTERRUPTED'].includes(freshTask.status))) {
      throw new JobCancelledBeforeRun('cancelled');
    }

    const run = this.store.createRun({ taskId: job.taskId ?? null, engineSessionId: sessionKey, conversationId: job.conversationId, attempt: freshTask?.attempt ?? 1 });
    const runId = run.id;
    slot.runId = runId;

    const active: ActiveTurnJob = {
      ...job,
      engineSessionKey: sessionKey,
      runId,
      hadSideEffects: false,
      cancelRequested: false,
      lastAssistantText: '',
      startedAt: nowIso(),
    };

    // Atomic synchronous transition from opening -> active before submitPrompt.
    if (this.openingBySession.get(sessionKey) !== slot) throw new JobCancelledBeforeRun('cancelled');
    this.openingBySession.delete(sessionKey);
    this.openingByJobId.delete(job.jobId);
    slot.movedToActive = true;
    this.activeBySession.set(sessionKey, active);
    this.activeJobsById.set(job.jobId, active);

    try {
      if (freshTask) {
        this.transitionTask(freshTask, 'RUNNING');
      }
      const ctxPolicyAfterOpen = this.externalTurnExecutor?.getSessionAndContext(conversation.id, agent.id, DEFAULT_KIMI_CONNECTION_ID) ?? null;
      const suppressPreSwitchContext = Boolean(ctxPolicyAfterOpen && !ctxPolicyAfterOpen.includeHistory && ctxPolicyAfterOpen.contextSinceIso);
      const memories = suppressPreSwitchContext ? [] : this.store.retrieveContextMemories(project.id, agent.id, job.text, 6000);
      const participants = conversation.agentIds.map((id) => this.store.getAgent(id)).filter((a): a is Agent => Boolean(a));
      const preambleBase = buildAgentContextPreamble({
        project,
        agent,
        repos: project.repos,
        memories,
        participants,
        isGroup: job.groupMode || conversation.kind === 'group',
      });
      const fp = contextFingerprint(preambleBase + info.externalSessionId + (existingLive?.alive ? 'live' : 'fresh'));
      if (this.contextHashes.get(sessionKey) !== fp) {
        this.runtime.setContextPreamble(sessionKey, preambleBase);
        this.contextHashes.set(sessionKey, fp);
      }

      let promptText = job.text;
      if (job.groupMode || conversation.kind === 'group') {
        const rawGroupHistory = this.store.listMessages(conversation.id, { limit: 30 });
        const history = suppressPreSwitchContext
          ? rawGroupHistory.filter((m) => m.createdAt >= ctxPolicyAfterOpen!.contextSinceIso!)
          : rawGroupHistory;
        if (history.length > 0) {
          promptText = `${formatGroupTranscript(history, agent.name)}New message for you to respond to now (from User or task coordinator):\n${job.text}`;
        }
      }

      this.store.setEngineSessionState(sessionKey, 'running');
      this.emitConversationAgentStatuses();
      this.emitActiveJobs();
      this.runtime.submitPrompt(sessionKey, { text: promptText, blocks: job.attachmentBlocks, turnId: job.jobId });
    } catch (err) {
      this.activeBySession.delete(sessionKey);
      this.activeJobsById.delete(job.jobId);
      slot.movedToActive = false;
      this.store.setEngineSessionState(sessionKey, 'idle');
      throw err;
    }
  }

  private userMcpServersFor(projectId: string, agent: Agent): McpServerDef[] {
    return this.store.listMcpServers(projectId).filter((m) => {
      if (!m.enabled || !m.trusted) return false;
      const allowed = agent.toolSettings.allowedMcpServerIds;
      return allowed.length === 0 || allowed.includes(m.id);
    });
  }

  private emitActiveJobs(): void {
    this.emitStream({ kind: 'run_event', data: { type: 'active_jobs', jobs: this.activeJobSummaries() } });
  }

  private handleJobFailure(job: QueuedTurnJob, err: unknown): void {
    if (this.closed) return;
    const message = (err as { message?: string }).message ?? String(err);
    const code = (err as { code?: string }).code;
    this.emitConversationAgentStatuses();
    this.emitActiveJobs();
    if (job.taskId) {
      const t = this.store.getTask(job.taskId);
      if (t && !['COMPLETED', 'CANCELLED'].includes(t.status)) {
        const nextStatus = code === 'AUTH_REQUIRED' ? 'INTERRUPTED' : 'FAILED';
        try {
          this.transitionTask(t, nextStatus, { error: message });
        } catch {
          this.store.updateTask(t.id, { error: message });
        }
      }
      this.callbacks.onTaskSettled(job.taskId, {
        status: code === 'AUTH_REQUIRED' ? 'interrupted' : 'failed',
        stopReason: 'error',
        resultSummary: null,
        error: message,
      });
    }
    // Surface failure inside conversation stream as a truthful, recoverable notice without raw session identifiers.
    const providerLabel = this.externalTurnExecutor?.handlesAgent(job.agentId)
      ? (this.externalTurnExecutor.getProviderLabelForAgent?.(job.agentId) || 'The selected provider')
      : null;
    const failureNotice = buildRunErrorNotice(message, code ?? 'START_FAILED', 'start', providerLabel);
    this.addNoticeMessage(job.conversationId, failureNotice.content, failureNotice.metadata);
    this.emitActiveJobs();
    this.pumpQueue();
  }

  private transitionTask(t: Task, to: Task['status'], extra?: { error?: string | null; resultSummary?: string | null }): Task {
    // Local transition guard (imported table via dynamic-free logic)
    if (t.status !== to) {
      try {
        assertTaskTransition(t.status, to);
      } catch (err) {
        // For process-lost races allow forced transition to interrupted/cancelled
        if (!['INTERRUPTED', 'CANCELLED'].includes(to)) throw err;
      }
    }
    const updated = this.store.updateTask(t.id, {
      status: to,
      startedAt: to === 'RUNNING' && !t.startedAt ? nowIso() : t.startedAt,
      finishedAt: ['NEEDS_REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED', 'INTERRUPTED', 'RATE_LIMITED'].includes(to) ? nowIso() : t.finishedAt,
      error: extra?.error !== undefined ? extra.error : t.error,
      resultSummary: extra?.resultSummary !== undefined ? extra.resultSummary : t.resultSummary,
    });
    this.emitStream({ kind: 'task_upsert', projectId: updated.projectId, conversationId: updated.conversationId, data: updated });
    return updated;
  }

  // ---------------------------------------------------------------- Runtime event handlers

  private thoughtBuffers = new Map<string, string>();
  private pendingTurnTexts = new Map<string, PendingTurnText>();
  private pendingThoughts = new Map<string, PendingThoughtFlush>();
  private streamFlushIntervalMs = DEFAULT_STREAM_FLUSH_INTERVAL_MS;
  private replayBuffers = new Map<string, Map<string, { text: string; role: 'user' | 'agent'; agentName: string | null; senderId: string | null }>>();

  private handleRuntimeEvent(sessionKey: string, event: ProviderEvent, meta?: { replay?: boolean }): void {
    if (this.closed) return;
    const row = this.store.getEngineSessionById(sessionKey);
    if (!row) return;
    if (event.type !== 'text_delta' && event.type !== 'thought_delta') {
      if (event.type === 'turn_finished') {
        this.clearSessionStreamBuffers(sessionKey);
        this.clearSessionThoughtBuffers(sessionKey, event.turnId !== 'background' && event.turnId !== 'replay' ? event.turnId : undefined);
      } else {
        this.flushSessionStreamBuffers(sessionKey);
      }
    }
    const conversationId = String(row.conversation_id);
    const projectId = String(row.project_id);
    const agentId = String(row.agent_id);
    const agent = this.store.getAgent(agentId);
    const conversation = this.store.getConversation(conversationId);
    if (!conversation) return;

    // Track pending permission ids per session for cancel cleanup.

    if (meta?.replay || event.type === 'user_chunk') {
      if (event.type === 'text_delta' && meta?.replay) {
        this.accumulateReplay(sessionKey, event.messageId ?? `turn-${event.turnId}`, 'agent', event.text, agent?.name ?? null, agentId);
      } else if (event.type === 'user_chunk' && meta?.replay) {
        this.accumulateReplay(sessionKey, event.messageId ?? `u-${Date.now()}`, 'user', event.text, null, null);
      }
      if (event.type !== 'turn_finished') return;
    }

    switch (event.type) {
      case 'text_delta': {
        if (meta?.replay) break;
        const effectiveTurnId = event.turnId === 'background' ? `bg-${sessionKey}` : event.turnId;
        const mapKey = `${sessionKey}:${effectiveTurnId}`;
        let entry = this.pendingTurnTexts.get(mapKey);
        if (!entry) {
          entry = {
            sessionKey,
            conversationId,
            projectId,
            turnId: effectiveTurnId,
            agentName: agent?.name ?? null,
            senderId: agentId,
            pendingText: '',
            message: null,
            timer: null,
          };
          this.pendingTurnTexts.set(mapKey, entry);
          entry.pendingText = event.text;
          this.flushTurnTextEntry(entry);
          this.scheduleTurnTextFlush(entry);
        } else {
          entry.pendingText += event.text;
          if (entry.pendingText.length >= MAX_PENDING_TEXT_FLUSH_CHARS) this.flushTurnTextEntry(entry);
          else this.scheduleTurnTextFlush(entry);
        }
        const active = this.activeBySession.get(sessionKey);
        if (active && event.turnId === active.jobId) active.lastAssistantText = (active.lastAssistantText + event.text).slice(-20000);
        break;
      }
      case 'thought_delta': {
        if (meta?.replay) break;
        const key = `${sessionKey}:${event.turnId}:${event.messageId ?? 'turn'}`;
        if (!this.thoughtBuffers.has(key) && this.thoughtBuffers.size >= 512) {
          const oldest = this.thoughtBuffers.keys().next().value;
          if (oldest !== undefined) {
            this.thoughtBuffers.delete(oldest);
            const stalePending = this.pendingThoughts.get(oldest);
            if (stalePending) this.flushThoughtEntry(stalePending);
            this.pendingThoughts.delete(oldest);
          }
        }
        const prev = this.thoughtBuffers.get(key) ?? '';
        const next = (prev + event.text).slice(-16000);
        this.thoughtBuffers.set(key, next);
        let p = this.pendingThoughts.get(key);
        if (!p) {
          p = {
            sessionKey,
            conversationId,
            projectId,
            externalId: `thought:${event.messageId ?? event.turnId}`,
            text: next,
            dirty: true,
            timer: null,
          };
          this.pendingThoughts.set(key, p);
          this.flushThoughtEntry(p);
          this.scheduleThoughtFlush(p, key);
        } else {
          p.text = next;
          p.dirty = true;
          this.scheduleThoughtFlush(p, key);
        }
        break;
      }
      case 'tool_call': {
        const cls = classifyOperation(event.kind, event.title, event.rawInput);
        const active = this.activeBySession.get(sessionKey);
        if (active && ['file_write', 'shell_execute', 'git_disruptive', 'destructive_shell'].includes(cls.actionClass)) active.hadSideEffects = true;
        const { activity } = this.store.upsertActivity({
          conversationId,
          kind: 'tool',
          externalId: event.toolCallId,
          title: event.title,
          status: event.status ?? 'pending',
          payload: {
            toolKind: event.kind,
            actionClass: cls.actionClass,
            risk: cls.risk,
            rawInput: safeParse(safeJson(event.rawInput, 6000)),
            outputText: contentText(event.content).slice(0, 8000),
            locations: event.locations,
          },
        });
        this.emitStream({ kind: 'activity_upsert', projectId, conversationId, data: activity });
        break;
      }
      case 'tool_update': {
        const existing = this.store.listActivities(conversationId, 500).find((a) => a.kind === 'tool' && a.externalId === event.toolCallId);
        const title = event.title ?? existing?.title ?? 'Tool call';
        const prevPayload = existing?.payload ?? {};
        const mergedOutput = event.content ? contentText(event.content).slice(0, 8000) : String(prevPayload.outputText ?? '');
        const cls = classifyOperation((existing?.payload?.toolKind as string | null | undefined) ?? null, title, prevPayload.rawInput);
        if (activeSideEffectClass(cls.actionClass)) {
          const active = this.activeBySession.get(sessionKey);
          if (active) active.hadSideEffects = true;
        }
        const { activity } = this.store.upsertActivity({
          conversationId,
          kind: 'tool',
          externalId: event.toolCallId,
          title,
          status: event.status ?? existing?.status ?? 'in_progress',
          payload: {
            ...prevPayload,
            actionClass: cls.actionClass,
            outputText: mergedOutput,
            rawOutput: event.rawOutput !== undefined && event.rawOutput !== null ? safeParse(safeJson(event.rawOutput, 4000)) : prevPayload.rawOutput,
            locations: event.locations ?? prevPayload.locations ?? [],
          },
        });
        this.emitStream({ kind: 'activity_upsert', projectId, conversationId, data: activity });
        break;
      }
      case 'plan': {
        const { activity } = this.store.upsertActivity({
          conversationId,
          kind: 'plan',
          externalId: 'active-plan',
          title: 'Plan',
          status: event.entries.every((e) => e.status === 'completed') && event.entries.length > 0 ? 'completed' : 'in_progress',
          payload: { entries: event.entries },
        });
        this.emitStream({ kind: 'activity_upsert', projectId, conversationId, data: activity });
        break;
      }
      case 'permission_request': {
        // Runtime handles permission requests via onPermissionRequest hook; ignored here for safety.
        break;
      }
      case 'config_update': {
        this.emitStream({ kind: 'run_event', conversationId, data: { type: 'session_config_changed', conversationId } });
        this.store.upsertEngineSession({
          id: sessionKey,
          projectId,
          agentId,
          conversationId,
          cwd: String(row.cwd),
          configOptions: event.configOptions,
          state: 'idle',
        });
        this.emitConversationUpsert(conversationId);
        break;
      }
      case 'mode_update': {
        this.store.db.run('UPDATE engine_sessions SET current_mode_id = ?, updated_at = ? WHERE id = ?', event.modeId, nowIso(), sessionKey);
        this.emitConversationUpsert(conversationId);
        break;
      }
      case 'session_info': {
        if (event.info.notice) {
          const title = String(event.info.title ?? 'Provider notice');
          const desc = event.info.description ? String(event.info.description) : '';
          this.store.upsertActivity({
            conversationId,
            kind: 'notice',
            externalId: `notice:${event.info.severity}:${title}:${desc.slice(0, 60)}`,
            title,
            status: String(event.info.severity ?? 'info'),
            payload: { description: desc },
          });
        }
        break;
      }
      case 'usage': {
        // Real context usage values only; surfaced via conversation metadata event and persisted to UsageLedger.
        this.emitStream({ kind: 'run_event', projectId, conversationId, data: { type: 'usage', conversationId, usage: event.usage } });
        if (this.usageRecorder) {
          const u = event.usage as Record<string, unknown>;
          // Do NOT confuse ACP context-window snapshots ({ used, size }) with billable token consumption!
          const isContextWindowOnly =
            (u.used !== undefined || u.size !== undefined) &&
            u.input_tokens === undefined &&
            u.prompt_tokens === undefined &&
            u.output_tokens === undefined &&
            u.completion_tokens === undefined &&
            u.promptTokenCount === undefined &&
            u.prompt_eval_count === undefined &&
            u.cost === undefined &&
            u.total_cost_usd === undefined;
          if (isContextWindowOnly) break;

          const active = this.activeBySession.get(sessionKey);
          const sessionRow = this.store.getEngineSessionById(sessionKey);
          const agentId = sessionRow ? String(sessionRow.agent_id ?? '') : '';
          const agentRow = agentId ? this.store.getAgent(agentId) : null;
          const externalConnId = this.externalTurnExecutor?.getConnectionIdForAgent(agentId) ?? null;
          const isExternal = Boolean(externalConnId && externalConnId !== 'default-kimi');
          const providerId = isExternal
            ? (String(this.externalTurnExecutor?.getProviderLabelForAgent?.(agentId) || externalConnId || 'custom').toLowerCase())
            : 'moonshot';
          const servedModel = typeof u._model === 'string' && u._model ? u._model : null;
          const requestedModel = (isExternal ? this.externalTurnExecutor?.getModelForAgent(agentId) : agentRow?.modelPref) ?? servedModel;
          const apiStyle = (typeof u._apiStyle === 'string' ? u._apiStyle : 'acp') as 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'acp' | 'cli';
          // Stable Request ID & Attempt ID per real request/tool-loop step (duplicates/partial/final share the same ID!)
          const reqId = active?.jobId ?? `${sessionKey}:untracked`;
          const attemptId = typeof u._attemptId === 'string' && u._attemptId ? u._attemptId : '1';
          const status = (typeof u._status === 'string' && ['completed', 'failed', 'cancelled', 'rate_limited', 'timeout'].includes(u._status))
            ? (u._status as 'completed' | 'failed' | 'cancelled' | 'rate_limited' | 'timeout')
            : 'completed';
          this.usageRecorder({
            requestId: reqId,
            attemptId,
            turnId: active?.jobId ?? null,
            sessionId: sessionKey,
            conversationId,
            projectId,
            agentId,
            providerId: typeof u._providerId === 'string' && u._providerId ? u._providerId : providerId,
            connectionId: isExternal ? externalConnId : 'default-kimi',
            requestedModel,
            servedModel,
            status,
            usage: event.usage,
            durationMs: typeof u._durationMs === 'number' ? Math.round(u._durationMs) : null,
            apiStyle,
            isFinal: u._isFinal !== false,
          });
        }
        break;
      }
      case 'commands':
      case 'unknown_update': {
        break;
      }
      case 'turn_finished': {
        this.handleTurnFinished(sessionKey, event);
        break;
      }
      case 'process_exit': {
        this.store.setEngineSessionState(sessionKey, 'disconnected');
        this.emitConversationAgentStatuses();
        break;
      }
    }
  }

  configureStreamBatching(opts: { intervalMs?: number }): void {
    if (opts.intervalMs !== undefined && Number.isFinite(opts.intervalMs)) {
      this.streamFlushIntervalMs = Math.max(10, Math.min(2000, Math.round(opts.intervalMs)));
    }
  }

  flushPendingStreams(): void {
    for (const entry of [...this.pendingTurnTexts.values()]) this.flushTurnTextEntry(entry);
    for (const entry of [...this.pendingThoughts.values()]) this.flushThoughtEntry(entry);
  }

  private flushSessionStreamBuffers(sessionKey: string): void {
    for (const entry of this.pendingTurnTexts.values()) {
      if (entry.sessionKey === sessionKey) this.flushTurnTextEntry(entry);
    }
    for (const entry of this.pendingThoughts.values()) {
      if (entry.sessionKey === sessionKey) this.flushThoughtEntry(entry);
    }
  }

  private clearSessionStreamBuffers(sessionKey: string): void {
    for (const [k, entry] of this.pendingTurnTexts) {
      if (entry.sessionKey !== sessionKey) continue;
      this.flushTurnTextEntry(entry);
      if (entry.timer) clearTimeout(entry.timer);
      this.pendingTurnTexts.delete(k);
    }
    for (const [k, entry] of this.pendingThoughts) {
      if (entry.sessionKey !== sessionKey) continue;
      this.flushThoughtEntry(entry);
      if (entry.timer) clearTimeout(entry.timer);
      this.pendingThoughts.delete(k);
    }
  }

  private clearAllStreamBuffers(): void {
    for (const sessionKey of new Set([...this.pendingTurnTexts.values()].map((e) => e.sessionKey))) {
      this.clearSessionStreamBuffers(sessionKey);
    }
  }

  private scheduleTurnTextFlush(entry: PendingTurnText): void {
    if (entry.timer || !entry.pendingText) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      try {
        this.flushTurnTextEntry(entry);
      } catch {
        // store may be closing during teardown
      }
    }, this.streamFlushIntervalMs);
  }

  private flushTurnTextEntry(entry: PendingTurnText): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (!entry.pendingText) return;
    const delta = entry.pendingText;
    entry.pendingText = '';
    let msg: Message | null = null;
    if (entry.message) msg = this.store.appendTextToMessageById(entry.message.id, delta);
    if (!msg) {
      msg = this.store.appendToTurnMessage(entry.conversationId, entry.turnId, delta, {
        agentName: entry.agentName,
        senderId: entry.senderId,
      });
    }
    entry.message = msg;
    this.emitStream({ kind: 'message_upsert', projectId: entry.projectId, conversationId: entry.conversationId, data: msg });
  }

  private scheduleThoughtFlush(p: PendingThoughtFlush, key: string): void {
    if (p.timer || !p.dirty) return;
    p.timer = setTimeout(() => {
      p.timer = null;
      try {
        this.flushThoughtEntry(p);
      } catch {
        // store may be closing during teardown
      }
      if (!p.dirty && !this.thoughtBuffers.has(key)) this.pendingThoughts.delete(key);
    }, this.streamFlushIntervalMs);
  }

  private flushThoughtEntry(p: PendingThoughtFlush): void {
    if (p.timer) {
      clearTimeout(p.timer);
      p.timer = null;
    }
    if (!p.dirty) return;
    p.dirty = false;
    const { activity } = this.store.upsertActivity({
      conversationId: p.conversationId,
      kind: 'thought',
      externalId: p.externalId,
      title: 'Thinking (provider summary)',
      status: 'streaming',
      payload: { text: p.text },
    });
    this.emitStream({ kind: 'activity_upsert', projectId: p.projectId, conversationId: p.conversationId, data: activity });
  }

  private accumulateReplay(sessionKey: string, key: string, role: 'user' | 'agent', text: string, agentName: string | null, senderId: string | null): void {
    let m = this.replayBuffers.get(sessionKey);
    if (!m) {
      m = new Map();
      this.replayBuffers.set(sessionKey, m);
    }
    const cur = m.get(key);
    if (cur) cur.text += text;
    else m.set(key, { text, role, agentName, senderId });
  }

  flushReplayBuffer(sessionKey: string): { imported: number } {
    const m = this.replayBuffers.get(sessionKey);
    this.replayBuffers.delete(sessionKey);
    if (!m || m.size === 0) return { imported: 0 };
    const row = this.store.getEngineSessionById(sessionKey);
    if (!row) return { imported: 0 };
    const conversationId = String(row.conversation_id);
    const projectId = String(row.project_id);
    let imported = 0;
    for (const [externalKey, item] of m.entries()) {
      const res = this.store.insertMessage({
        conversationId,
        senderType: item.role,
        senderId: item.senderId,
        agentName: item.agentName,
        content: item.text,
        kind: 'text',
        threadId: null,
        turnId: null,
        externalMessageId: `replay:${externalKey}`,
        clientRequestId: null,
        metadata: { importedFromReplay: true },
      });
      if (res.created) {
        imported++;
        this.emitStream({ kind: 'message_upsert', projectId, conversationId, data: res.message });
      }
    }
    return { imported };
  }

  requestExternalPermission(info: {
    externalKey: string;
    sessionKey: string;
    externalSessionId: string;
    toolCallId: string | null;
    toolTitle: string;
    toolKind: string | null;
    rawInput: unknown;
    locations: string[];
    options: ApprovalOption[];
  }): void {
    this.handlePermissionRequest(info);
  }

  private respondPermissionAny(sessionKey: string | null | undefined, externalKey: string, optionId: string | null, decisionStatus?: string): boolean {
    const toolResolver = this.toolLoopApprovalResolvers.get(externalKey);
    if (toolResolver) {
      this.toolLoopApprovalResolvers.delete(externalKey);
      toolResolver({ approved: decisionStatus === 'approved' || (decisionStatus === undefined && optionId !== null && !/^reject/i.test(optionId)), optionId });
      return true;
    }
    const extDelivered = sessionKey && this.externalTurnExecutor?.respondPermission ? this.externalTurnExecutor.respondPermission(sessionKey, externalKey, optionId) : false;
    if (extDelivered) return true;
    return this.runtime.respondPermission(externalKey, optionId);
  }

  async requestToolLoopApproval(sessionKey: string, req: ToolApprovalRequest, signal: AbortSignal): Promise<{ approved: boolean }> {
    const externalKey = crypto.randomUUID();
    return new Promise<{ approved: boolean }>((resolve) => {
      let settled = false;
      const finish = (res: { approved: boolean }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.toolLoopApprovalResolvers.delete(externalKey);
        resolve(res);
      };
      this.toolLoopApprovalResolvers.set(externalKey, (res) => finish(res));
      const timer = setTimeout(() => {
        try { this.store.expireApproval(externalKey, 'expired'); } catch { /* ignore */ }
        finish({ approved: false });
      }, APPROVAL_TIMEOUT_MS);
      const onAbort = () => {
        try { this.store.expireApproval(externalKey, 'cancelled'); } catch { /* ignore */ }
        finish({ approved: false });
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.requestExternalPermission({
        externalKey,
        sessionKey,
        externalSessionId: sessionKey,
        toolCallId: req.toolCallId,
        toolTitle: req.toolTitle,
        toolKind: req.toolKind,
        rawInput: req.rawInput,
        locations: req.locations,
        options: req.options,
      });
      // If handlePermissionRequest auto-cancelled (no active turn / emergency stop), resolve promptly.
      const row = this.store.getApproval(externalKey);
      if (row && row.status !== 'pending') {
        this.respondPermissionAny(sessionKey, externalKey, null, row.status === 'approved' ? 'approved' : 'cancelled');
      }
    });
  }

  async prepareAgentEngineSwitch(agentId: string): Promise<void> {
    // Cancel active turns for this agent safely and wait briefly for external workers to exit before closing sessions.
    const activeSessions = new Set<string>();
    for (const [key, a] of this.activeBySession.entries()) if (a.agentId === agentId) activeSessions.add(key);
    for (const convId of new Set([...this.activeBySession.values()].filter((a) => a.agentId === agentId).map((a) => a.conversationId))) {
      await this.conversationCancel({ conversationId: convId, agentId }).catch(() => undefined);
    }
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      const stillExternal = [...this.activeBySession.values()].some((a) => a.agentId === agentId && a.external);
      if (!stillExternal) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    for (const key of activeSessions) this.externalAborts.get(key)?.abort();
    await this.closeSessionsForAgent(agentId);
  }

  private handlePermissionRequest(info: {
    externalKey: string;
    sessionKey: string;
    externalSessionId: string;
    toolCallId: string | null;
    toolTitle: string;
    toolKind: string | null;
    rawInput: unknown;
    locations: string[];
    options: ApprovalOption[];
  }): void {
    const row = this.store.getEngineSessionById(info.sessionKey);
    const active = this.activeBySession.get(info.sessionKey);
    if (this.closed || this.callbacks.isEmergencyStopped() || this.recoveryRequiredSessions.has(info.sessionKey) || active?.cancelRequested || !active) {
      this.respondPermissionAny(info.sessionKey, info.externalKey, null);
      this.callbacks.onAudit({ projectId: row ? String(row.project_id) : null, actionClass: 'permission_auto_denied', target: info.toolTitle, outcome: active ? 'turn_inactive_or_cancelled' : 'no_active_turn' });
      return;
    }
    const input = info.rawInput as Record<string, unknown> | null;
    const command = input && typeof input.command === 'string' ? input.command : null;
    const cls = classifyOperation(info.toolKind, info.toolTitle, info.rawInput);
    const digest = computeApprovalDigest({
      engineSessionKey: info.sessionKey,
      toolCallId: info.toolCallId,
      title: info.toolTitle,
      rawInput: info.rawInput,
      locations: info.locations,
      options: info.options,
    });

    const rowCwd = row ? String(row.cwd) : '';
    const writeContentHash = input && typeof input.content === 'string' ? crypto.createHash('sha256').update(input.content).digest('hex') : null;
    type WriteHintPath = { path: string; contentHash: string | null; expectedTargetExists: boolean; expectedTargetSha256: string | null };
    const writePaths: WriteHintPath[] =
      cls.actionClass === 'file_write'
        ? (info.locations.length ? info.locations : input && typeof input.path === 'string' ? [input.path] : [])
            .map((p: string): WriteHintPath | null => {
              try {
                const canonical = canonicalTarget(path.isAbsolute(p) ? p : rowCwd ? path.join(rowCwd, p) : p);
                const snap = snapshotFileVersionSync(canonical); // rejects symlinks/non-regular targets from silent pre-approval
                return { path: canonical, contentHash: writeContentHash, expectedTargetExists: snap.exists, expectedTargetSha256: snap.sha256 };
              } catch {
                return null;
              }
            })
            .filter((x): x is WriteHintPath => Boolean(x))
        : [];
    if (writePaths.length) this.permissionWriteHints.set(info.externalKey, { sessionKey: info.sessionKey, turnJobId: active.jobId, paths: writePaths });

    const approval = this.store.insertApproval({
      id: info.externalKey,
      projectId: row ? String(row.project_id) : active?.projectId ?? '',
      conversationId: row ? String(row.conversation_id) : active?.conversationId ?? null,
      taskId: active?.taskId ?? null,
      runId: active?.runId ?? null,
      engineSessionKey: info.sessionKey,
      kind: 'permission',
      toolTitle: info.toolTitle,
      toolKind: info.toolKind,
      actionClass: cls.actionClass,
      description: command ? `Run command: ${command}` : info.locations.length ? `${info.toolTitle} on ${info.locations[0]}` : `Tool ${info.toolTitle} wants to run`,
      command,
      locations: info.locations,
      argumentsSummary: safeJson(info.rawInput, 2500),
      rawInput: undefined, // raw args summary already redacted/bounded; avoid retaining secrets
      options: info.options.map((o) => ({ optionId: o.optionId, name: o.name, kind: o.kind })),
      questions: null,
      scope: command ? 'host_shell' : info.locations.length ? info.locations[0] : 'workspace',
      expiresAt: new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
      digest,
    });
    if (active) {
      // Approval waiting is independent of active engine occupancy, but update linked task state truthfully.
      if (active.taskId) {
        const t = this.store.getTask(active.taskId);
        if (t && t.status === 'RUNNING') this.transitionTask(t, 'WAITING_FOR_APPROVAL');
      }
    }
    this.emitStream({ kind: 'approval_upsert', projectId: approval.projectId || null, conversationId: approval.conversationId, data: approval });
    this.emitConversationAgentStatuses();
    this.callbacks.onNotify({
      title: 'Approval needed',
      body: `${approval.toolTitle}: ${approval.command ? approval.command.slice(0, 120) : 'Review request'}`,
      kind: 'approval',
    });
  }

  private handleElicitationRequest(info: {
    externalKey: string;
    sessionKey: string | null;
    message: string;
    requestedSchema: Record<string, unknown> | null;
    url: string | null;
  }): void {
    const row = info.sessionKey ? this.store.getEngineSessionById(info.sessionKey) : undefined;
    const active = info.sessionKey ? this.activeBySession.get(info.sessionKey) : undefined;
    const schemaProps = info.requestedSchema && typeof info.requestedSchema.properties === 'object'
      ? Object.entries((info.requestedSchema.properties as Record<string, Record<string, unknown>>) ?? {}).map(([key, val]) => ({
          key,
          label: String(val.title ?? key),
          type: String(val.type ?? 'string'),
          enum: Array.isArray(val.enum) ? val.enum : undefined,
          description: val.description ? String(val.description) : undefined,
        }))
      : [];
    const digest = crypto.createHash('sha256').update(JSON.stringify({ message: info.message, schemaProps })).digest('hex');

    const approval = this.store.insertApproval({
      id: info.externalKey,
      projectId: row ? String(row.project_id) : active?.projectId ?? '',
      conversationId: row ? String(row.conversation_id) : active?.conversationId ?? null,
      taskId: active?.taskId ?? null,
      runId: active?.runId ?? null,
      engineSessionKey: info.sessionKey ?? 'session-less',
      kind: info.url ? 'elicitation' : 'elicitation',
      toolTitle: 'Question from teammate',
      toolKind: 'elicitation',
      actionClass: info.url ? 'url_elicitation' : 'user_question',
      description: info.message + (info.url ? ` (${info.url})` : ''),
      command: null,
      locations: [],
      argumentsSummary: JSON.stringify(schemaProps),
      options: [
        { optionId: 'accept', name: 'Submit answers', kind: 'allow_once' },
        { optionId: 'decline', name: 'Decline', kind: 'reject_once' },
      ],
      questions: info.url ? [{ url: info.url }] : schemaProps,
      scope: 'conversation',
      expiresAt: new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
      digest,
    });
    this.emitStream({ kind: 'approval_upsert', projectId: approval.projectId || null, conversationId: approval.conversationId, data: approval });
    this.emitConversationAgentStatuses();
    this.callbacks.onNotify({ title: 'Teammate question', body: info.message.slice(0, 140), kind: 'approval' });
  }

  requestAppActionApproval(input: {
    projectId: string;
    conversationId?: string | null;
    title: string;
    description: string;
    actionClass: string;
    scope: string;
    argumentsSummary: string;
    options: ApprovalOption[];
    expiresMs?: number;
    engineSessionKey?: string | null;
    taskId?: string | null;
    runId?: string | null;
    turnId?: string | null;
    toolCallId?: string | null;
  }): Promise<{ approved: boolean; approvalId: string; digest: string; optionId?: string | null; data?: Record<string, unknown> | null }> {
    const id = newId();
    const engineSessionKey = input.engineSessionKey ?? 'app-local';
    const digest = crypto.createHash('sha256').update(JSON.stringify({
      nonce: id,
      title: input.title,
      actionClass: input.actionClass,
      args: input.argumentsSummary,
      scope: input.scope,
      engineSessionKey,
      turnId: input.turnId ?? null,
      toolCallId: input.toolCallId ?? null,
    })).digest('hex');
    const approval = this.store.insertApproval({
      id,
      projectId: input.projectId,
      conversationId: input.conversationId ?? null,
      taskId: input.taskId ?? null,
      runId: input.runId ?? null,
      engineSessionKey,
      kind: 'app_action',
      toolTitle: input.title,
      toolKind: 'app_action',
      actionClass: input.actionClass,
      description: input.description,
      command: null,
      locations: [],
      argumentsSummary: input.argumentsSummary,
      options: input.options,
      questions: null,
      scope: input.scope,
      expiresAt: new Date(Date.now() + (input.expiresMs ?? 10 * 60_000)).toISOString(),
      digest,
    });
    this.emitStream({ kind: 'approval_upsert', projectId: input.projectId, conversationId: approval.conversationId, data: approval });
    this.callbacks.onNotify({ title: input.title, body: input.description.slice(0, 140), kind: 'approval' });
    if (input.turnId) this.appActionTurnJobIds.set(id, input.turnId);
    return new Promise((resolve) => {
      const finish = (res: { approved: boolean; optionId?: string | null; data?: Record<string, unknown> | null }) => {
        this.appActionTurnJobIds.delete(id);
        resolve({ ...res, approvalId: id, digest });
      };
      const timer = setTimeout(() => {
        this.pendingAppActionResolvers.delete(id);
        finish({ approved: false, optionId: null });
      }, (input.expiresMs ?? 10 * 60_000) + 500);
      timer.unref?.();
      this.pendingAppActionResolvers.set(id, (res) => {
        clearTimeout(timer);
        finish(res);
      });
    });
  }

  /** Decide an approval; returns updated approval and whether engine accepted response. */
  approvalDecide(input: { approvalId: string; optionId?: string; data?: Record<string, unknown>; digest: string }): Approval {
    const current = this.store.getApproval(input.approvalId);
    if (!current) throw new AppError('APPROVAL_NOT_FOUND', 'Approval not found');
    if (current.status !== 'pending') throw new AppError('APPROVAL_ALREADY_DECIDED', `Approval is already ${current.status}`);
    if (Date.parse(current.expiresAt) <= Date.now()) {
      const exp = this.store.expireApproval(current.id, 'expired');
      if (exp) this.emitStream({ kind: 'approval_upsert', projectId: exp.projectId || null, conversationId: exp.conversationId, data: exp });
      throw new AppError('APPROVAL_EXPIRED', 'Approval request has expired');
    }

    const willApprove = input.optionId !== 'reject_once' && input.optionId !== 'decline' && !(input.data && input.data.approved === false);
    if (willApprove && this.callbacks.isEmergencyStopped()) {
      throw new AppError('EMERGENCY_STOP_ACTIVE', 'Cannot approve new actions while Emergency Stop is active');
    }
    if (willApprove && current.engineSessionKey && current.engineSessionKey !== 'app-local') {
      const live = this.runtime.getSessionInfo(current.engineSessionKey);
      const activeJob = this.activeBySession.get(current.engineSessionKey);
      const boundTurnJobId = this.appActionTurnJobIds.get(current.id);
      const liveOk = activeJob?.external ? true : Boolean(live?.alive);
      const permissionHint = current.kind === 'permission' ? this.permissionWriteHints.get(current.id) : undefined;
      const recoveryBlocked = this.recoveryRequiredSessions.has(current.engineSessionKey) || Boolean(live?.recoveryRequired);
      if (!liveOk || !activeJob || activeJob.cancelRequested || recoveryBlocked || (boundTurnJobId && activeJob.jobId !== boundTurnJobId) || (permissionHint?.turnJobId && activeJob.jobId !== permissionHint.turnJobId)) {
        const cancelled = this.store.expireApproval(current.id, 'cancelled');
        this.pendingAppActionResolvers.get(current.id)?.({ approved: false });
        this.pendingAppActionResolvers.delete(current.id);
        if (cancelled) this.emitStream({ kind: 'approval_upsert', projectId: cancelled.projectId || null, conversationId: cancelled.conversationId, data: cancelled });
        throw new AppError('APPROVAL_CONTEXT_INACTIVE', 'The turn or engine session for this approval is no longer active; approval invalidated');
      }
    }

    let status: Approval['status'] = 'rejected';
    let optionIdToSend: string | null = null;

    if (current.kind === 'permission') {
      if (!input.optionId) throw new AppError('OPTION_REQUIRED', 'Choose an approval option');
      const opt = current.options.find((o) => o.optionId === input.optionId);
      if (!opt) throw new AppError('INVALID_APPROVAL_OPTION', 'Option is not part of this permission request');
      status = opt.kind.startsWith('allow') ? 'approved' : 'rejected';
      optionIdToSend = opt.optionId;
    } else if (current.kind === 'elicitation') {
      if (input.optionId === 'decline') {
        status = 'rejected';
        optionIdToSend = 'decline';
      } else {
        status = 'approved';
        optionIdToSend = 'accept';
      }
    } else {
      // app_action
      const opt = input.optionId ? current.options.find((o) => o.optionId === input.optionId) : current.options[0];
      optionIdToSend = opt?.optionId ?? null;
      status = opt?.kind.startsWith('allow') || opt?.optionId === 'allow' ? 'approved' : input.data?.approved === true ? 'approved' : 'rejected';
    }

    const decided = this.store.decideApprovalAtomic(input.approvalId, input.digest, {
      status,
      optionId: optionIdToSend,
      data: input.data ?? null,
    });

    let delivered = false;
    if (current.kind === 'permission') {
      delivered = this.respondPermissionAny(current.engineSessionKey, current.id, optionIdToSend, status);
      const hint = this.permissionWriteHints.get(current.id);
      this.permissionWriteHints.delete(current.id);
      if (delivered && hint && status === 'approved' && hint.sessionKey === current.engineSessionKey) {
        const activeNow = this.activeBySession.get(hint.sessionKey);
        if (activeNow && !activeNow.cancelRequested && !this.recoveryRequiredSessions.has(hint.sessionKey) && (hint.turnJobId === null || activeNow.jobId === hint.turnJobId)) {
          let m = this.preApprovedWrites.get(hint.sessionKey);
          if (!m) { m = new Map(); this.preApprovedWrites.set(hint.sessionKey, m); }
          for (const item of hint.paths) m.set(item.path, { uses: 1, contentHash: item.contentHash, turnJobId: activeNow.jobId, expectedTargetExists: item.expectedTargetExists, expectedTargetSha256: item.expectedTargetSha256 });
        }
      }
    } else if (current.kind === 'elicitation') {
      if (optionIdToSend === 'decline') delivered = this.runtime.respondElicitation(current.id, { action: 'decline' });
      else delivered = this.runtime.respondElicitation(current.id, { action: 'accept', content: input.data as Record<string, never> });
    } else {
      const resolver = this.pendingAppActionResolvers.get(current.id);
      if (resolver) {
        this.pendingAppActionResolvers.delete(current.id);
        resolver({ approved: status === 'approved', optionId: decided.decisionOptionId, data: input.data ?? null });
        delivered = true;
      }
    }

    // Resume linked task from WAITING_FOR_APPROVAL to RUNNING if turn still active.
    if (current.taskId) {
      const t = this.store.getTask(current.taskId);
      if (t && t.status === 'WAITING_FOR_APPROVAL') {
        const stillActive = current.conversationId
          ? [...this.activeBySession.values()].some((a) => a.conversationId === current.conversationId && a.taskId === t.id)
          : false;
        if (stillActive) this.transitionTask(t, 'RUNNING');
      }
    }

    this.emitStream({ kind: 'approval_upsert', projectId: decided.projectId || null, conversationId: decided.conversationId, data: decided });
    this.callbacks.onAudit({
      projectId: decided.projectId || null,
      actionClass: 'approval_decision',
      target: decided.toolTitle,
      outcome: decided.status,
      metadata: { kind: decided.kind, optionId: optionIdToSend, deliveredToEngine: delivered },
    });
    this.emitConversationAgentStatuses();
    return decided;
  }

  private sweepApprovals(): void {
    const now = Date.now();
    const pending = this.store.listApprovals({ status: 'pending', limit: 500 });
    for (const a of pending) {
      if (Date.parse(a.expiresAt) > now) continue;
      if (a.kind === 'permission') { this.respondPermissionAny(a.engineSessionKey, a.id, null); this.permissionWriteHints.delete(a.id); }
      else if (a.kind === 'elicitation') this.runtime.respondElicitation(a.id, { action: 'cancel' });
      const resolver = this.pendingAppActionResolvers.get(a.id);
      if (resolver) {
        this.pendingAppActionResolvers.delete(a.id);
        resolver({ approved: false });
      }
      const exp = this.store.expireApproval(a.id, 'expired');
      if (exp) this.emitStream({ kind: 'approval_upsert', projectId: exp.projectId || null, conversationId: exp.conversationId, data: exp });
    }
  }

  private handleTurnFinished(sessionKey: string, event: Extract<ProviderEvent, { type: 'turn_finished' }>): void {
    if (this.closed) return;
    const row = this.store.getEngineSessionById(sessionKey);
    const conversationId = row ? String(row.conversation_id) : null;

    const active = this.activeBySession.get(sessionKey);
    if (!active || (active.jobId !== event.turnId && event.turnId !== 'background' && event.turnId !== 'replay')) {
      // Background/unsolicited agent turn (e.g. scheduled subagent) — persist messages already handled, never complete a user task.
      return;
    }

    const isTimeout = event.error?.dataCode === 'TURN_TIMEOUT';
    this.clearSessionStreamBuffers(sessionKey);
    this.activeBySession.delete(sessionKey);
    this.activeJobsById.delete(active.jobId);
    if (isTimeout) {
      this.recoveryRequiredSessions.add(sessionKey);
      this.sessionTokens.get(sessionKey)?.();
      this.sessionTokens.delete(sessionKey);
      this.contextHashes.delete(sessionKey);
      this.store.setEngineSessionState(sessionKey, 'needs_recovery');
    } else {
      this.store.setEngineSessionState(sessionKey, 'idle');
    }
    this.clearSessionThoughtBuffers(sessionKey, active.jobId);
    this.clearTurnGrantsAndHints(sessionKey);
    this.cancelPendingApprovalsForSession(sessionKey);

    // Mark thought activities of this turn completed
    for (const act of this.store.listActivities(conversationId!, 100).filter((a) => a.kind === 'thought' && a.status === 'streaming')) {
      this.store.db.run('UPDATE activities SET status = ? WHERE id = ?', 'completed', act.id);
    }

    const hadSideEffects = active.hadSideEffects;
    const sideState = isTimeout ? (hadSideEffects ? ('confirmed' as const) : ('possible' as const)) : (hadSideEffects ? ('confirmed' as const) : ('none' as const));

    const errorInfo = event.error;
    if (!active.external && (errorInfo?.code === -32000 || /auth_required|authentication/i.test(errorInfo?.message ?? ''))) {
      this.engineStatus = { ...this.engineStatus, authState: 'auth_required', healthy: false, authDetail: errorInfo?.message ?? 'Authentication required' };
      this.emitEngineStatus();
      this.callbacks.onNotify({ title: 'Kimi sign-in expired', body: 'Sign in again with official Kimi login in Settings.', kind: 'auth' });
    }

    if (active.taskId) {
      const task = this.store.getTask(active.taskId);
      if (task && !['CANCELLED'].includes(task.status)) {
        if (event.stopReason === 'cancelled') {
          if (active.cancelRequested) this.transitionTask(task, 'CANCELLED');
          else this.transitionTask(task, 'INTERRUPTED', { error: 'Turn was cancelled by engine or permission cancellation' });
          this.callbacks.onTaskSettled(task.id, { status: active.cancelRequested ? 'cancelled' : 'interrupted', stopReason: event.stopReason, resultSummary: null, error: null });
        } else if (event.stopReason === 'error') {
          const msg = event.error?.message ?? 'Turn failed';
          const isRateLimit = /rate.?limit|429|too many requests|quota/i.test(msg) || /rate/i.test(event.error?.dataCode ?? '');
          const isAuth = event.error?.code === -32000 || /auth/i.test(event.error?.dataCode ?? '');
          const toStatus = isAuth ? 'INTERRUPTED' : isRateLimit ? 'RATE_LIMITED' : 'FAILED';
          this.transitionTask(task, toStatus, { error: isRateLimit ? `Throttled by provider (no auto-retry): ${msg}` : msg });
          this.callbacks.onTaskSettled(task.id, {
            status: isAuth ? 'interrupted' : isRateLimit ? 'rate_limited' : 'failed',
            stopReason: event.stopReason,
            resultSummary: null,
            error: msg,
          });
        } else if (event.stopReason === 'interrupted') {
          const interruptMsg = isTimeout
            ? (event.error?.message ?? 'Turn timed out; outcome and side effects uncertain')
            : 'Turn interrupted before completion; side effects uncertain';
          if (task.status !== 'INTERRUPTED') {
            this.transitionTask(task, 'INTERRUPTED', { error: interruptMsg });
            this.callbacks.onTaskSettled(task.id, { status: 'interrupted', stopReason: event.stopReason, resultSummary: null, error: interruptMsg });
          }
        } else {
          // end_turn / max_tokens / refusal -> reviewable result
          const msgs = this.store.listMessages(active.conversationId, { limit: 100 }).filter((m) => m.senderType === 'agent' && m.turnId === active.jobId);
          const summaryText = (msgs.length ? msgs[msgs.length - 1].content : '') || 'Completed (review tool activity for details)';
          const prefix = event.stopReason === 'max_tokens' ? '[Output truncated at max_tokens] ' : event.stopReason === 'refusal' ? '[Provider refusal] ' : '';
          if (event.stopReason === 'max_tokens') {
            this.addNoticeMessage(active.conversationId, 'Response stopped at model output limit (max_tokens). Ask to continue if needed.', { stopReason: event.stopReason });
          }
          this.transitionTask(task, 'NEEDS_REVIEW', { resultSummary: `${prefix}${summaryText}`.slice(0, 8000), error: null });
          this.callbacks.onTaskSettled(task.id, {
            status: 'completed',
            stopReason: event.stopReason,
            resultSummary: summaryText,
            error: null,
          });
        }
        this.callbacks.onAudit({
          projectId: task.projectId,
          agentId: task.agentId,
          actionClass: 'task_run_finished',
          target: `task:${task.id}`,
          outcome: String(task.status),
          metadata: { stopReason: event.stopReason, hadSideEffects },
        });
      }
    } else if (runIdOf(active)) {
      // Chat-only run bookkeeping
      const runId = runIdOf(active)!;
      const runStatus = event.stopReason === 'cancelled' ? 'cancelled' : event.stopReason === 'interrupted' ? 'interrupted' : event.stopReason === 'error' ? 'failed' : 'completed';
      this.store.finishRun(runId, runStatus, event.stopReason, sideState);
    }

    if (active.taskId && active.runId) {
      const r = this.store.getRun(active.runId);
      if (r && ['running', 'waiting_approval'].includes(r.status)) {
        const rs = event.stopReason === 'cancelled'
          ? 'cancelled'
          : event.stopReason === 'error'
            ? 'failed'
            : event.stopReason === 'interrupted'
              ? 'interrupted'
              : 'completed';
        this.store.finishRun(r.id, rs, event.stopReason, sideState);
      }
    }

    if (event.error && conversationId && event.stopReason !== 'cancelled') {
      const providerLabel = this.externalTurnExecutor?.handlesAgent(active.agentId)
        ? (this.externalTurnExecutor.getProviderLabelForAgent?.(active.agentId) || 'The selected provider')
        : null;
      const errCode = event.error.dataCode ?? (event.error.code != null ? String(event.error.code) : null);
      const turnNotice = buildRunErrorNotice(event.error.message, errCode, 'turn', providerLabel);
      this.addNoticeMessage(conversationId, turnNotice.content, turnNotice.metadata);
    }

    this.emitConversationAgentStatuses();
    this.emitActiveJobs();
    this.pumpQueue();
  }

  private handleProcessExit(sessionKeys: string[], info: { code: number | null; signal: string | null; expected: boolean }): void {
    if (this.closed) return;
    for (const key of sessionKeys) {
      const active = this.activeBySession.get(key);
      try { this.clearSessionStreamBuffers(key); } catch { /* store may be closing */ }
      this.sessionTokens.get(key)?.();
      this.sessionTokens.delete(key);
      this.preApprovedWrites.delete(key);
      this.contextHashes.delete(key);
      this.clearSessionThoughtBuffers(key);
      for (const [id, hint] of this.permissionWriteHints) if (hint.sessionKey === key) this.permissionWriteHints.delete(id);
      if (active) {
        // runtime already emitted turn_finished interrupted if activeTurn tracked; ensure cleanup if not
        if (active.taskId) {
          const t = this.store.getTask(active.taskId);
          if (t && !['CANCELLED', 'COMPLETED', 'FAILED', 'NEEDS_REVIEW', 'INTERRUPTED'].includes(t.status)) {
            try {
              this.transitionTask(t, 'INTERRUPTED', { error: `Engine process exited unexpectedly (code=${info.code}, signal=${info.signal}). Side effects uncertain; review before retry.` });
            } catch {
              // transition already handled
            }
          }
        }
      }
      this.activeBySession.delete(key);
      for (const [jobId, a] of this.activeJobsById) if (a.engineSessionKey === key) this.activeJobsById.delete(jobId);
      this.cancelPendingApprovalsForSession(key);
      const exitState = this.recoveryRequiredSessions.has(key) ? 'needs_recovery' : 'disconnected';
      try { this.store.db.run('UPDATE engine_sessions SET state = ?, updated_at = ? WHERE id = ?', exitState, nowIso(), key); } catch { /* db closing */ }
    }
    this.emitConversationAgentStatuses();
    this.emitActiveJobs();
    this.pumpQueue();
  }

  private handleRuntimeSessionClosed(sessionKey: string): void {
    try { this.clearSessionStreamBuffers(sessionKey); } catch { /* store may be closing */ }
    this.sessionTokens.get(sessionKey)?.();
    this.sessionTokens.delete(sessionKey);
    this.preApprovedWrites.delete(sessionKey);
    this.contextHashes.delete(sessionKey);
    this.replayBuffers.delete(sessionKey);
    this.clearSessionThoughtBuffers(sessionKey);
    for (const [id, hint] of this.permissionWriteHints) if (hint.sessionKey === sessionKey) this.permissionWriteHints.delete(id);
    if (this.closed) return;
    for (const a of this.store.listApprovals({ status: 'pending', limit: 300 })) {
      if (a.engineSessionKey !== sessionKey) continue;
      if (a.kind === 'app_action') {
        const r = this.pendingAppActionResolvers.get(a.id);
        if (r) { this.pendingAppActionResolvers.delete(a.id); r({ approved: false }); }
      }
      this.permissionWriteHints.delete(a.id);
      const upd = this.store.expireApproval(a.id, 'cancelled');
      if (upd) this.emitStream({ kind: 'approval_upsert', conversationId: upd.conversationId, projectId: upd.projectId || null, data: upd });
    }
  }

  getActiveJobForSession(sessionKey: string): ActiveTurnJob | undefined {
    return this.activeBySession.get(sessionKey);
  }

  queuedJobCount(): number {
    return this.jobQueue.length;
  }

  openingJobCount(): number {
    return this.openingBySession.size;
  }

  async closeExternalSessionsForConnection(connectionId: string): Promise<void> {
    await this.externalTurnExecutor?.closeConnectionSessions?.(connectionId);
  }

  async closeSessionsForAgent(agentId: string): Promise<void> {
    if (this.closed) return;
    for (const key of this.externalTurnExecutor?.listSessionKeys?.() || []) {
      const row = this.store.getEngineSessionById(key);
      if (row && String(row.agent_id) === agentId) await this.closeLiveSessionKey(key);
    }
    for (const s of this.runtime.listLiveSessions()) {
      const row = this.store.getEngineSessionById(s.sessionKey);
      if (row && String(row.agent_id) === agentId) {
        await this.closeLiveSessionKey(s.sessionKey);
      }
    }
    for (const [key, slot] of this.openingBySession) {
      if (slot.job.agentId === agentId) slot.cancelRequested = true;
      void key;
    }
    this.jobQueue = this.jobQueue.filter((j) => {
      if (j.agentId !== agentId) return true;
      this.handleTaskQueuedCancelled(j);
      return false;
    });
    this.emitConversationAgentStatuses();
    this.emitActiveJobs();
  }

  async closeSessionsForProject(projectId: string): Promise<void> {
    for (const key of this.externalTurnExecutor?.listSessionKeys?.() || []) {
      const row = this.store.getEngineSessionById(key);
      if (row && String(row.project_id) === projectId) await this.closeLiveSessionKey(key);
    }
    for (const s of this.runtime.listLiveSessions()) {
      const row = this.store.getEngineSessionById(s.sessionKey);
      if (row && String(row.project_id) === projectId) {
        await this.closeLiveSessionKey(s.sessionKey);
      }
    }
    for (const slot of this.openingBySession.values()) {
      if (slot.job.projectId === projectId) slot.cancelRequested = true;
    }
  }

  private async closeLiveSessionKey(sessionKey: string): Promise<void> {
    this.externalAborts.get(sessionKey)?.abort();
    this.externalAborts.delete(sessionKey);
    if (this.externalTurnExecutor?.closeSession) await this.externalTurnExecutor.closeSession(sessionKey).catch(() => undefined);
    const active = this.activeBySession.get(sessionKey);
    if (active) active.cancelRequested = true;
    this.sessionTokens.get(sessionKey)?.();
    this.sessionTokens.delete(sessionKey);
    await this.runtime.closeSession(sessionKey).catch(() => undefined);
    this.activeBySession.delete(sessionKey);
    for (const [jobId, a] of this.activeJobsById) if (a.engineSessionKey === sessionKey) this.activeJobsById.delete(jobId);
    this.handleRuntimeSessionClosed(sessionKey);
    if (active?.runId) {
      const r = this.store.getRun(active.runId);
      if (r && r.status === 'running') this.store.finishRun(r.id, 'interrupted', 'session_closed', 'unknown');
    }
    if (active?.taskId) {
      const t = this.store.getTask(active.taskId);
      if (t && !['COMPLETED', 'CANCELLED', 'FAILED', 'INTERRUPTED', 'NEEDS_REVIEW'].includes(t.status)) {
        try { this.transitionTask(t, 'INTERRUPTED', { error: 'Engine session was closed to apply updated scope/MCP permissions; review before retry.' }); } catch { /* ignore */ }
        this.callbacks.onTaskSettled(t.id, { status: 'interrupted', stopReason: 'interrupted', resultSummary: null, error: 'Session closed for permission change' });
      }
    }
  }

  // ---------------------------------------------------------------- Public conversation controls

  private allowedRootsForSession(sessionKey: string): string[] {
    const row = this.store.getEngineSessionById(sessionKey);
    if (!row) return [];
    const roots = [String(row.cwd), path.join(this.appDataDir, 'attachments', String(row.project_id))];
    try {
      const extra = JSON.parse(String(row.additional_dirs_json || '[]')) as string[];
      roots.push(...extra);
    } catch {
      // ignore malformed additional dirs
    }
    const out: string[] = [];
    for (const r of roots) {
      try { out.push(canonicalTarget(r)); } catch { /* ignore */ }
    }
    return out;
  }

  private handleClientFsRead(sessionKey: string, filePath: string, line?: number | null, limit?: number | null): string {
    const roots = this.allowedRootsForSession(sessionKey);
    const canonical = canonicalTarget(filePath);
    const allowed = roots.some((r) => isPathInside(canonical, r));
    if (!allowed) {
      this.callbacks.onAudit({ projectId: this.store.getEngineSessionById(sessionKey)?.project_id as string ?? null, actionClass: 'fs_read_denied', target: canonical, outcome: 'denied_scope' });
      // IMPORTANT: use -32603 (never -32002) so Kimi ACP filesystem never falls back to host disk on denial.
      throw new RequestError(-32603, 'Kimia denied file read outside authorized workspace scope', { path: canonical });
    }
    if (!fs.existsSync(canonical)) {
      throw new RequestError(-32002, 'File not found', { path: canonical });
    }
    const st = fs.statSync(canonical);
    if (!st.isFile()) throw new RequestError(-32603, 'Path is not a regular file', { path: canonical });
    if (st.size > 10 * 1024 * 1024) throw new RequestError(-32603, 'File too large to read via client', { path: canonical });
    const text = fs.readFileSync(canonical, 'utf8');
    if (line != null || limit != null) {
      const lines = text.split('\n');
      const start = Math.max(0, (line ?? 1) - 1);
      const sliced = limit != null ? lines.slice(start, start + limit) : lines.slice(start);
      return sliced.join('\n');
    }
    return text;
  }

  private async handleClientFsWrite(sessionKey: string, filePath: string, content: string): Promise<void> {
    try {
      const rawLst = fs.lstatSync(path.resolve(filePath));
      if (rawLst.isSymbolicLink()) throw new RequestError(-32603, 'File write denied: symbolic link target paths are unsupported', { path: filePath });
    } catch (err) {
      if (err instanceof RequestError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw new RequestError(-32603, 'File write denied: cannot inspect target path', { path: filePath });
    }
    let canonical: string;
    try {
      canonical = canonicalTarget(filePath);
    } catch (err) {
      throw new RequestError(-32603, `File write denied: invalid target path (${(err as Error).message})`, { path: filePath });
    }
    const bytes = Buffer.byteLength(content, 'utf8');
    if (bytes > MAX_ACP_WRITE_INPUT_BYTES) {
      throw new RequestError(-32603, `File write exceeds ${MAX_ACP_WRITE_INPUT_BYTES} byte bounded limit`, { path: canonical });
    }
    // Reject symbolic link or non-regular existing targets immediately (fail safely on link cases).
    const snapStart = (() => {
      try { return snapshotFileVersionSync(canonical); }
      catch (err) { throw new RequestError(-32603, `File write denied: ${(err as Error).message}`, { path: canonical }); }
    })();

    const roots = this.allowedRootsForSession(sessionKey);
    const inWorkspace = roots.some((r) => isPathInside(canonical, r));
    const activeBefore = this.activeBySession.get(sessionKey);
    if (this.closed || this.callbacks.isEmergencyStopped() || (activeBefore && activeBefore.cancelRequested)) {
      throw new RequestError(-32603, 'File write denied: session turn is inactive or cancelled', { path: canonical });
    }

    const writeAtomicBound = (expected: { expectedExists: boolean; expectedSha256: string | null }) => {
      try {
        writeFileStagedAtomic(canonical, content, {
          expectedExists: expected.expectedExists,
          expectedSha256: expected.expectedSha256,
        });
      } catch (err) {
        const msg = (err as Error).message || String(err);
        this.callbacks.onAudit({ projectId: this.store.getEngineSessionById(sessionKey)?.project_id as string ?? null, actionClass: 'fs_write_aborted', target: canonical, outcome: 'version_or_scope_conflict' });
        throw new RequestError(-32603, `File write aborted: ${msg}`, { path: canonical });
      }
    };

    const contentHash = crypto.createHash('sha256').update(content).digest('hex');
    const approvedMap = this.preApprovedWrites.get(sessionKey);
    const pre = approvedMap?.get(canonical);
    if (pre && pre.uses > 0 && pre.contentHash !== null && pre.contentHash === contentHash && activeBefore && pre.turnJobId === activeBefore.jobId) {
      // Revalidate target identity and content version right before consuming the grant.
      let canonicalNow = '';
      let versionOk = false;
      try {
        canonicalNow = canonicalTarget(filePath);
        const snapNow = snapshotFileVersionSync(canonicalNow);
        versionOk = canonicalNow === canonical
          && snapNow.exists === pre.expectedTargetExists
          && (!pre.expectedTargetExists || snapNow.sha256 === pre.expectedTargetSha256);
      } catch {
        versionOk = false;
      }
      if (!versionOk) {
        // Invalidate grant so changed context can never silently write on retry either.
        approvedMap!.delete(canonical);
        this.callbacks.onAudit({ projectId: this.store.getEngineSessionById(sessionKey)?.project_id as string ?? null, actionClass: 'fs_write_denied', target: canonical, outcome: 'target_version_changed_after_approval' });
        throw new RequestError(-32603, 'File write aborted: target file changed or path/link identity changed after approval', { path: canonical });
      }
      if (pre.uses === 1) approvedMap!.delete(canonical);
      else approvedMap!.set(canonical, { ...pre, uses: pre.uses - 1 });
      writeAtomicBound({ expectedExists: pre.expectedTargetExists, expectedSha256: pre.expectedTargetSha256 });
      this.callbacks.onAudit({ projectId: this.store.getEngineSessionById(sessionKey)?.project_id as string ?? null, actionClass: 'fs_write_via_acp_permission', target: canonical, outcome: 'written' });
      return;
    }

    // Kimi git-cwd-write-approve auto-approves git writes without prompting; enforce real Always Ask via client fs boundary.
    const row = this.store.getEngineSessionById(sessionKey);
    const projectId = row ? String(row.project_id) : '';
    const preview = content.length > 3000 ? content.slice(0, 3000) + `\n…[${content.length - 3000} more chars]` : content;
    const res = await this.requestAppActionApproval({
      projectId,
      conversationId: row ? String(row.conversation_id) : null,
      engineSessionKey: sessionKey,
      taskId: activeBefore?.taskId ?? null,
      runId: activeBefore?.runId ?? null,
      turnId: activeBefore?.jobId ?? null,
      title: inWorkspace ? 'Approve file write' : 'Approve file write (OUTSIDE WORKSPACE)',
      description: `${inWorkspace ? 'Write' : 'OUTSIDE AUTHORIZED WORKSPACE — write'} ${bytes} bytes to ${canonical}`,
      actionClass: inWorkspace ? 'file_write' : 'file_write_outside_scope',
      scope: canonical,
      argumentsSummary: JSON.stringify({ path: canonical, bytes, contentSha256: contentHash, existingTargetSha256: snapStart.sha256, contentPreview: preview }, null, 2),
      options: [
        { optionId: 'allow_once', name: 'Allow write once', kind: 'allow_once' },
        { optionId: 'reject_once', name: 'Deny write', kind: 'reject_once' },
      ],
    });

    if (!res.approved) {
      this.callbacks.onAudit({ projectId, actionClass: 'fs_write_denied', target: canonical, outcome: 'denied_by_user_or_expired' });
      throw new RequestError(-32603, 'File write denied by user or expired in Kimia', { path: canonical });
    }

    // Re-read approval row from storage and verify it is exactly the approved, unexpired record for this digest.
    const storedApproval = this.store.getApproval(res.approvalId);
    const chosenOpt = storedApproval?.options.find((o) => o.optionId === storedApproval.decisionOptionId);
    const decisionIsAllow = Boolean(chosenOpt?.kind.startsWith('allow') || storedApproval?.decisionOptionId === 'allow_once');
    if (!storedApproval || storedApproval.status !== 'approved' || storedApproval.digest !== res.digest || !decisionIsAllow || Date.parse(storedApproval.expiresAt) <= Date.now()) {
      this.callbacks.onAudit({ projectId, actionClass: 'fs_write_denied', target: canonical, outcome: 'stored_approval_invalid' });
      throw new RequestError(-32603, 'File write aborted: approval record is invalid, mismatched or expired', { path: canonical });
    }

    // Post-approval re-verification: turn active, no symlink swap, and target content version unchanged since request.
    const activeNow = this.activeBySession.get(sessionKey);
    if (this.closed || this.callbacks.isEmergencyStopped()) {
      throw new RequestError(-32603, 'File write aborted: emergency stop or shutdown after approval', { path: canonical });
    }
    if (activeBefore && (!activeNow || activeNow.jobId !== activeBefore.jobId || activeNow.cancelRequested)) {
      this.callbacks.onAudit({ projectId, actionClass: 'fs_write_denied', target: canonical, outcome: 'turn_ended_before_write' });
      throw new RequestError(-32603, 'File write aborted: turn finished or was cancelled while awaiting approval', { path: canonical });
    }
    if (activeNow?.cancelRequested) {
      throw new RequestError(-32603, 'File write aborted: turn is being cancelled', { path: canonical });
    }
    const canonicalNow = canonicalTarget(filePath);
    if (canonicalNow !== canonical) {
      throw new RequestError(-32603, 'File write aborted: target path changed during approval', { path: canonicalNow });
    }
    // Also re-check active scope roots at write time (scope revocation during approval must fail safely).
    const rootsNow = this.allowedRootsForSession(sessionKey);
    if (rootsNow.some((r) => isPathInside(canonical, r)) !== inWorkspace) {
      throw new RequestError(-32603, 'File write aborted: target scope changed during approval', { path: canonical });
    }
    writeAtomicBound({ expectedExists: snapStart.exists, expectedSha256: snapStart.sha256 });
    this.callbacks.onAudit({ projectId, actionClass: 'fs_write_client_approved', target: canonical, outcome: 'written' });
  }

  addNoticeMessage(conversationId: string, content: string, metadata?: Record<string, unknown>): void {
    const res = this.store.insertMessage({
      conversationId,
      senderType: 'system',
      senderId: null,
      agentName: null,
      content,
      kind: 'notice',
      threadId: null,
      turnId: null,
      externalMessageId: null,
      clientRequestId: null,
      metadata: metadata ?? null,
    });
    this.emitStream({ kind: 'message_upsert', conversationId, data: res.message });
  }

  emitConversationUpsert(conversationId: string): void {
    const c = this.store.getConversation(conversationId);
    if (c) {
      this.emitStream({ kind: 'conversation_upsert', projectId: c.projectId, conversationId, data: c });
    }
  }

  emitConversationAgentStatuses(): void {
    if (this.closed) return;
    // Compute live statuses and emit changed ones.
    const projectIds = new Set<string>();
    let agents: Agent[];
    try { agents = this.store.listAgents(); } catch { return; }
    const pendingApprovals = this.store.listApprovals({ status: 'pending', limit: 500 });
    const runningConvs = new Set([...this.activeBySession.values()].map((a) => a.conversationId));
    const runningAgents = new Set([...this.activeBySession.values()].map((a) => a.agentId));
    for (const ag of agents) {
      const convsOfAgent = this.store.listConversations(ag.projectId).filter((c) => c.agentIds.includes(ag.id)).map((c) => c.id);
      const needsYou = pendingApprovals.some((p) => convsOfAgent.includes(p.conversationId ?? '')) ||
        this.store.listTasks({ agentId: ag.id, statuses: ['WAITING_FOR_USER'], limit: 5 }).length > 0;
      const status: Agent['status'] =
        ag.archivedAt || this.engineStatus.authState === 'auth_required'
          ? 'unavailable'
          : needsYou
            ? 'needs_you'
            : runningAgents.has(ag.id)
              ? 'working'
              : 'idle';
      projectIds.add(ag.projectId);
      this.emitStream({ kind: 'agent_status', projectId: ag.projectId, data: { agentId: ag.id, status, workingConversations: [...runningConvs] } });
    }
  }

  async conversationCancel(input: { conversationId: string; agentId?: string }): Promise<{ cancelledTurns: number }> {
    let count = 0;
    const cancelMatches = (cId: string, aId: string) => cId === input.conversationId && (!input.agentId || aId === input.agentId);
    const openingKeys = new Set<string>();
    for (const [sessionKey, slot] of [...this.openingBySession.entries()]) {
      if (!cancelMatches(slot.job.conversationId, slot.job.agentId)) continue;
      slot.cancelRequested = true;
      slot.gatewayRevoke?.();
      openingKeys.add(sessionKey);
      if (slot.job.taskId) {
        const t = this.store.getTask(slot.job.taskId);
        if (t && ['QUEUED', 'RUNNING', 'WAITING_FOR_APPROVAL'].includes(t.status)) {
          try { this.transitionTask(t, 'CANCELLED', { error: 'Cancelled while session was starting' }); } catch { /* ignore */ }
        }
      }
      this.externalAborts.get(sessionKey)?.abort();
      await this.runtime.cancelTurn(sessionKey, { clearQueue: true });
      this.cancelPendingApprovalsForSession(sessionKey);
      count++;
    }
    for (const [sessionKey, active] of [...this.activeBySession.entries()]) {
      if (active.conversationId !== input.conversationId) continue;
      if (input.agentId && active.agentId !== input.agentId) continue;
      active.cancelRequested = true;
      if (active.taskId) {
        const t = this.store.getTask(active.taskId);
        if (t && !['COMPLETED', 'CANCELLED', 'FAILED', 'INTERRUPTED'].includes(t.status)) {
          try {
            this.transitionTask(t, 'CANCEL_REQUESTED');
          } catch {
            // ignore transition race
          }
        }
      }
      this.externalAborts.get(sessionKey)?.abort();
      await this.runtime.cancelTurn(sessionKey, { clearQueue: true });
      this.cancelPendingApprovalsForSession(sessionKey);
      count++;
    }
    this.rejectAppActionApprovalsForConversation(input.conversationId);
    // Remove queued (not yet started) jobs for this conversation
    const removed = this.jobQueue.filter((j) => j.conversationId === input.conversationId && (!input.agentId || j.agentId === input.agentId));
    this.jobQueue = this.jobQueue.filter((j) => !removed.includes(j));
    for (const j of removed) {
      this.handleTaskQueuedCancelled(j);
      count++;
    }

    // Bounded confirmation timer: never pretend cancel succeeded silently.
    setTimeout(() => {
      for (const [sessionKey, active] of [...this.activeBySession.entries()]) {
        if (active.conversationId !== input.conversationId) continue;
        if (!active.cancelRequested) continue;
        if (active.taskId) {
          const t = this.store.getTask(active.taskId);
          if (t && ['CANCEL_REQUESTED', 'RUNNING', 'WAITING_FOR_APPROVAL'].includes(t.status)) {
            try {
              this.transitionTask(t, 'INTERRUPTED', { error: 'Cancel was not confirmed by engine within 10s; outcome uncertain' });
            } catch {
              // ignore
            }
          }
        }
        this.addNoticeMessage(input.conversationId, 'Engine did not acknowledge cancel within 10s. Session remains busy; use Recover session to restart engine.', { type: 'cancel_timeout' });
        void sessionKey;
      }
    }, 10_000).unref();

    this.emitConversationAgentStatuses();
    this.emitActiveJobs();
    return { cancelledTurns: count };
  }

  private rejectAppActionApprovalsForConversation(conversationId: string): void {
    for (const a of this.store.listApprovals({ status: 'pending', limit: 200 })) {
      if (a.kind !== 'app_action' || a.conversationId !== conversationId) continue;
      const resolver = this.pendingAppActionResolvers.get(a.id);
      if (resolver) {
        this.pendingAppActionResolvers.delete(a.id);
        resolver({ approved: false, optionId: null });
      }
      const upd = this.store.expireApproval(a.id, 'cancelled');
      if (upd) this.emitStream({ kind: 'approval_upsert', conversationId: upd.conversationId, projectId: upd.projectId || null, data: upd });
    }
  }

  private cancelPendingApprovalsForSession(sessionKey: string): void {
    for (const a of this.store.listApprovals({ status: 'pending', limit: 200 })) {
      if (a.engineSessionKey !== sessionKey) continue;
      if (a.kind === 'app_action') {
        const resolver = this.pendingAppActionResolvers.get(a.id);
        if (resolver) {
          this.pendingAppActionResolvers.delete(a.id);
          resolver({ approved: false, optionId: null });
        }
      }
      const tlResolver = this.toolLoopApprovalResolvers.get(a.id);
      if (tlResolver) {
        this.toolLoopApprovalResolvers.delete(a.id);
        tlResolver({ approved: false, optionId: null });
      }
      this.appActionTurnJobIds.delete(a.id);
      this.permissionWriteHints.delete(a.id);
      const upd = this.store.expireApproval(a.id, 'cancelled');
      if (upd) this.emitStream({ kind: 'approval_upsert', conversationId: upd.conversationId, projectId: upd.projectId || null, data: upd });
    }
  }

  async cancelAllForEmergencyStop(): Promise<void> {
    const queued = this.jobQueue.splice(0, this.jobQueue.length);
    for (const j of queued) this.handleTaskQueuedCancelled(j, 'Cancelled by emergency stop');
    for (const slot of this.openingBySession.values()) {
      slot.cancelRequested = true;
      slot.gatewayRevoke?.();
    }
    const keys = new Set<string>(this.runtime.listLiveSessions().map((s) => s.sessionKey));
    for (const [key, a] of this.activeBySession.entries()) {
      keys.add(key);
      a.cancelRequested = true;
      if (a.taskId) {
        const t = this.store.getTask(a.taskId);
        if (t && !['COMPLETED', 'CANCELLED'].includes(t.status)) {
          try {
            this.transitionTask(t, 'INTERRUPTED', { error: 'Interrupted by emergency stop; external side effects already completed may not be reversible' });
          } catch {
            // ignore
          }
        }
      }
    }
    for (const k of keys) {
      await this.runtime.cancelTurn(k, { clearQueue: true }).catch(() => undefined);
      this.cancelPendingApprovalsForSession(k);
    }
    for (const p of this.store.listApprovals({ status: 'pending' })) {
      const resolver = this.pendingAppActionResolvers.get(p.id);
      if (resolver) {
        this.pendingAppActionResolvers.delete(p.id);
        resolver({ approved: false });
      }
      const upd = this.store.expireApproval(p.id, 'cancelled');
      if (upd) this.emitStream({ kind: 'approval_upsert', conversationId: upd.conversationId, projectId: upd.projectId || null, data: upd });
    }
    // Terminate live engine processes so no non-interruptible tool loop keeps executing after Emergency Stop.
    for (const s of this.runtime.listLiveSessions()) {
      await this.closeLiveSessionKey(s.sessionKey);
    }
    for (const k of keys) {
      this.activeBySession.delete(k);
      this.store.db.run("UPDATE engine_sessions SET state = 'disconnected', updated_at = ? WHERE id = ?", nowIso(), k);
    }
    this.activeJobsById.clear();
    this.emitConversationAgentStatuses();
    this.emitActiveJobs();
  }

  private handleTaskQueuedCancelled(j: QueuedTurnJob, reason?: string): void {
    if (j.taskId) {
      const t = this.store.getTask(j.taskId);
      if (t && !['COMPLETED', 'CANCELLED', 'FAILED', 'INTERRUPTED'].includes(t.status)) {
        try {
          this.transitionTask(t, 'CANCELLED', { error: reason ?? 'Cancelled from queue' });
          this.callbacks.onTaskSettled(t.id, { status: 'cancelled', stopReason: 'cancelled', resultSummary: null, error: reason ?? 'Cancelled' });
        } catch {
          // ignore transition race
        }
      }
    }
  }

  async conversationSteer(input: { conversationId: string; agentId?: string; text: string }): Promise<{ mode: 'steered' | 'queued' }> {
    for (const [sessionKey, active] of this.activeBySession.entries()) {
      if (active.conversationId === input.conversationId && (!input.agentId || active.agentId === input.agentId)) {
        const info = this.runtime.getSessionInfo(sessionKey);
        if (info?.alive) {
          const res = await this.runtime.steer(sessionKey, input.text);
          this.addNoticeMessage(input.conversationId, res.mode === 'steered' ? `Steering delivered: ${input.text}` : `Turn finished before steering; queued as next message.`);
          return res;
        }
      }
    }
    return { mode: 'queued' };
  }

  async conversationSetOption(input: { conversationId: string; agentId?: string; configId: string; value: string }): Promise<{ configOptions: SessionConfigOption[]; savedAsPreference: boolean }> {
    const conv = this.store.getConversation(input.conversationId);
    if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found');
    const agentId = input.agentId ?? conv.primaryAgentId ?? conv.agentIds[0];
    const agent = agentId ? this.store.getAgent(agentId) : null;
    if (input.configId === 'model' || input.configId === 'thinking') {
      // Persist preference immediately so model chosen before first message sticks.
      if (agent) {
        this.store.updateAgent(agent.id, input.configId === 'model' ? { modelPref: input.value } : { thinkingPref: input.value });
      }
    }
    const row = agentId ? this.store.getEngineSession(conv.id, agentId) : undefined;
    const sessionKey = row ? String(row.id) : null;
    const live = sessionKey ? this.runtime.getSessionInfo(sessionKey) : null;
    if (sessionKey && live?.alive) {
      const opts = await this.runtime.setConfigOption(sessionKey, input.configId, input.value);
      this.store.upsertEngineSession({
        id: sessionKey,
        projectId: conv.projectId,
        agentId: agentId!,
        conversationId: conv.id,
        cwd: String(row!.cwd),
        configOptions: opts,
      });
      return { configOptions: opts, savedAsPreference: true };
    }
    const fallbackOpts: SessionConfigOption[] = [];
    if (this.engineStatus.availableModels.length) {
      fallbackOpts.push({
        type: 'select',
        id: 'model',
        name: 'Model',
        currentValue: (agent?.modelPref ?? this.settings().defaultModel ?? this.engineStatus.availableModels[0].value) as string,
        options: this.engineStatus.availableModels.map((m) => ({ value: m.value, name: m.name })),
      });
    }
    if (this.engineStatus.availableThinking.length) {
      fallbackOpts.push({
        type: 'select',
        id: 'thinking',
        name: 'Thinking',
        currentValue: agent?.thinkingPref ?? this.settings().defaultThinking ?? this.engineStatus.availableThinking[0].value,
        options: this.engineStatus.availableThinking.map((t) => ({ value: t.value, name: t.name })),
      });
    }
    return { configOptions: fallbackOpts, savedAsPreference: true };
  }

  async conversationSetMode(input: { conversationId: string; agentId?: string; modeId: string }): Promise<{ modeId: string }> {
    if (!SAFE_MODES.has(input.modeId)) throw new AppError('UNSAFE_MODE_BLOCKED', 'Kimia only permits Default (Always Ask) and Plan modes');
    const conv = this.store.getConversation(input.conversationId);
    if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found');
    const agentId = input.agentId ?? conv.primaryAgentId ?? conv.agentIds[0];
    const agent = agentId ? this.store.getAgent(agentId) : null;
    if (agent) this.store.updateAgent(agent.id, { modePref: input.modeId });
    if (agentId) {
      const row = this.store.getEngineSession(conv.id, agentId);
      if (row) {
        const live = this.runtime.getSessionInfo(String(row.id));
        if (live?.alive) await this.runtime.setMode(String(row.id), input.modeId);
        this.store.db.run('UPDATE engine_sessions SET current_mode_id = ?, updated_at = ? WHERE id = ?', input.modeId, nowIso(), row.id);
      }
    }
    this.emitConversationUpsert(conv.id);
    return { modeId: input.modeId };
  }

  async conversationRecoverSession(input: { conversationId: string; agentId?: string; mode: 'resume' | 'new' }): Promise<{ ok: boolean; mode: 'resume' | 'new'; clearedExternalSession: boolean }> {
    const conv = this.store.getConversation(input.conversationId);
    if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found');
    const agentId = input.agentId ?? conv.primaryAgentId ?? conv.agentIds[0];
    if (!agentId) throw new AppError('NOT_FOUND', 'No agent in conversation');
    const row = this.store.getEngineSession(conv.id, agentId);
    if (input.mode === 'new') {
      if (row) {
        await this.runtime.closeSession(String(row.id)).catch(() => undefined);
        this.store.db.run('UPDATE engine_sessions SET external_session_id = NULL, context_initialized = 0, state = ? WHERE id = ?', 'idle', row.id);
      }
      this.recoveryRequiredSessions.delete(String(row?.id ?? ''));
      this.contextHashes.delete(String(row?.id ?? ''));
      this.addNoticeMessage(conv.id, 'A fresh engine session will start on your next message. Local chat history is preserved; previous engine context is not carried over.', { type: 'session_recovery', mode: 'new' });
      this.emitConversationAgentStatuses();
      this.pumpQueue();
      return { ok: true, mode: 'new', clearedExternalSession: true };
    }
    if (!row || !row.external_session_id) {
      if (row) {
        await this.runtime.closeSession(String(row.id)).catch(() => undefined);
        this.store.setEngineSessionState(String(row.id), 'idle');
        this.recoveryRequiredSessions.delete(String(row.id));
      }
      this.addNoticeMessage(conv.id, 'No saved engine session ID to resume; next message will create one.', { type: 'session_recovery', mode: 'resume' });
      this.emitConversationAgentStatuses();
      this.pumpQueue();
      return { ok: true, mode: 'resume', clearedExternalSession: false };
    }
    await this.runtime.closeSession(String(row.id)).catch(() => undefined);
    // Force open via prompt-time resume by leaving external_session_id set and clearing live record.
    this.store.setEngineSessionState(String(row.id), 'idle');
    this.recoveryRequiredSessions.delete(String(row.id));
    this.contextHashes.delete(String(row.id));
    this.addNoticeMessage(conv.id, 'Session marked for resume on your next message. Local chat history is preserved.', { type: 'session_recovery', mode: 'resume' });
    this.emitConversationAgentStatuses();
    this.pumpQueue();
    return { ok: true, mode: 'resume', clearedExternalSession: false };
  }

  closeSessionsForConversation(conversationId: string, opts?: { deleteProviderSession?: boolean }): Promise<void> {
    return (async () => {
      for (const slot of this.openingBySession.values()) {
        if (slot.job.conversationId === conversationId) slot.cancelRequested = true;
      }
      for (const s of this.runtime.listLiveSessions()) {
        const row = this.store.getEngineSessionById(s.sessionKey);
        if (row && String(row.conversation_id) === conversationId) {
          if (opts?.deleteProviderSession) await this.runtime.closeSession(s.sessionKey, { deleteProviderSession: true }).catch(() => undefined);
          else await this.closeLiveSessionKey(s.sessionKey);
          this.activeBySession.delete(s.sessionKey);
          for (const [jobId, a] of [...this.activeJobsById]) if (a.engineSessionKey === s.sessionKey) this.activeJobsById.delete(jobId);
        }
      }
      // Also close non-live engine_sessions mapped to this conversation for provider deletion if requested
      const rows = this.store.db.all('SELECT * FROM engine_sessions WHERE conversation_id = ?', conversationId);
      for (const r of rows) {
        this.sessionTokens.get(String(r.id))?.();
        this.sessionTokens.delete(String(r.id));
      }
      // Drop from job queue
      this.jobQueue = this.jobQueue.filter((j) => j.conversationId !== conversationId);
    })();
  }

  sessionConfigSnapshot(conversationId: string): { engineSessionId: string | null; externalSessionId: string | null; configOptions: SessionConfigOption[]; modes: LiveSessionInfo['modes']; currentModeId: string | null } {
    const conv = this.store.getConversation(conversationId);
    const agentId = conv?.primaryAgentId ?? conv?.agentIds[0];
    if (!conv || !agentId) return { engineSessionId: null, externalSessionId: null, configOptions: [], modes: null, currentModeId: null };
    const row = this.store.getEngineSession(conversationId, agentId);
    if (!row) return { engineSessionId: null, externalSessionId: null, configOptions: [], modes: null, currentModeId: null };
    const live = this.runtime.getSessionInfo(String(row.id));
    return {
      engineSessionId: String(row.id),
      externalSessionId: (row.external_session_id as string | null) ?? null,
      configOptions: live?.configOptions ?? JSON.parse(String(row.config_options_json || '[]')),
      modes: live?.modes ?? null,
      currentModeId: live?.currentModeId ?? (row.current_mode_id as string | null) ?? null,
    };
  }

  hasJobForTask(taskId: string): boolean {
    return this.jobQueue.some((j) => j.taskId === taskId) || [...this.activeBySession.values()].some((a) => a.taskId === taskId) || [...this.openingBySession.values()].some((o) => o.job.taskId === taskId);
  }

  async runOneShotPrompt(opts: { binaryPath: string; cwd: string; prompt: string; modelPref?: string | null; timeoutMs?: number }): Promise<string> {
    const runtime = new KimiRuntime({ onEvent: () => undefined, onPermissionRequest: () => undefined });
    const key = `oneshot-${Date.now()}`;
    let text = '';
    let finished = false;
    let stopReason = '';
    let lastErr: string | null = null;
    const runtime2 = new KimiRuntime({
      onEvent: (_sk, ev) => {
        if (ev.type === 'text_delta') text += ev.text;
        if (ev.type === 'turn_finished') {
          finished = true;
          stopReason = ev.stopReason;
          lastErr = ev.error?.message ?? null;
        }
      },
      onPermissionRequest: () => undefined,
    });
    void runtime;
    try {
      const info = await runtime2.openSession({
        sessionKey: key,
        binaryPath: opts.binaryPath,
        cwd: opts.cwd,
        modeId: 'plan',
        modelPref: opts.modelPref ?? undefined,
        elicitationCapable: false,
      });
      runtime2.submitPrompt(info.sessionKey, { text: opts.prompt, turnId: `turn-${Date.now()}` });
      const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
      while (!finished && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      await runtime2.close().catch(() => undefined);
      if (!finished) throw new AppError('DRAFT_TIMEOUT', 'Draft generation timed out');
      if (stopReason === 'error') throw new AppError('DRAFT_FAILED', lastErr ?? 'Draft generation failed');
      return text;
    } finally {
      await runtime2.close().catch(() => undefined);
    }
  }

  hasActiveWork(): boolean {
    return this.activeBySession.size > 0 || this.openingBySession.size > 0 || this.jobQueue.length > 0;
  }

  activeJobSummaries(): Array<{ conversationId: string; agentId: string; taskId: string | null; startedAt: string }> {
    return [
      ...[...this.activeBySession.values()].map((a) => ({ conversationId: a.conversationId, agentId: a.agentId, taskId: a.taskId, startedAt: a.startedAt })),
      ...[...this.openingBySession.values()].filter((o) => !this.activeBySession.has(o.sessionKey)).map((o) => ({ conversationId: o.job.conversationId, agentId: o.job.agentId, taskId: o.job.taskId, startedAt: new Date(o.job.enqueuedAt).toISOString() })),
    ];
  }

  async close(): Promise<void> {
    try { this.clearAllStreamBuffers(); } catch { /* best effort flush before close */ }
    this.closed = true;
    clearInterval(this.approvalSweepTimer);
    await this.cancelAllForEmergencyStop().catch(() => undefined);
    if (this.backgroundTasks.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.backgroundTasks]),
        new Promise<void>((r) => { const t = setTimeout(r, 6000); t.unref?.(); }),
      ]);
    }
    for (const slot of this.openingBySession.values()) {
      slot.cancelRequested = true;
      slot.gatewayRevoke?.();
    }
    this.openingBySession.clear();
    this.openingByJobId.clear();
    this.jobQueue = [];
    for (const resolve of this.pendingAppActionResolvers.values()) resolve({ approved: false });
    this.pendingAppActionResolvers.clear();
    for (const ac of this.externalAborts.values()) ac.abort();
    this.externalAborts.clear();
    for (const resolve of this.toolLoopApprovalResolvers.values()) resolve({ approved: false, optionId: null });
    this.toolLoopApprovalResolvers.clear();
    if (this.externalTurnExecutor?.disposeAll) await this.externalTurnExecutor.disposeAll().catch(() => undefined);
    await this.runtime.close();
    this.terminals.disposeAll();
    for (const revoke of this.sessionTokens.values()) revoke();
    this.sessionTokens.clear();
    this.thoughtBuffers.clear();
    this.replayBuffers.clear();
    this.preApprovedWrites.clear();
    this.permissionWriteHints.clear();
    this.recoveryRequiredSessions.clear();
  }
}


function discVersion(s: EngineStatus): string {
  return s.version ?? 'unknown';
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function activeSideEffectClass(c: string): boolean {
  return ['file_write', 'shell_execute', 'git_disruptive', 'destructive_shell'].includes(c);
}

function runIdOf(active: { runId: string | null }): string | null {
  return active.runId;
}
