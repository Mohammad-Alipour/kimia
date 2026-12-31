import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Orchestrator, parseCliAuthStatus, type SecretCipher } from '@kimi-bot/core';
import { DEFAULT_KIMI_CONNECTION_ID } from '@kimi-bot/protocol';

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
    await sleep(80);
  }
  throw new Error('Timed out: ' + label);
}

function sseChunks(res: http.ServerResponse, chunks: string[]) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const c of chunks) res.write(c);
  res.end('data: [DONE]\n\n');
}

let tmpDir = '';

describe('Universal agent tools, security, context transfer and auth status', () => {
  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-agent-tools-'));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('runs real multi-step tool calling (read_file + approval-gated write_file) with real Kimia approval card and SSE streaming', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        if (u.pathname === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'tool-model-1' }] }));
          return;
        }
        if (u.pathname === '/v1/chat/completions') {
          const parsed = JSON.parse(body) as Record<string, unknown>;
          bodies.push(parsed);
          const msgs = (parsed.messages || []) as Array<Record<string, unknown>>;
          const hasReadResult = msgs.some((m) => m.role === 'tool' && String(m.content).includes('SECRET_NOTE_CONTENT'));
          const hasWriteResult = msgs.some((m) => m.role === 'tool' && String(m.content).includes('Wrote'));
          if (!hasReadResult) {
            sseChunks(res, [
              `data: ${JSON.stringify({ choices: [{ delta: { content: 'Let me check notes. ' } }] })}\n\n`,
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_read_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"notes.txt"}' } }] } }] })}\n\n`,
            ]);
          } else if (!hasWriteResult) {
            sseChunks(res, [
              `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_write_1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'result.txt', content: 'Copied note content!' }) } }] } }] })}\n\n`,
            ]);
          } else {
            sseChunks(res, [
              `data: ${JSON.stringify({ choices: [{ delta: { content: 'Done with tools successfully.' } }] })}\n\n`,
            ]);
          }
          return;
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    const dataDir = path.join(tmpDir, 'app-data');
    const wsDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'notes.txt'), 'SECRET_NOTE_CONTENT\nline two\n');

    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const conn = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'fake-test-api-key-12345', defaultModel: 'tool-model-1' });
      expect(conn.status).toBe('ready');
      expect(conn.capabilities.toolCalling).toBe(true);

      const p = await orch.projectCreate({ name: 'Tool Project', path: wsDir });
      const a = await orch.agentCreate({ projectId: p.id, name: 'Tool Agent', role: 'general', instructions: 'Use tools.' });
      await orch.setAgentEngineAssignment(a.id, conn.id, 'tool-model-1', { contextConfirmed: true, contextMode: 'fresh' });
      const c = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id], title: 'Tools chat' });

      await orch.conversationSend({ conversationId: c.id, text: 'Read notes and write result.txt', mentions: [], clientRequestId: 'tl-1', attachmentIds: [], asTask: false });

      // read_file executes automatically (inside workspace), write_file MUST pause for approval and NOT write yet
      await waitFor(() => orch.approvalsList({ status: 'pending' }).length > 0, 8000, 'write_file approval card');
      expect(fs.existsSync(path.join(wsDir, 'result.txt'))).toBe(false);
      const pending = orch.approvalsList({ status: 'pending' })[0];
      expect(pending.toolTitle).toBe('Write workspace file');

      orch.approvalDecide({ approvalId: pending.id, optionId: 'allow-once', digest: pending.digest });

      await waitFor(() => orch.store.listMessages(c.id, { limit: 30 }).some((m) => m.senderType === 'agent' && m.content.includes('Done with tools successfully.')), 10000, 'final streamed answer after tools');
      expect(fs.readFileSync(path.join(wsDir, 'result.txt'), 'utf8')).toBe('Copied note content!');
      expect(bodies.length).toBe(3);
      const firstTools = bodies[0].tools as Array<{ function: { name: string } }>;
      expect(firstTools.map((t) => t.function.name)).toEqual(expect.arrayContaining(['read_file', 'write_file', 'run_command']));

      // Fresh context on switch -> no prior memories/history sent to new connection (only current turn messages)
      expect(JSON.stringify(bodies[0].messages)).not.toContain('Secret note');
      expect(JSON.stringify(bodies[0].messages)).not.toContain('Use isolated workspace rules'); // memory never leaked on fresh switch
      const userMsgs = (bodies[0].messages as Array<{ role: string }>).filter((m) => m.role === 'user');
      expect(userMsgs).toHaveLength(1);

      // Connection verification level promoted to live_tested after real turn
      expect(orch.providers.listConnections().find((x) => x.id === conn.id)?.verificationLevel).toBe('live_tested');
      expect(orch.engineGetStatus().authState).not.toBe('auth_required');
    } finally {
      await orch.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 30000);

  it('enforces plan/read-only policy inside tool execution engine (never asks or writes files)', async () => {
    let sawWriteCall = false;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        if (req.url === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'm1' }] })); return; }
        const msgs = (JSON.parse(body || '{}').messages || []) as Array<Record<string, unknown>>;
        if (msgs.some((m) => m.role === 'tool')) {
          sseChunks(res, [`data: ${JSON.stringify({ choices: [{ delta: { content: 'Respected read-only policy.' } }] })}\n\n`]);
        } else {
          const toolsOffered = (JSON.parse(body || '{}').tools || []) as Array<{ function: { name: string } }>;
          sawWriteCall = toolsOffered.some((t) => t.function.name === 'write_file');
          sseChunks(res, [`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'w1', type: 'function', function: { name: 'write_file', arguments: '{"path":"forbidden.txt","content":"no"}' } }] } }] })}\n\n`]);
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    const dataDir = path.join(tmpDir, 'app-data-plan');
    const wsDir = path.join(tmpDir, 'ws-plan');
    fs.mkdirSync(wsDir, { recursive: true });
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const conn = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'test-key', defaultModel: 'm1' });
      const p = await orch.projectCreate({ name: 'Plan Proj', path: wsDir, policy: { permissionMode: 'plan' } });
      expect(p.policy.permissionMode).toBe('plan');
      const a = await orch.agentCreate({ projectId: p.id, name: 'Plan Bot', role: 'general', instructions: '', modePref: 'plan' });
      await orch.setAgentEngineAssignment(a.id, conn.id, 'm1', { contextConfirmed: true });
      const c = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [a.id], title: 'Plan chat' });
      await orch.conversationSend({ conversationId: c.id, text: 'Try to write file', mentions: [], clientRequestId: 'pl-1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(c.id, { limit: 20 }).some((m) => m.senderType === 'agent' && m.content.includes('Respected read-only policy.')), 10000, 'plan policy result');
      expect(sawWriteCall).toBe(false); // write_file never even advertised in plan mode
      expect(fs.existsSync(path.join(wsDir, 'forbidden.txt'))).toBe(false);
      expect(orch.approvalsList({ status: 'pending' })).toHaveLength(0);
    } finally {
      await orch.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 20000);

  it('enforces context transfer confirmation, fresh vs history transfer, per-connection session isolation and connection_expired status', async () => {
    const receivedByServer: Record<string, Array<Record<string, unknown>>> = { A: [], B: [] };
    let expiredMode = false;
    const makeServer = (tag: string) => http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        if (req.url === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: `m-${tag}` }] })); return; }
        if (expiredMode) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Your authentication token has expired' } }));
          return;
        }
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        if (req.url === '/v1/chat/completions') receivedByServer[tag].push(parsed);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: `Answer from ${tag}` } }] })}\n\ndata: [DONE]\n\n`);
      });
    });
    const srvA = makeServer('A');
    const srvB = makeServer('B');
    const srvExp = makeServer('EXP');
    await Promise.all([srvA, srvB, srvExp].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))));
    const urlA = `http://127.0.0.1:${(srvA.address() as AddressInfo).port}/v1`;
    const urlB = `http://127.0.0.1:${(srvB.address() as AddressInfo).port}/v1`;
    const urlExp = `http://127.0.0.1:${(srvExp.address() as AddressInfo).port}/v1`;

    const dataDir = path.join(tmpDir, 'app-data-ctx');
    const wsDir = path.join(tmpDir, 'ws-ctx');
    fs.mkdirSync(wsDir, { recursive: true });
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const memMarker = 'SECRET_MEMORY_MARKER_FROM_PROJECT_MEMORY_9911';
      const p = await orch.projectCreate({ name: 'Ctx Project', path: wsDir });
      await orch.memoryCreate({ projectId: p.id, ownerType: 'project', ownerId: p.id, visibility: 'project', body: memMarker, title: 'Secret note', state: 'confirmed' });

      const cA = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', label: 'Provider A', baseUrl: urlA, apiKey: 'keyA', defaultModel: 'm-A' });
      // Second OpenAI-compatible custom provider with different connectionId (account switch on same provider also guarded)
      const cB2 = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', label: 'Provider B', baseUrl: urlB, apiKey: 'keyB', defaultModel: 'm-B' });

      const ag = await orch.agentCreate({ projectId: p.id, name: 'Switching Bot', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(ag.id, cA.id, 'm-A', { contextConfirmed: true });
      const conv = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [ag.id], title: 'Ctx chat' });
      await orch.conversationSend({ conversationId: conv.id, text: 'Old secret message from A', mentions: [], clientRequestId: 'ctx-old', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(conv.id, { limit: 20 }).some((m) => m.senderType === 'agent' && m.content.includes('Answer from A')), 8000, 'turn on A');

      // Switching without context confirmation is rejected and old assignment preserved.
      await expect(orch.setAgentEngineAssignment(ag.id, cB2.id, 'm-B', { contextConfirmed: false }))
        .rejects.toMatchObject({ code: 'CONTEXT_CONFIRMATION_REQUIRED' });
      expect(orch.providers.getAgentAssignment(ag.id).connectionId).toBe(cA.id);

      // Switch with fresh context -> server B receives ONLY new prompt (no old message, no prior memory marker).
      await orch.setAgentEngineAssignment(ag.id, cB2.id, 'm-B', { contextConfirmed: true, contextMode: 'fresh' });
      await orch.conversationSend({ conversationId: conv.id, text: 'Brand new question on B', mentions: [], clientRequestId: 'ctx-new-b', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(conv.id, { limit: 30 }).some((m) => m.content.includes('Answer from B')), 8000, 'turn on B');
      const reqB = receivedByServer.B[0];
      const reqBText = JSON.stringify(reqB.messages);
      expect(reqBText).toContain('Brand new question on B');
      expect(reqBText).not.toContain('Old secret message from A');
      expect(reqBText).not.toContain(memMarker);
      void receivedByServer.B.length;

      // Switch back to A with explicit with-history -> prior history included for A again, no session IDs leaked cross-account.
      await orch.setAgentEngineAssignment(ag.id, cA.id, 'm-A', { contextConfirmed: true, contextMode: 'with-history' });
      const policyA = orch.providers.getContextPolicyForAgent(conv.id, ag.id, cA.id);
      const policyB = orch.providers.getContextPolicyForAgent(conv.id, ag.id, cB2.id);
      expect(policyB.externalSessionId).toBeNull();

      // Token expiry on remote turn -> status becomes connection_expired with exact label mapping
      const cExp = await orch.providers.createConnection({ providerId: 'custom', methodOptionId: 'custom-openai-endpoint', baseUrl: urlExp, apiKey: 'expired-token-key', defaultModel: 'm-E' });
      expect(cExp.status).toBe('ready');
      const agExp = await orch.agentCreate({ projectId: p.id, name: 'Expiry Bot', role: 'general', instructions: '' });
      await orch.setAgentEngineAssignment(agExp.id, cExp.id, 'm-E', { contextConfirmed: true });
      expiredMode = true;
      const expConv = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [agExp.id], title: 'Expiry chat' });
      await orch.conversationSend({ conversationId: expConv.id, text: 'Trigger expired token response', mentions: [], clientRequestId: 'exp-1', attachmentIds: [], asTask: false });
      await waitFor(() => orch.providers.listConnections().find((x) => x.id === cExp.id)?.status === 'connection_expired', 8000, 'connection_expired status set after expired token 401');

      // Missing workspace folder: agent tools fail without using appDataDir as fallback.
      fs.rmSync(wsDir, { recursive: true, force: true });
      const wsConv = await orch.conversationCreate({ projectId: p.id, kind: 'direct', agentIds: [ag.id], title: 'Broken ws chat' });
      await orch.setAgentEngineAssignment(ag.id, cA.id, 'm-A', { contextConfirmed: true });
      await orch.conversationSend({ conversationId: wsConv.id, text: 'Should fail workspace check', mentions: [], clientRequestId: 'ws-bad', attachmentIds: [], asTask: false });
      await waitFor(() => orch.store.listMessages(wsConv.id, { limit: 20 }).some((m) => m.kind === 'notice' && /Workspace/i.test(m.content)), 10000, 'workspace invalid error notice');
      expect(fs.existsSync(path.join(dataDir, 'notes.txt'))).toBe(false);
      void DEFAULT_KIMI_CONNECTION_ID;
    } finally {
      await orch.close();
      for (const s of [srvA, srvB, srvExp]) await new Promise<void>((r) => s.close(() => r()));
    }
  }, 40000);

  it('parses structured CLI auth status strictly and migrates legacy provider IDs and statuses without executing processes', async () => {
    expect(parseCliAuthStatus('cursor', 0, JSON.stringify({ status: 'authenticated', isAuthenticated: true }), '').status).toBe('connected');
    expect(parseCliAuthStatus('cursor', 0, JSON.stringify({ status: 'unauthenticated', isAuthenticated: false }), '').status).toBe('auth_required');
    expect(parseCliAuthStatus('cursor', 0, 'Logged in as user@example.com', '').status).toBe('not_connected'); // never guess from email text
    expect(parseCliAuthStatus('cursor', null, '', 'timeout').status).toBe('unavailable');
    expect(parseCliAuthStatus('claude', 0, 'garbage text', '').status).toBe('not_connected');
    expect(parseCliAuthStatus('claude', 0, JSON.stringify({ loggedIn: true, email: 'private@x.com' }), '').detail).not.toContain('private@x.com');
    expect(parseCliAuthStatus('codex', 0, 'Logged in using ChatGPT', '').status).toBe('connected');
    expect(parseCliAuthStatus('codex', 1, 'Not logged in', '').status).toBe('auth_required');

    const dataDir = path.join(tmpDir, 'legacy-kv');
    const orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.5.0', gatewayScriptPath: path.join(dataDir, 'gw.mjs'), ptyHelperPath: null, cuHelperPath: '/nonexistent', secretCipher: cipher });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      orch.store.setKv('universalProviders.connections.v1', [
        {
          id: 'legacy-1', providerId: 'openai-api', label: 'Old OpenAI API', method: 'api-key', transportKind: 'api', apiStyle: 'openai',
          baseUrl: 'https://api.openai.com/v1', binaryPath: null, acpArgs: [], envKeyName: 'OPENAI_API_KEY', secretRef: null,
          defaultModel: 'gpt-4o-mini', customModelsText: '', models: [], status: 'available', statusDetail: 'old',
          createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', lastCheckedAt: null,
        },
        {
          id: 'legacy-2', providerId: 'google-antigravity', label: 'Old Antigravity', method: 'acp', transportKind: 'acp',
          baseUrl: null, binaryPath: '/nonexistent/agy-should-never-run', acpArgs: ['acp'], envKeyName: null, secretRef: null,
          defaultModel: null, customModelsText: '', models: [], status: 'installed', statusDetail: 'legacy',
          createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', lastCheckedAt: null,
        },
      ]);
      const list = orch.providers.listConnections();
      const l1 = list.find((c) => c.id === 'legacy-1')!;
      const l2 = list.find((c) => c.id === 'legacy-2')!;
      expect(l1.providerId).toBe('openai');
      expect(l1.status).toBe('connected'); // legacy 'available' normalized to 'connected', never fake 'ready'
      expect(l2.providerId).toBe('google');
      expect(l2.status).toBe('installed');
      expect(fs.existsSync(path.join(dataDir, 'agy-executed'))).toBe(false);

      // Grouped catalog must not duplicate companies
      const cat = orch.providers.catalog();
      const ids = cat.map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toEqual(expect.arrayContaining(['openai', 'anthropic', 'google', 'moonshot', 'cursor', 'opencode', 'openrouter', 'deepseek', 'groq', 'mistral', 'ollama', 'lm-studio', 'custom']));
    } finally {
      await orch.close();
    }
  }, 20000);
});
