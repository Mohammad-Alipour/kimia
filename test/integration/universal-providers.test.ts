import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { MCP_SECRET_MASK, DEFAULT_KIMI_CONNECTION_ID } from '@kimi-bot/protocol';
import { Orchestrator, type SecretCipher } from '@kimi-bot/core';

const TEST_KEY = 'testkey-FAKE-OR-FOR-TESTS-112233';
const KEY_B = 'ollama-local-key-ALSO-SECRET-445566';

const cipher: SecretCipher = {
  kind: 'test-aes-envelope',
  isAvailable: () => true,
  encrypt(plain: string): string {
    return 'test-enc:v1:' + Buffer.from(`sealed(${plain})`, 'utf8').toString('base64');
  },
  decrypt(ct: string): string {
    if (!ct.startsWith('test-enc:v1:')) throw new Error('bad envelope');
    const inner = Buffer.from(ct.slice('test-enc:v1:'.length), 'base64').toString('utf8');
    return inner.slice('sealed('.length, -1);
  },
};

let httpServer: http.Server;
let httpBase = '';
let ollamaServer: http.Server;
let ollamaBase = '';
let tmpDir = '';
const fixtureArgsLog: string[] = [];

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

async function waitFor(cond: () => boolean, timeoutMs = 12000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function setupServers() {
  httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/models') {
        if (req.headers.authorization !== `Bearer ${TEST_KEY}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'model-alpha' }, { id: 'model-beta' }] }));
        return;
      }
      if (url.pathname === '/chat/completions') {
        if (req.headers.authorization !== `Bearer ${TEST_KEY}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'unauthorized' } }));
          return;
        }
        const parsed = JSON.parse(body) as { model?: string; messages?: Array<{ content: string }> };
        const model = parsed.model || 'unknown';
        const lastUser = parsed.messages?.[parsed.messages.length - 1]?.content || '';
        if (lastUser.includes('SLOW_STREAM')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          let n = 0;
          const timer = setInterval(() => {
            n++;
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `chunk${n} ` } }] })}\n\n`);
            if (n >= 50) { clearInterval(timer); res.end('data: [DONE]\n\n'); }
          }, 100);
          res.on('close', () => clearInterval(timer));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `ReplyFrom[${model}]: ` } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'streamed ok' } }] })}\n\ndata: [DONE]\n\n`);
        res.end();
        return;
      }
      res.writeHead(404).end();
    });
  });

  ollamaServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/api/version') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ version: '0.88-test' })); return; }
      if (url.pathname === '/api/tags') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'llama-local-a', size: 1000 }] }));
        return;
      }
      if (url.pathname === '/api/chat') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.end(
          JSON.stringify({ message: { content: 'FromOllamaLocal:' }, done: false }) + '\n'
          + JSON.stringify({ message: { content: ' hello local' }, done: false }) + '\n'
          + JSON.stringify({ message: { content: '' }, done: true }) + '\n',
        );
        return;
      }
      res.writeHead(404).end();
    });
  });

  return Promise.all([
    new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => ollamaServer.listen(0, '127.0.0.1', () => r())),
  ]).then(() => {
    httpBase = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    ollamaBase = `http://127.0.0.1:${(ollamaServer.address() as AddressInfo).port}`;
  });
}

function writeClaudeFixture(): string {
  const p = path.join(tmpDir, 'fixture-claude');
  const argsLogPath = path.join(tmpDir, 'claude-args.jsonl');
  fs.writeFileSync(p, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(args) + '\\n');
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0); }
let prompt = '';
process.stdin.on('data', (c) => prompt += c.toString());
process.stdin.on('end', () => {
  const events = [
    { type: 'system', subtype: 'init', session_id: 'claude-sess-xyz-123' },
    { type: 'assistant', uuid: 'u-1', message: { id: 'msg-1', content: [{ type: 'text', text: 'ClaudeCLI reply to: ' }] } },
    { type: 'assistant', uuid: 'u-2', message: { id: 'msg-2', content: [{ type: 'text', text: prompt.includes('second turn') ? 'second-ok' : 'first-ok' }] } },
    { type: 'result', subtype: 'success', is_error: false, session_id: 'claude-sess-xyz-123', result: 'done' },
  ];
  for (const e of events) process.stdout.write(JSON.stringify(e) + '\\n');
  process.exit(0);
});
`, { mode: 0o755 });
  fs.chmodSync(p, 0o755);
  return p;
}

function writeAcpFixture(): string {
  const p = path.join(tmpDir, 'fixture-acp-agent');
  fs.writeFileSync(p, `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let permCounter = 0;
