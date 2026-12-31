import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  Orchestrator,
  UNIVERSAL_PROVIDER_CATALOG,
  executeWorkspaceTool,
  isTokenExpiredMessage,
  parseCliAuthStatus,
  runToolLoop,
  type SecretCipher,
  type ToolLoopProvider,
} from '@kimi-bot/core';
import { LEGACY_PROVIDER_ID_MAP } from '@kimi-bot/protocol';

const cipher: SecretCipher = {
  kind: 'test-envelope',
  isAvailable: () => true,
  encrypt: (s) => 'enc:' + Buffer.from(s).toString('base64'),
  decrypt: (s) => Buffer.from(s.slice(4), 'base64').toString('utf8'),
};

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }
async function waitFor(cond: () => boolean, ms = 12000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (cond()) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function sseText(res: http.ServerResponse, text: string): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  res.end(`data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
}

let tmpDir = '';
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-universal-ext-'));
});
afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeOrch(dataDir: string): Orchestrator {
  return new Orchestrator({
    appDataDir: dataDir,
    appVersion: '0.5.0',
    gatewayScriptPath: path.join(dataDir, 'gw.mjs'),
    ptyHelperPath: null,
    cuHelperPath: '/nonexistent',
    secretCipher: cipher,
  });
}

describe('Universal Providers v0.5 extended regression coverage', () => {
  it('catalog groups all required platforms under one entry per provider with unique method IDs and legacy mapping', () => {
    const ids = UNIVERSAL_PROVIDER_CATALOG.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const required of ['openai', 'anthropic', 'moonshot', 'google', 'cursor', 'opencode', 'openrouter', 'deepseek', 'groq', 'mistral', 'ollama', 'lm-studio', 'custom']) {
      expect(ids).toContain(required);
    }
    const methodIds = UNIVERSAL_PROVIDER_CATALOG.flatMap((e) => e.methods.map((m) => m.id));
    expect(new Set(methodIds).size).toBe(methodIds.length);

    const openai = UNIVERSAL_PROVIDER_CATALOG.find((e) => e.id === 'openai')!;
    expect(openai.methods.map((m) => m.label)).toEqual(expect.arrayContaining(['Continue with ChatGPT', 'Use local Codex', 'Use an API key']));
    expect(openai.methods.find((m) => m.id === 'openai-api-key')!.defaultAgentLevel).toBe('full-agent');

    for (const legacy of Object.keys(LEGACY_PROVIDER_ID_MAP)) {
      expect(ids).toContain(LEGACY_PROVIDER_ID_MAP[legacy]);
    }
    // Chat-only vs limited vs full separation is encoded in catalog, never all fake "full-agent".
    const cursor = UNIVERSAL_PROVIDER_CATALOG.find((e) => e.id === 'cursor')!;
    expect(cursor.methods.every((m) => m.defaultAgentLevel === 'limited-agent')).toBe(true);
  });

  it('tool engine blocks path traversal, symlink escapes, appDataDir workspace and races, enforces maxSteps and cancellation during approval', async () => {
    const appDataDir = path.join(tmpDir, 'appdata');
    const wsA = path.join(tmpDir, 'ws-a');
    const wsB = path.join(tmpDir, 'ws-b');
    const outside = path.join(tmpDir, 'outside-secret');
    fs.mkdirSync(appDataDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-data');
    fs.symlinkSync(outside, path.join(wsA, 'escape-link'), 'dir');
    const ac = new AbortController();

    const traverse = await executeWorkspaceTool('write_file', { path: '../outside-evil.txt', content: 'bad' }, wsA, appDataDir, ac.signal);
    expect(traverse.isError).toBe(true);
    expect(fs.existsSync(path.join(tmpDir, 'outside-evil.txt'))).toBe(false);

    const symlinkRead = await executeWorkspaceTool('read_file', { path: 'escape-link/secret.txt' }, wsA, appDataDir, ac.signal);
    expect(symlinkRead.isError).toBe(true);
    expect(symlinkRead.text).not.toContain('outside-data');

    const internalRoot = await executeWorkspaceTool('read_file', { path: 'x' }, appDataDir, appDataDir, ac.signal);
    expect(internalRoot.isError).toBe(true);

    const internalSubdir = await executeWorkspaceTool('write_file', { path: 'leak.txt', content: 'bad' }, path.join(appDataDir, 'sub'), appDataDir, ac.signal).catch((e) => ({ isError: true, text: (e as Error).message }));
    expect(internalSubdir.isError).toBe(true);

    // Cancel arrives while approval promise is still pending and resolves approved=true: tool MUST NOT run.
    const cancelController = new AbortController();
    let executedSteps = 0;
    const sideEffectProvider: ToolLoopProvider = {
      async step() {
        executedSteps++;
        return {
          text: '',
          toolCalls: [{ id: `w${executedSteps}`, name: 'write_file', argumentsJson: JSON.stringify({ path: 'should-not-exist.txt', content: 'leak' }) }],
        };
      },
      appendToolResult() { /* noop */ },
    };
    const cancelRes = await runToolLoop({
      provider: sideEffectProvider,
      systemPreamble: '',
      workspaceRoot: wsA,
      appDataDir,
      readOnlyPolicy: false,
      maxSteps: 5,
      turnId: 'turn-cancel-race',
      signal: cancelController.signal,
      onEvent: () => undefined,
      requestApproval: async () => {
        cancelController.abort();
        return { approved: true };
      },
    });
    expect(cancelRes.stopReason).toBe('cancelled');
    expect(cancelRes.sideEffectsCount).toBe(0);
    expect(fs.existsSync(path.join(wsA, 'should-not-exist.txt'))).toBe(false);

    // Max steps cap stops an endless tool-calling model.
    let rounds = 0;
    const endlessProvider: ToolLoopProvider = {
      async step() {
        rounds++;
        return { text: '', toolCalls: [{ id: `r${rounds}`, name: 'list_directory', argumentsJson: '{"path":"."}' }] };
      },
      appendToolResult() { /* noop */ },
    };
    const capped = await runToolLoop({
      provider: endlessProvider,
      systemPreamble: '',
      workspaceRoot: wsA,
      appDataDir,
      readOnlyPolicy: false,
      maxSteps: 3,
      turnId: 'turn-cap',
      signal: ac.signal,
      onEvent: () => undefined,
      requestApproval: async () => ({ approved: true }),
    });
    expect(capped.stepsUsed).toBe(3);
    expect(rounds).toBe(3);

    // Concurrent tool loops in separate workspaces never cross-write.
    await Promise.all([
      executeWorkspaceTool('write_file', { path: 'own.txt', content: 'workspace-A' }, wsA, appDataDir, ac.signal).then((r) => {
        // Direct call does not need approval (runToolLoop owns approval); write inside wsA.
        expect(r.isError).toBe(false);
      }),
      executeWorkspaceTool('write_file', { path: 'own.txt', content: 'workspace-B' }, wsB, appDataDir, ac.signal).then((r) => expect(r.isError).toBe(false)),
    ]);
    expect(fs.readFileSync(path.join(wsA, 'own.txt'), 'utf8')).toBe('workspace-A');
    expect(fs.readFileSync(path.join(wsB, 'own.txt'), 'utf8')).toBe('workspace-B');
  });

  it('supports multiple accounts per provider with isolated models, secret rotation/clearing, and zero plaintext keys in SQLite files', async () => {
    const KEY_A = 'KEY_ALPHA_ACCOUNT_9001';
    const KEY_B = 'KEY_BETA_ACCOUNT_9002';
    const KEY_B_ROTATED = 'KEY_BETA_ROTATED_9003';
    let rejectB = false;
    const server = http.createServer((req, res) => {
      const auth = req.headers.authorization || '';
      if (auth === `Bearer ${KEY_A}`) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'model-only-a' }] }));
        return;
      }
      if ((auth === `Bearer ${KEY_B}` || auth === `Bearer ${KEY_B_ROTATED}`) && !(rejectB && auth === `Bearer ${KEY_B}`)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'model-only-b' }] }));
        return;
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const dataDir = path.join(tmpDir, 'multi-acct-data');
    const wsDir = path.join(tmpDir, 'multi-acct-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const orch = makeOrch(dataDir);
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const a = await orch.providers.createConnection({ providerId: 'openai', methodOptionId: 'openai-api-key', apiKey: KEY_A, baseUrl, accountLabel: 'Work account', defaultModel: 'model-only-a' });
      const b = await orch.providers.createConnection({ providerId: 'openai', methodOptionId: 'openai-api-key', apiKey: KEY_B, baseUrl, accountLabel: 'Personal account', defaultModel: 'model-only-b' });
      expect(a.status).toBe('ready');
      expect(b.status).toBe('ready');
      expect(a.models.map((m) => m.id)).toContain('model-only-a');
      expect(b.models.map((m) => m.id)).toContain('model-only-b');

      rejectB = true;
      const badB = await orch.providers.testConnection(b.id);
      expect(badB.status).toBe('auth_required');
      rejectB = false;

      const oldRefB = orch.providers.getStoredInternal(b.id)!.secretRef!;
      const rotated = await orch.providers.updateConnection(b.id, { apiKey: KEY_B_ROTATED });
      expect(rotated.status).toBe('ready');
      const newRefB = orch.providers.getStoredInternal(b.id)!.secretRef!;
      expect(newRefB).not.toBe(oldRefB);
      expect(orch.store.getSecretBlob(oldRefB)).toBeNull();

      const cleared = await orch.providers.updateConnection(b.id, { apiKey: '' });
      expect(cleared.hasSecret).toBe(false);
      expect(orch.store.getSecretBlob(newRefB)).toBeNull();

      // Re-save KEY_B for disconnect/usage remap check
      await orch.providers.updateConnection(b.id, { apiKey: KEY_B });

      // Check on-disk SQLite + WAL never contain plaintext keys.
      const files = fs.readdirSync(dataDir).filter((f) => f.includes('.sqlite') || f.includes('.db'));
      for (const f of files) {
        const buf = fs.readFileSync(path.join(dataDir, f));
        expect(buf.includes(Buffer.from(KEY_A))).toBe(false);
        expect(buf.includes(Buffer.from(KEY_B))).toBe(false);
      }

      const wsProj = await orch.projectCreate({ name: 'MultiAcct', path: wsDir });
      const ag = await orch.agentCreate({ projectId: wsProj.id, name: 'AcctSwitcher', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(ag.id, a.id, 'model-only-a', { contextConfirmed: true, contextMode: 'fresh' });
      const usage = orch.providers.getConnectionUsage(a.id);
      expect(usage.agents.some((x) => x.id === ag.id)).toBe(true);

      await orch.providers.deleteConnection(a.id, true, b.id);
      const afterAssign = orch.providers.getAgentAssignment(ag.id);
      expect(afterAssign.connectionId).toBe(b.id);
      expect(afterAssign.contextMode).toBe('fresh');
      expect(orch.providers.getConnectionUsage(a.id).agents).toHaveLength(0);
    } finally {
      await orch.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('enforces context-transfer confirmation, prevents memory leakage on fresh switch, keeps post-switch multi-turn history, and isolates external sessions', async () => {
    const requests: Array<{ tag: string; body: Record<string, unknown> }> = [];
    let server1TokenExpired = false;
    const server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        const tag = u.pathname.includes('/p1/') ? 'P1' : 'P2';
        if (u.pathname.endsWith('/models')) {
          if (server1TokenExpired && tag === 'P1') {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'OAuth token expired; session has expired' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: tag === 'P1' ? 'p1-model' : 'p2-model' }] }));
          return;
        }
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        requests.push({ tag, body: parsed });
        sseText(res, `${tag}_REPLY_${requests.length}`);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const orch = makeOrch(path.join(tmpDir, 'ctx-data'));
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const p1 = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', baseUrl: `${origin}/p1/v1`, defaultModel: 'p1-model' });
      const p2 = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', baseUrl: `${origin}/p2/v1`, defaultModel: 'p2-model' });
      const ctxWs = path.join(tmpDir, 'ctx-ws');
      fs.mkdirSync(ctxWs, { recursive: true });
      const proj = await orch.projectCreate({ name: 'CtxProj', path: ctxWs });
      const a = await orch.agentCreate({ projectId: proj.id, name: 'CtxBot', role: 'general', instructions: 'Be brief.' });
      await orch.memoryCreate({ projectId: proj.id, ownerType: 'project', ownerId: proj.id, visibility: 'project', title: 'Private fact', body: 'Private fact SharedKeywordAlpha: MEMORY_SECRET_TOKEN_9911', state: 'confirmed' });
      await orch.setAgentEngineAssignment(a.id, p1.id, 'p1-model', { contextConfirmed: true, contextMode: 'with-history' });

      const conv = await orch.conversationCreate({ projectId: proj.id, kind: 'direct', agentIds: [a.id], title: 'Ctx chat' });
      await orch.conversationSend({ conversationId: conv.id, text: 'PRE_SWITCH_SECRET_12345 hello', mentions: [], clientRequestId: 'm1', attachmentIds: [], asTask: false });
      await waitFor(() => requests.filter((r) => r.tag === 'P1').length >= 1, 10000, 'P1 first turn request');
      await sleep(500);

      // Unconfirmed switch rejected by orchestrator and assignment unchanged
      await expect(orch.setAgentEngineAssignment(a.id, p2.id, 'p2-model', { contextConfirmed: false })).rejects.toThrow();
      expect(orch.providers.getAgentAssignment(a.id).connectionId).toBe(p1.id);

      // Confirmed fresh switch
      await orch.setAgentEngineAssignment(a.id, p2.id, 'p2-model', { contextConfirmed: true, contextMode: 'fresh' });
      const p2Before = requests.filter((r) => r.tag === 'P2').length;
      await orch.conversationSend({ conversationId: conv.id, text: 'FRESH_TURN_TWO_QUESTION SharedKeywordAlpha', mentions: [], clientRequestId: 'm2', attachmentIds: [], asTask: false });
      await waitFor(() => requests.filter((r) => r.tag === 'P2').length > p2Before, 10000, 'P2 turn 1 request');
      await sleep(400);
      const p2FirstBody = JSON.stringify(requests.filter((r) => r.tag === 'P2')[p2Before].body);
      expect(p2FirstBody).not.toContain('PRE_SWITCH_SECRET_12345');
      expect(p2FirstBody).not.toContain('MEMORY_SECRET_TOKEN_9911');
      expect(p2FirstBody).toContain('FRESH_TURN_TWO_QUESTION');

      // Second turn on same P2 must include post-switch turn 1 for stateless HTTP multi-turn continuity.
      const p2BeforeSecond = requests.filter((r) => r.tag === 'P2').length;
      await orch.conversationSend({ conversationId: conv.id, text: 'FRESH_TURN_THREE_FOLLOWUP SharedKeywordAlpha', mentions: [], clientRequestId: 'm3', attachmentIds: [], asTask: false });
      await waitFor(() => requests.filter((r) => r.tag === 'P2').length > p2BeforeSecond, 10000, 'P2 turn 2 request');
      await sleep(400);
      const p2SecondBody = JSON.stringify(requests.filter((r) => r.tag === 'P2')[p2BeforeSecond].body);
      expect(p2SecondBody).toContain('FRESH_TURN_TWO_QUESTION');
      expect(p2SecondBody).not.toContain('PRE_SWITCH_SECRET_12345');
      expect(p2SecondBody).not.toContain('MEMORY_SECRET_TOKEN_9911');

      // Switch back to P1 with explicit with-history consent -> prior history and memory approved for P1 only.
      await orch.setAgentEngineAssignment(a.id, p1.id, 'p1-model', { contextConfirmed: true, contextMode: 'with-history' });
      const p1Before = requests.filter((r) => r.tag === 'P1').length;
      await orch.conversationSend({ conversationId: conv.id, text: 'APPROVED_HISTORY_TURN SharedKeywordAlpha', mentions: [], clientRequestId: 'm4', attachmentIds: [], asTask: false });
      await waitFor(() => requests.filter((r) => r.tag === 'P1').length > p1Before, 10000, 'P1 history-approved request');
      await sleep(400);
      const p1ApprovedBody = JSON.stringify(requests.filter((r) => r.tag === 'P1')[p1Before].body);
      expect(p1ApprovedBody).toContain('PRE_SWITCH_SECRET_12345');
      expect(p1ApprovedBody).toContain('MEMORY_SECRET_TOKEN_9911');

      // Token expiration on a previously verified connection yields connection_expired.
      server1TokenExpired = true;
      const expiredConn = await orch.providers.testConnection(p1.id);
      expect(expiredConn.status).toBe('connection_expired');
    } finally {
      await orch.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 45000);

  it('migrates legacy provider KV safely, keeps secrets and all 0.4 user data across restart, and is idempotent', async () => {
    const dataDir = path.join(tmpDir, 'migration-data');
    const wsDir = path.join(tmpDir, 'migration-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const orch1 = makeOrch(dataDir);
    await orch1.init({ autoProbeEngine: false, startRoutines: false });
    const schemaBefore = orch1.store.db.schemaVersion;

    const proj = await orch1.projectCreate({ name: 'Stable Project', path: wsDir, description: 'Keep me' });
    const ag1 = await orch1.agentCreate({ projectId: proj.id, name: 'Atlas', role: 'tech-lead', instructions: 'Stay reliable' });
    await orch1.agentCreate({ projectId: proj.id, name: 'Nova', role: 'qa', instructions: 'Test things' });
    const conv = await orch1.conversationCreate({ projectId: proj.id, kind: 'direct', agentIds: [ag1.id], title: 'Important chat' });
    await orch1.memoryCreate({ projectId: proj.id, ownerType: 'agent', ownerId: ag1.id, visibility: 'private', title: 'Note', body: 'Keep memory across upgrade', state: 'confirmed' });
    const mcp = await orch1.mcpUpsert({ name: 'Keep MCP', scope: 'project', projectId: proj.id, transport: { type: 'stdio', command: 'node', args: ['server.mjs'], env: {} } });
    await orch1.settingsUpdate({ theme: 'light' });

    const conn = await orch1.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', baseUrl: 'http://127.0.0.1:59999/v1', apiKey: 'LEGACY_KEY_2025_PRESERVE', defaultModel: 'legacy-model' });
    const secretRef = orch1.providers.getStoredInternal(conn.id)!.secretRef!;

    // Simulate exact 0.4.0 KV layout with legacy providerId/method (no methodOptionId) and a custom unknown legacy provider with baseUrl.
    orch1.store.setKv('universalProviders.connections.v1', [
      {
        id: conn.id, providerId: 'openai-codex', method: 'api-key', label: 'Legacy Codex API', transportKind: 'api', apiStyle: 'openai',
        baseUrl: 'https://api.openai.com/v1', secretRef, defaultModel: 'gpt-legacy', hasSecret: true, models: [],
        status: 'available', createdAt: conn.createdAt, updatedAt: conn.updatedAt,
      },
      {
        id: 'legacy-custom-conn-2', providerId: 'legacy-custom-host', method: 'custom-openai', label: 'Old Selfhosted', transportKind: 'api',
        baseUrl: 'http://127.0.0.1:59998/v1', secretRef: null, defaultModel: 'self-model', models: [],
        status: 'available', createdAt: conn.createdAt, updatedAt: conn.updatedAt,
      },
    ]);
    orch1.store.setKv('universalProviders.assignments.v1', { [ag1.id]: { agentId: ag1.id, connectionId: conn.id, model: 'gpt-legacy' } });
    await orch1.close();

    for (const pass of [1, 2]) {
      const orchN = makeOrch(dataDir);
      await orchN.init({ autoProbeEngine: false, startRoutines: false });
      try {
        expect(orchN.store.db.schemaVersion).toBe(schemaBefore);
        expect(orchN.settingsGet().theme).toBe('light');
        expect(orchN.store.getProject(proj.id)?.name).toBe('Stable Project');
        expect(orchN.store.listAgents(proj.id).map((a) => a.name)).toEqual(expect.arrayContaining(['Atlas', 'Nova']));
        expect(orchN.store.getConversation(conv.id)?.title).toBe('Important chat');
        expect(orchN.store.listMemories({ projectId: proj.id }).some((m) => m.body === 'Keep memory across upgrade')).toBe(true);
        expect(orchN.mcpList({ projectId: proj.id }).some((m) => m.id === mcp.id)).toBe(true);

        const conns = orchN.providers.listConnections().filter((c) => !c.isBuiltin);
        expect(conns).toHaveLength(2);
        const migratedOpenAi = conns.find((c) => c.id === conn.id)!;
        expect(migratedOpenAi.providerId).toBe('openai');
        expect(migratedOpenAi.methodOptionId).toBe('openai-api-key');
        expect(migratedOpenAi.status).toBe('connected'); // legacy 'available' normalized to valid 9-state value
        expect(orchN.providers.getStoredInternal(conn.id)!.secretRef).toBe(secretRef);
        expect(orchN.providers.getDecryptedKeyForExecution(secretRef)).toBe('LEGACY_KEY_2025_PRESERVE');

        const customLegacy = conns.find((c) => c.id === 'legacy-custom-conn-2')!;
        expect(customLegacy.providerId).toBe('custom');
        expect(customLegacy.baseUrl).toBe('http://127.0.0.1:59998/v1');
      } finally {
        await orchN.close();
      }
      expect(pass).toBeGreaterThan(0);
    }
  });

  it('parses CLI authentication strictly (Cursor JSON vs text vs exit code, Claude JSON, expiry helper)', () => {
    expect(parseCliAuthStatus('cursor', 0, '{"isAuthenticated":true,"email":"secret@user.test"}', '').status).toBe('connected');
    expect(JSON.stringify(parseCliAuthStatus('cursor', 0, '{"isAuthenticated":true,"email":"secret@user.test"}', ''))).not.toContain('secret@user.test');
    const textCursor = parseCliAuthStatus('cursor', 0, 'Logged in as someone@example.com', '');
    expect(textCursor.authenticated).toBe(false);
    expect(textCursor.status).not.toBe('connected');
    expect(textCursor.status).not.toBe('ready');
    expect(parseCliAuthStatus('cursor', 1, '', 'network error').status).toBe('unavailable');
    expect(parseCliAuthStatus('claude', 0, 'not json at all', '').authenticated).toBe(false);
    expect(parseCliAuthStatus('claude', 0, '{"loggedIn":true,"authMethod":"claude.ai","email":"p@q.test"}', '').status).toBe('connected');
    expect(isTokenExpiredMessage('Your OAuth token has expired')).toBe(true);
    expect(isTokenExpiredMessage('invalid_grant: session expired')).toBe(true);
    expect(isTokenExpiredMessage('ECONNREFUSED')).toBe(false);
  });

  it('enforces Codex sandbox and approval flags on BOTH initial session and session resume (no yolo bypass)', async () => {
    const wsDir = path.join(tmpDir, 'codex-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const argvLog = path.join(tmpDir, 'codex-argv.log');
    const fixture = path.join(tmpDir, 'codex-fixture');
    const script = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      `if (args.includes('--version')) { console.log('codex-cli 0.77.0-fixture'); process.exit(0); }`,
      "if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }",
      `fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args) + '\\n');`,
      "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'codex-session-abc-123' }));",
      "console.log(JSON.stringify({ type: 'item.completed', item: { id: 'msg-1', type: 'agent_message', text: 'Codex fixture answer' } }));",
    ].join('\n') + '\n';
    fs.writeFileSync(fixture, script, { mode: 0o755 });
    fs.chmodSync(fixture, 0o755);

    const orch = makeOrch(path.join(tmpDir, 'codex-data'));
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const conn = await orch.providers.createConnection({ providerId: 'openai', methodOptionId: 'openai-codex-session', binaryPath: fixture });
      expect(conn.status).toBe('connected');
      const p = await orch.projectCreate({ name: 'CodexProj', path: wsDir });
      const a = await orch.agentCreate({ projectId: p.id, name: 'CodexBot', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(a.id, conn.id, null, { contextConfirmed: true, contextMode: 'fresh' });
      const c = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id], title: 'Codex chat' });

      await orch.conversationSend({ conversationId: c.id, text: 'turn one', mentions: [], clientRequestId: 'cx-1', attachmentIds: [], asTask: false });
      await waitFor(() => fs.existsSync(argvLog) && fs.readFileSync(argvLog, 'utf8').trim().split('\n').length >= 1, 10000, 'codex argv 1');
      await waitFor(() => orch.store.listMessages(c.id, { limit: 20 }).some((m) => m.senderType === 'agent' && m.content.includes('Codex fixture answer')), 10000, 'codex turn 1 persisted');

      await orch.conversationSend({ conversationId: c.id, text: 'turn two resume', mentions: [], clientRequestId: 'cx-2', attachmentIds: [], asTask: false });
      await waitFor(() => fs.existsSync(argvLog) && fs.readFileSync(argvLog, 'utf8').trim().split('\n').length >= 2, 10000, 'codex argv 2');
      await sleep(500);

      const invocations = fs.readFileSync(argvLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
      expect(invocations.length).toBe(2);
      expect(invocations[0]).toContain('sandbox_mode="read-only"');
      expect(invocations[0]).toContain('approval_policy="never"');
      expect(invocations[1]).toContain('resume');
      expect(invocations[1]).toContain('codex-session-abc-123');
      expect(invocations[1]).toContain('sandbox_mode="read-only"');
      expect(invocations[1]).toContain('approval_policy="never"');
      for (const argv of invocations) {
        expect(argv.join(' ')).not.toMatch(/dangerously-bypass|--yolo/);
      }
    } finally {
      await orch.close();
    }
  }, 30000);
});
