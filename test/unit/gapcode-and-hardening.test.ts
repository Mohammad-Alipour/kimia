import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyRunError, buildRunErrorNotice } from '../../packages/core/src/run-errors.js';
import { parseCliAuthStatus } from '../../packages/core/src/providers/auth-status.js';
import { describeRunCommandSandboxPolicy, executeWorkspaceTool } from '../../packages/core/src/providers/tool-loop.js';
import { DEFAULT_KIMI_CONNECTION_ID } from '../../packages/protocol/src/providers.js';
import { AppDatabase, RepositoryStore } from '../../packages/storage/src/index.js';
import { CONNECTIONS_KV_KEY, readGapCodeModelsCache, UniversalProviderManager } from '../../packages/core/src/providers/manager.js';
import type { SecretCipher } from '../../packages/core/src/secrets.js';
import type { EngineStatus } from '@kimi-bot/protocol';
import type { TerminalManager } from '@kimi-bot/tools';

const temps: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()!;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('GapCode auth status parsing (secret-free)', () => {
  it('never leaks masked key fragments in detail for API key status', () => {
    const res = parseCliAuthStatus('gapcode', 0, 'API key configured - sk-secret***9999\n', '');
    expect(res.status).toBe('connected');
    expect(res.authenticated).toBe(true);
    expect(res.detail).not.toContain('sk-secret');
    expect(res.detail).not.toContain('9999');
  });

  it('distinguishes subscription sign-in, not logged in, and timeout', () => {
    const sub = parseCliAuthStatus('gapcode', 0, 'Logged in via GapGPT subscription', '');
    expect(sub.status).toBe('connected');
    expect(sub.authenticated).toBe(true);

    const out = parseCliAuthStatus('gapcode', 1, 'Not logged in', '');
    expect(out.status).toBe('auth_required');
    expect(out.authenticated).toBe(false);

    const to = parseCliAuthStatus('gapcode', null, '', '');
    expect(to.status).toBe('unavailable');
    expect(to.authenticated).toBe(false);
  });

  it('parses per-connection models_cache.json safely (dedupes, hides hidden/unsupported, flags stale & corrupt)', () => {
    const missingDir = makeTmp('kb-gap-cache-miss-');
    expect(readGapCodeModelsCache(missingDir)).toEqual({ models: [], fetchedAt: null, stale: false, corrupted: false });

    const corruptDir = makeTmp('kb-gap-cache-bad-');
    fs.writeFileSync(path.join(corruptDir, 'models_cache.json'), '{not-json', 'utf8');
    const badRes = readGapCodeModelsCache(corruptDir);
    expect(badRes.corrupted).toBe(true);
    expect(badRes.models).toEqual([]);

    const validDir = makeTmp('kb-gap-cache-ok-');
    const oldIso = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    fs.writeFileSync(path.join(validDir, 'models_cache.json'), JSON.stringify({
      fetched_at: oldIso,
      models: [
        { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol', visibility: 'list', context_window: 272000, supported_in_api: true },
        { slug: 'gpt-6.2-sol', display_name: 'Duplicate', visibility: 'list', supported_in_api: true },
        { slug: 'internal-hidden', display_name: 'Hidden', visibility: 'hide', supported_in_api: true },
        { slug: 'disabled-api', display_name: 'No API', visibility: 'list', supported_in_api: false },
        { slug: 'kimi-3', display_name: 'Kimi-3', visibility: 'list', context_window: 1048576 },
      ],
    }), 'utf8');
    const okRes = readGapCodeModelsCache(validDir);
    expect(okRes.corrupted).toBe(false);
    expect(okRes.stale).toBe(true);
    expect(okRes.models.map((m) => m.id)).toEqual(['gpt-6.2-sol', 'kimi-3']);
    expect(okRes.models[0].label).toBe('GPT-6.2 Sol');
    expect(okRes.models[0].contextLength).toBe(272000);
  });
});

describe('Run error classification (provider-aware)', () => {
  it('uses external provider label instead of claiming Kimi sign-in', () => {
    const c = classifyRunError('401 Unauthorized', 'AUTH_REQUIRED', 'GapCode');
    expect(c.category).toBe('auth');
    expect(c.friendlySummary).toContain('GapCode');
    expect(c.friendlySummary).not.toContain('Kimi');

    const notice = buildRunErrorNotice('Invalid API key', 'AUTH_REQUIRED', 'turn', 'GapCode');
    expect(notice.content).toContain('GapCode');
    expect(notice.content).not.toContain('Kimi');
    expect(notice.metadata.providerLabel).toBe('GapCode');
  });

  it('preserves Kimi sign-in message for built-in Kimi', () => {
    const c = classifyRunError('Not logged in', 'AUTH_REQUIRED');
    expect(c.category).toBe('auth');
    expect(c.friendlySummary).toContain('The Kimi engine');
  });
});

describe('run_command isolation and SIGTERM->SIGKILL cancellation', () => {
  it('blocks reading appDataDir files on macOS via sandbox-exec', async () => {
    const ws = makeTmp('kb-ws-iso-');
    const appData = makeTmp('kb-appdata-iso-');
    fs.writeFileSync(path.join(ws, 'ok.txt'), 'workspace-ok', 'utf8');
    fs.writeFileSync(path.join(appData, 'secret.txt'), 'TOP-SECRET-VALUE', 'utf8');

    const ac = new AbortController();
    const okRes = await executeWorkspaceTool('run_command', { command: 'cat ok.txt' }, ws, appData, ac.signal);
    expect(okRes.isError).toBe(false);
    expect(okRes.text).toContain('workspace-ok');

    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
      const denyRes = await executeWorkspaceTool(
        'run_command',
        { command: `cat "${path.join(appData, 'secret.txt')}"` },
        ws,
        appData,
        ac.signal,
      );
      expect(denyRes.isError).toBe(true);
      expect(denyRes.text).not.toContain('TOP-SECRET-VALUE');
    }
  });

  it('escalates SIGTERM to SIGKILL when a command traps SIGTERM and is aborted', async () => {
    const ws = makeTmp('kb-ws-kill-');
    const appData = makeTmp('kb-appdata-kill-');
    const ac = new AbortController();
    const start = Date.now();
    const timer = setTimeout(() => ac.abort(), 300);
    const res = await executeWorkspaceTool(
      'run_command',
      { command: 'trap "" TERM; sleep 30', timeoutSeconds: 20 },
      ws,
      appData,
      ac.signal,
    );
    clearTimeout(timer);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(6000);
    expect(res.isError).toBe(true);
  }, 10_000);

  it('fails closed when sandbox-exec is unavailable and truthfully reports deny-list policy', async () => {
    const ws = makeTmp('kb-ws-nosb-');
    const appData = makeTmp('kb-appdata-nosb-');
    const ac = new AbortController();
    const res = await executeWorkspaceTool(
      'run_command',
      { command: 'echo should-not-run' },
      ws,
      appData,
      ac.signal,
      { sandboxExecPath: '/nonexistent/sandbox-exec' },
    );
    expect(res.isError).toBe(true);
    expect(res.text).toContain('sandbox-exec is unavailable');
    expect(res.text).not.toContain('should-not-run');

    const unavailablePolicy = describeRunCommandSandboxPolicy('/nonexistent/sandbox-exec');
    expect(unavailablePolicy.mode).toBe('unavailable');

    if (process.platform === 'darwin') {
      const livePolicy = describeRunCommandSandboxPolicy();
      expect(livePolicy.mode).toBe('seatbelt-deny-list');
      expect(livePolicy.detail).toContain('NOT a full VM/container sandbox');
    }
  });
});