const pendingPrompts = new Map();

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }

rl.on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, authMethods: [], agentInfo: { name: 'FixtureACP', version: '1.0.0' } } });
    return;
  }
  if (msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [{ id: 'model', category: 'model', currentValue: msg.params.value, options: [{ value: 'fixture-model-pro', name: 'Fixture Model Pro' }] }] } });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-sess-001', configOptions: [{ id: 'model', category: 'model', options: [{ value: 'fixture-model-pro', name: 'Fixture Model Pro' }] }] } });
    return;
  }
  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    if (String(msg.params.prompt?.[0]?.text || '').includes('USE_PERMISSION')) {
      permCounter++;
      pendingPrompts.set(permCounter, msg.id);
      send({ jsonrpc: '2.0', id: 'perm-' + permCounter, method: 'session/request_permission', params: {
        sessionId: sid,
        toolCall: { toolCallId: 'tc-1', title: 'Write demo file', kind: 'edit', rawInput: { path: 'demo.txt', content: 'hello' }, locations: [{ path: 'demo.txt' }] },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      }});
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACP chunk A ' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACP chunk B' } } } });
    setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }), 30);
    return;
  }
  if (msg.method === 'session/cancel') {
    for (const [k, promptId] of pendingPrompts) { pendingPrompts.delete(k); send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } }); }
    return;
  }
  if (msg.method === 'session/close' || msg.method === 'close_session') {
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }
  // Handle client response to our permission request? No — permission request is id='perm-1' from agent, client replies with { id: 'perm-1', result: ... }
  if (msg.id && String(msg.id).startsWith('perm-') && !msg.method) {
    const k = Number(String(msg.id).split('-')[1]);
    const promptId = pendingPrompts.get(k);
    if (promptId) {
      pendingPrompts.delete(k);
      const opt = msg.result?.outcome?.optionId || 'cancelled';
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-sess-001', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Permission outcome=' + opt } } } });
      send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    }
    return;
  }
});
`, { mode: 0o755 });
  fs.chmodSync(p, 0o755);
  return p;
}

beforeEach(async () => {
  await setupServers();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-univ-prov-test-'));
  fixtureArgsLog.length = 0;
});

afterEach(async () => {
  await Promise.all([
    new Promise<void>((r) => httpServer.close(() => r())),
    new Promise<void>((r) => ollamaServer.close(() => r())),
  ]);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Universal AI Connectivity end-to-end core integration', () => {
  it('stores API keys only as encrypted Keychain blobs, rotates and deletes them cleanly, and never leaks secrets to renderer objects', async () => {
    const dataDir = path.join(tmpDir, 'data');
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const conn = await orch.providers.createConnection({ providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: httpBase, apiKey: TEST_KEY, defaultModel: 'model-alpha' });
      expect(conn.status).toBe('ready');
      expect(conn.hasSecret).toBe(true);

      const storedRaw = JSON.stringify(orch.store.getKv('universalProviders.connections.v1', []));
      expect(storedRaw).not.toContain(TEST_KEY);
      expect(JSON.stringify(conn)).not.toContain(TEST_KEY);
      expect(JSON.stringify(conn)).not.toContain('test-enc:');

      // Wrong API key -> truthful auth_required state
      const bad = await orch.providers.createConnection({ providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: httpBase, apiKey: 'wrong-key-xyz', defaultModel: 'm' });
      expect(bad.status).toBe('auth_required');

      // Update with MCP_SECRET_MASK keeps key; explicit new value rotates blob and deletes old blob.
      const rowBefore = (orch.store.getKv<Array<{ id: string; secretRef: string | null }>>('universalProviders.connections.v1', [])).find((r) => r.id === conn.id)!;
      const kept = await orch.providers.updateConnection(conn.id, { apiKey: MCP_SECRET_MASK, defaultModel: 'model-beta' });
      expect(kept.defaultModel).toBe('model-beta');
      expect(orch.providers.getStoredInternal(conn.id)!.secretRef).toBe(rowBefore.secretRef);

      const rotated = await orch.providers.updateConnection(conn.id, { apiKey: KEY_B });
      expect(rotated.hasSecret).toBe(true);
      expect(orch.store.getSecretBlob(rowBefore.secretRef!)).toBeNull();
      expect(JSON.stringify(rotated)).not.toContain(KEY_B);

      await orch.providers.deleteConnection(conn.id, true);
      expect(orch.providers.getStoredInternal(conn.id)).toBeNull();
      await orch.providers.deleteConnection(bad.id, true);
    } finally {
      await orch.close();
    }
  });

  it('runs two different agents on two different providers simultaneously in real chat with persisted streaming and cancellation', async () => {
    const dataDir = path.join(tmpDir, 'data-multi');
    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const p = await orch.projectCreate({ name: 'Multi Engine Project', path: wsDir });
      const a1 = await orch.agentCreate({ projectId: p.id, name: 'API Agent', role: 'general', instructions: 'Use model alpha.' });
      const a2 = await orch.agentCreate({ projectId: p.id, name: 'Local Agent', role: 'general', instructions: 'Use local model.' });

      const connA = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', baseUrl: httpBase, apiKey: TEST_KEY, defaultModel: 'model-alpha' });
      expect(connA.status).toBe('ready');
      const connB = await orch.providers.createConnection({ providerId: 'ollama', method: 'local-endpoint', baseUrl: ollamaBase });
      expect(connB.status).toBe('ready');
      expect(connB.hasSecret).toBe(false);

      const a1Assigned = await orch.setAgentEngineAssignment(a1.id, connA.id, 'model-alpha', { contextConfirmed: true, contextMode: 'fresh' });
      const a2Assigned = await orch.setAgentEngineAssignment(a2.id, connB.id, 'llama-local-a', { contextConfirmed: true, contextMode: 'fresh' });
      expect(a1Assigned.connectionId).toBe(connA.id);
      expect(a2Assigned.connectionId).toBe(connB.id);

      const c1 = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a1.id], title: 'A1 chat' });
      const c2 = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a2.id], title: 'A2 chat' });

      await Promise.all([
        orch.conversationSend({ conversationId: c1.id, text: 'Hello provider A', mentions: [], clientRequestId: 'req-a1', attachmentIds: [], asTask: false }),
        orch.conversationSend({ conversationId: c2.id, text: 'Hello provider B', mentions: [], clientRequestId: 'req-a2', attachmentIds: [], asTask: false }),
      ]);

      await waitFor(() => {
        const m1 = orch.store.listMessages(c1.id, { limit: 20 }).filter((m) => m.senderType === 'agent');
        const m2 = orch.store.listMessages(c2.id, { limit: 20 }).filter((m) => m.senderType === 'agent');
        return m1.some((m) => m.content.includes('ReplyFrom[model-alpha]: streamed ok')) && m2.some((m) => m.content.includes('FromOllamaLocal: hello local'));
      }, 15000, 'both external provider turns persisted');

      // Kimi built-in engine status must not be falsely flipped by external provider runs.
      expect(orch.engineGetStatus().authState).not.toBe('auth_required');

      // Default assignment for unassigned agents remains built-in Kimi.
      const a3 = await orch.agentCreate({ projectId: p.id, name: 'Default Kimi Agent', role: 'general', instructions: '' });
      expect(orch.providers.getAgentAssignment(a3.id).connectionId).toBe(DEFAULT_KIMI_CONNECTION_ID);

      // Cancellation of slow stream via real conversationCancel IPC method.
      await orch.conversationSend({ conversationId: c1.id, text: 'SLOW_STREAM please', mentions: [], clientRequestId: 'req-slow', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(c1.id, { limit: 30 }).some((m) => m.senderType === 'agent' && m.content.includes('chunk1')), 8000, 'slow stream started');
      await orch.conversationCancel({ conversationId: c1.id, agentId: a1.id });
      await sleep(400);
      const slowRun = orch.store.db.get('SELECT status FROM runs WHERE conversation_id = ? ORDER BY started_at DESC LIMIT 1', c1.id) as { status: string } | undefined;
      expect(slowRun?.status).toBe('cancelled');
      await orch.turnEngine.closeExternalSessionsForConnection(connA.id);
    } finally {
      await orch.close();
    }
  }, 40000);

  it('executes Claude-style JSONL CLI with session resume on turn 2', async () => {
    const dataDir = path.join(tmpDir, 'data-cli');
    const wsDir = path.join(tmpDir, 'ws-cli');
    fs.mkdirSync(wsDir, { recursive: true });
    const fixtureClaude = writeClaudeFixture();
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const conn = await orch.providers.createConnection({ providerId: 'anthropic', methodOptionId: 'anthropic-claude-session', binaryPath: fixtureClaude });
      expect(conn.status).toBe('connected');

      const p = await orch.projectCreate({ name: 'CLI Project', path: wsDir });
      const a = await orch.agentCreate({ projectId: p.id, name: 'Claude Bot', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(a.id, conn.id, 'sonnet', { contextConfirmed: true, contextMode: 'fresh' });
      const c = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id], title: 'Claude CLI chat' });

      await orch.conversationSend({ conversationId: c.id, text: 'first message', mentions: [], clientRequestId: 'cli-1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(c.id, { limit: 20 }).some((m) => m.senderType === 'agent' && m.content.includes('ClaudeCLI reply to: first-ok')), 10000, 'CLI turn 1 persisted');

      await orch.conversationSend({ conversationId: c.id, text: 'second turn request', mentions: [], clientRequestId: 'cli-2', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(c.id, { limit: 30 }).some((m) => m.senderType === 'agent' && m.content.includes('ClaudeCLI reply to: second-ok')), 10000, 'CLI turn 2 persisted');

      const logged = fs.readFileSync(path.join(tmpDir, 'claude-args.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
      const turnCalls = logged.filter((args) => args.includes('-p'));
      expect(turnCalls.length).toBe(2);
      expect(turnCalls[1]).toContain('--resume');
      expect(turnCalls[1]).toContain('claude-sess-xyz-123');
    } finally {
      await orch.close();
    }
  }, 30000);

  it('executes Cursor Agent CLI in read-only trusted workspace mode and parses partial stream-json deltas without duplication', async () => {
    const bin = path.join(tmpDir, 'fixture-cursor-agent');
    fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(path.join(tmpDir, 'cursor-args.json'))}, JSON.stringify(args));
if (args[0] === 'status') { console.log(JSON.stringify({ status: 'authenticated', isAuthenticated: true })); process.exit(0); }
if (args.includes('--version')) { console.log('cursor-fixture-1'); process.exit(0); }
if (args[0] === '--list-models') { console.log('model-cursor-a' + String.fromCharCode(10) + 'model-cursor-b'); process.exit(0); }
const events = [
  { type: 'system', subtype: 'init', session_id: 'cur-sess-777' },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Cur' }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Cursor' }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'CursorOK' }] } },
  { type: 'result', subtype: 'success', is_error: false, session_id: 'cur-sess-777', result: 'CursorOK' },
];
for (const e of events) process.stdout.write(JSON.stringify(e) + String.fromCharCode(10));
`, { mode: 0o755 });
    fs.chmodSync(bin, 0o755);

    const dataDir = path.join(tmpDir, 'data-cursor');
    const wsDir = path.join(tmpDir, 'ws-cursor');
    fs.mkdirSync(wsDir, { recursive: true });
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const conn = await orch.providers.createConnection({ providerId: 'cursor', methodOptionId: 'cursor-session', binaryPath: bin });
      expect(conn.status, conn.statusDetail).toBe('ready');
      const p = await orch.projectCreate({ name: 'Cursor Proj', path: wsDir });
      const a = await orch.agentCreate({ projectId: p.id, name: 'Cur Bot', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(a.id, conn.id, null, { contextConfirmed: true, contextMode: 'fresh' });
      const c = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id], title: 'Cur chat' });
      await orch.conversationSend({ conversationId: c.id, text: 'Say CursorOK', mentions: [], clientRequestId: 'cur-1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(c.id, { limit: 20 }).some((m) => m.senderType === 'agent' && m.content === 'CursorOK'), 10000, 'Cursor streamed deduplicated text');
      const savedArgs = JSON.parse(fs.readFileSync(path.join(tmpDir, 'cursor-args.json'), 'utf8')) as string[];
      expect(savedArgs).toContain('--trust');
      expect(savedArgs).toContain('--mode');
      expect(savedArgs).toContain('ask');
      expect(savedArgs).not.toContain('--yolo');
      expect(savedArgs).not.toContain('-f');
    } finally {
      await orch.close();
    }
  }, 30000);

  it('connects to an external ACP stdio agent, discovers real session models, streams deltas and resolves real Kimia permission cards', async () => {
    const dataDir = path.join(tmpDir, 'data-acp');
    const wsDir = path.join(tmpDir, 'ws-acp');
    fs.mkdirSync(wsDir, { recursive: true });
    const fixtureAcp = writeAcpFixture();
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      // Use google-gemini providerId with custom binaryPath pointing to fixture ACP agent (transportKind acp).
      const conn = await orch.providers.createConnection({ providerId: 'google', methodOptionId: 'google-gemini-cli-acp', binaryPath: fixtureAcp });
      expect(conn.status).toBe('ready');
      expect(conn.models.map((m) => m.id)).toContain('fixture-model-pro');

      const p = await orch.projectCreate({ name: 'ACP Project', path: wsDir });
      const a = await orch.agentCreate({ projectId: p.id, name: 'Gemini ACP Bot', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(a.id, conn.id, 'fixture-model-pro', { contextConfirmed: true, contextMode: 'fresh' });
      const c = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id], title: 'External ACP chat' });

      await orch.conversationSend({ conversationId: c.id, text: 'hello ACP', mentions: [], clientRequestId: 'acp-1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(c.id, { limit: 20 }).some((m) => m.senderType === 'agent' && m.content.includes('ACP chunk A ACP chunk B')), 10000, 'ACP streamed message persisted');

      // Turn requiring permission -> verify real approval card is created and resolving it finishes the turn.
      await orch.conversationSend({ conversationId: c.id, text: 'USE_PERMISSION now', mentions: [], clientRequestId: 'acp-2', attachmentIds: [], asTask: false });
      await waitFor(() => orch.approvalsList({ status: 'pending' }).length > 0, 8000, 'real pending approval card created');
      const pending = orch.approvalsList({ status: 'pending' })[0];
      expect(pending.toolTitle).toBe('Write demo file');
      expect(pending.conversationId).toBe(c.id);

      orch.approvalDecide({ approvalId: pending.id, optionId: 'allow-once', digest: pending.digest });
      await waitFor(() => orch.store.listMessages(c.id, { limit: 30 }).some((m) => m.senderType === 'agent' && m.content.includes('Permission outcome=allow-once')), 8000, 'external ACP turn completed after Allow decision');
      expect(orch.approvalsList({ status: 'pending' })).toHaveLength(0);
    } finally {
      await orch.close();
    }
  }, 30000);
});