describe('Built-in Kimi context-transfer boundary', () => {
  it('preserves contextSinceIso when switching an agent back to built-in Kimi (fresh)', () => {
    const dataDir = makeTmp('kb-ctx-boundary-');
    const db = new AppDatabase(path.join(dataDir, 'kimi-bot.sqlite'));
    const store = new RepositoryStore(db);
    const proj = store.createProject({
      name: 'Test Project',
      description: '',
      policy: {
        permissionMode: 'default',
        policy: 'always-ask',
        defaultModel: null,
        defaultThinking: null,
        concurrencyLimit: 1,
        allowBackgroundWork: false,
      },
    });
    const agent = store.createAgent({
      projectId: proj.id,
      name: 'Atlas',
      role: 'tech-lead',
      avatarSeed: 'atlas-seed',
      instructions: 'You are Atlas.',
      modelPref: null,
      thinkingPref: null,
      modePref: 'default',
      scope: {
        repoIds: [],
        allowDelegation: false,
        allowBrowser: false,
        allowTerminal: false,
        allowComputerUse: false,
        allowMemoryWrite: false,
        maxDelegationDepth: 2,
        maxFanOut: 3,
      },
      toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
    });
    const cipher: SecretCipher = {
      kind: 'test-aes-envelope',
      isAvailable: () => true,
      encrypt: (p) => `enc:${Buffer.from(p).toString('base64')}`,
      decrypt: (c) => Buffer.from(c.replace(/^enc:/, ''), 'base64').toString('utf8'),
    };
    const mgr = new UniversalProviderManager(store, dataDir, cipher, {} as TerminalManager, {
      getBuiltinKimiStatus: () => ({
        detected: true,
        path: '/usr/local/bin/kimi',
        version: '2.11.0',
        arch: 'arm64',
        source: 'auto',
        healthy: true,
        authState: 'authenticated',
        protocolVersion: 1,
        agentName: 'Kimi Code CLI',
        agentVersion: '2.11.0',
        capabilities: null,
        models: [],
        currentModelId: null,
        modes: [],
        currentModeId: null,
        error: null,
        warning: null,
        checkedAt: null,
      }) as unknown as EngineStatus,
    });

    const conv = store.createConversation({ projectId: proj.id, kind: 'direct', title: 'Chat', agentIds: [agent.id] });
    // Record a synthetic external connection in KV so we can switch away and back.
    store.setKv(CONNECTIONS_KV_KEY, [{
      id: 'conn-ext-1',
      providerId: 'openai',
      methodOptionId: 'openai-api-key',
      adapterKey: 'openai-api',
      transportKind: 'api',
      apiStyle: 'openai',
      label: 'OpenAI Test',
      status: 'connected',
      baseUrl: 'https://api.openai.com/v1',
      capabilities: {
        engineType: 'api',
        agentLevel: 'full-agent',
        modelSelection: 'dynamic',
        supportsStreaming: true,
        supportsTools: true,
        supportsSessionResume: false,
      },
      models: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);

    mgr.setAgentAssignment(agent.id, 'conn-ext-1', 'gpt-4o', { contextConfirmed: true, contextMode: 'fresh' });
    // Simulate a pre-switch built-in Kimi session whose updated_at gets bumped repeatedly by state updates.
    mgr.recordBuiltinSessionGeneration(conv.id, agent.id, 'old-kimi-sess-1', 0);
    const switchedBack = mgr.setAgentAssignment(agent.id, DEFAULT_KIMI_CONNECTION_ID, null, { contextConfirmed: true, contextMode: 'fresh' });
    expect(switchedBack.connectionId).toBe(DEFAULT_KIMI_CONNECTION_ID);
    expect(switchedBack.contextMode).toBe('fresh');
    expect(switchedBack.contextSinceIso).toBeTruthy();
    expect(switchedBack.contextGeneration).toBe(2);

    // Switching cleared the old built-in session generation record, even if SQLite updated_at is newer.
    expect(mgr.getBuiltinSessionGeneration(conv.id, agent.id)).toBeNull();
    const policy = mgr.getContextPolicyForAgent(conv.id, agent.id, DEFAULT_KIMI_CONNECTION_ID);
    expect(policy.includeHistory).toBe(false);
    expect(policy.contextSinceIso).toBe(switchedBack.contextSinceIso);
    expect(policy.contextGeneration).toBe(2);

    // A stale generation stamp (e.g. gen 1) must NOT match current generation (2).
    mgr.recordBuiltinSessionGeneration(conv.id, agent.id, 'old-kimi-sess-1', 1);
    const staleMeta = mgr.getBuiltinSessionGeneration(conv.id, agent.id);
    expect(staleMeta?.generation).not.toBe(policy.contextGeneration);

    // Recording a fresh session under generation 2 allows resume on subsequent turns.
    mgr.recordBuiltinSessionGeneration(conv.id, agent.id, 'new-kimi-sess-2', policy.contextGeneration);
    const freshMeta = mgr.getBuiltinSessionGeneration(conv.id, agent.id);
    expect(freshMeta?.generation).toBe(2);
    expect(freshMeta?.externalSessionId).toBe('new-kimi-sess-2');
    expect(freshMeta?.connectionId).toBe(DEFAULT_KIMI_CONNECTION_ID);

    // Switching away again invalidates generation 2 (and does not reuse on failed/cancelled pre-open).
    const switchedAgain = mgr.setAgentAssignment(agent.id, 'conn-ext-1', 'gpt-4o', { contextConfirmed: true, contextMode: 'fresh' });
    expect(switchedAgain.contextGeneration).toBe(3);
    expect(mgr.getBuiltinSessionGeneration(conv.id, agent.id)).toBeNull();
    db.close();
  });
});

describe('kb-pty orphan prevention', () => {
  const ptyBin = path.resolve(process.cwd(), 'resources/native/kb-pty');

  it('exits cleanly on SIGTERM without remaining orphaned', async () => {
    if (process.platform !== 'darwin' || !fs.existsSync(ptyBin)) return;
    const cwd = makeTmp('kb-pty-term-');
    const proc = spawn(ptyBin, ['--cwd', cwd, '--', '/bin/zsh', '-f'], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
    await new Promise((r) => setTimeout(r, 150));
    proc.kill('SIGTERM');
    const code = await Promise.race([
      exited,
      new Promise<'TIMEOUT'>((r) => setTimeout(() => r('TIMEOUT'), 3500)),
    ]);
    if (code === 'TIMEOUT') {
      proc.kill('SIGKILL');
      throw new Error('kb-pty ignored SIGTERM and did not exit');
    }
    expect(code).not.toBe('TIMEOUT');
  }, 6000);

  it('exits cleanly when parent closes stdin (EOF)', async () => {
    if (process.platform !== 'darwin' || !fs.existsSync(ptyBin)) return;
    const cwd = makeTmp('kb-pty-eof-');
    const proc = spawn(ptyBin, ['--cwd', cwd, '--', '/bin/zsh', '-f'], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    const exited = new Promise<number | null>((resolve) => proc.on('exit', (code) => resolve(code)));
    await new Promise((r) => setTimeout(r, 150));
    proc.stdin.end();
    const code = await Promise.race([
      exited,
      new Promise<'TIMEOUT'>((r) => setTimeout(() => r('TIMEOUT'), 3500)),
    ]);
    if (code === 'TIMEOUT') {
      proc.kill('SIGKILL');
      throw new Error('kb-pty stayed alive after stdin EOF');
    }
    expect(code).not.toBe('TIMEOUT');
  }, 6000);
});
