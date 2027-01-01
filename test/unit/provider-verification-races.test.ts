import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { AppDatabase, RepositoryStore } from '../../packages/storage/src/index.js';
import { CONNECTIONS_KV_KEY, UniversalProviderManager } from '../../packages/core/src/providers/manager.js';
import type { StoredProviderConnection } from '../../packages/core/src/providers/manager.js';
import type { SecretCipher } from '../../packages/core/src/secrets.js';
import type { EngineStatus } from '@kimi-bot/protocol';
import type { TerminalManager } from '@kimi-bot/tools';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (cleanups.length) {
    try { await cleanups.pop()!(); } catch { /* ignore */ }
  }
});

async function waitFor(cond: () => boolean, ms = 4000, label = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const SECRET_API_KEY = 'testkey-FAKE-PHASE11-987654321';

function makeCipher(): SecretCipher {
  return {
    kind: 'test-aes',
    isAvailable: () => true,
    encrypt: (p) => `enc:${Buffer.from(p).toString('base64')}`,
    decrypt: (c) => Buffer.from(c.replace(/^enc:/, ''), 'base64').toString('utf8'),
  };
}

async function makeModelsServer() {
  interface PendingReq {
    auth: string | undefined;
    respond: (status: number, body: unknown) => void;
  }
  const pending: PendingReq[] = [];
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += String(c); });
    req.on('end', () => {
      if (req.url?.includes('/chat/completions')) {
        pending.push({
          auth: req.headers.authorization,
          respond: (status, payload) => {
            res.writeHead(status, { 'Content-Type': 'text/event-stream' });
            res.end(String(payload));
          },
        });
        return;
      }
      pending.push({
        auth: req.headers.authorization,
        respond: (status, payload) => {
          res.writeHead(status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        },
      });
      requestCount++;
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    pending,
    get requestCount() { return requestCount; },
  };
}

function makeManager(terms?: Partial<TerminalManager>) {
  const appDb = new AppDatabase(':memory:');
  const store = new RepositoryStore(appDb);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p11-mgr-'));
  const cipher = makeCipher();
  const fakeTerms = {
    create: () => { throw new Error('unexpected terminal create'); },
    list: () => [],
    write: () => {},
    kill: () => {},
    ...terms,
  } as unknown as TerminalManager;
  const mgr = new UniversalProviderManager(store, dataDir, cipher, fakeTerms, {
    getBuiltinKimiStatus: () => ({
      detected: true, path: '/usr/local/bin/kimi', version: '2.12.0', arch: 'arm64', source: 'auto',
      healthy: true, authState: 'authenticated', protocolVersion: 1, agentName: 'Kimi Code CLI', agentVersion: '2.12.0',
      capabilities: null, models: [], currentModelId: null, modes: [], currentModeId: null,
    } as unknown as EngineStatus),
    getPtyHelperPath: () => null,
  });
  cleanups.push(() => {
    mgr.dispose?.();
    appDb.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return { mgr, store, cipher, dataDir };
}

function modelsPayload(ids: string[]) {
  return { data: ids.map((id) => ({ id, name: id })) };
}

describe('Phase 11 — provider verification races', () => {
  it('probe A resolving after newer probe B cannot overwrite models/status with stale results', async () => {
    const srv = await makeModelsServer();
    const { mgr } = makeManager();
    const createP = mgr.createConnection({
      providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: srv.baseUrl, apiKey: SECRET_API_KEY,
    });
    await waitFor(() => srv.pending.length === 1, 4000, 'initial probe');
    srv.pending[0]!.respond(200, modelsPayload(['init-model']));
    const conn = await createP;

    const beforeReqs = srv.pending.length;
    const pA = mgr.testConnection(conn.id);
    await waitFor(() => srv.pending.length === beforeReqs + 1);
    const pB = mgr.testConnection(conn.id);
    await waitFor(() => srv.pending.length === beforeReqs + 2);

    srv.pending[beforeReqs + 1]!.respond(200, modelsPayload(['model-from-B']));
    await pB;
    srv.pending[beforeReqs]!.respond(200, modelsPayload(['model-from-A']));
    await pA;

    const pub = mgr.listConnections().find((c) => c.id === conn.id)!;
    expect(pub.models.map((m) => m.id)).toEqual(['model-from-B']);
    expect(pub.status).toBe('ready');
  });

  it('probe started before credential rotation cannot overwrite post-rotation verification state or leak key', async () => {
    const srv = await makeModelsServer();
    const { mgr } = makeManager();
    const createP = mgr.createConnection({
      providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: srv.baseUrl, apiKey: SECRET_API_KEY, defaultModel: 'old-key-model',
    });
    await waitFor(() => srv.pending.length === 1);
    srv.pending[0]!.respond(200, modelsPayload(['old-key-model']));
    const conn = await createP;
    expect(conn.models.map((m) => m.id)).toContain('old-key-model');

    const baseIdx = srv.pending.length;
    const oldProbe = mgr.testConnection(conn.id);
    await waitFor(() => srv.pending.length === baseIdx + 1);

    const updP = mgr.updateConnection(conn.id, { apiKey: 'testkey-FAKE-ROTATED-987654321', defaultModel: 'new-key-model' });
    await waitFor(() => srv.pending.length >= baseIdx + 2);
    // Resolve updateConnection's newer probe first, then stale pre-rotation probe.
    srv.pending[baseIdx + 1]!.respond(200, modelsPayload(['new-key-model']));
    const updated = await updP;
    srv.pending[baseIdx]!.respond(200, modelsPayload(['old-key-model']));
    await oldProbe.catch(() => undefined);

    expect(updated.defaultModel).toBe('new-key-model');
    const pub = mgr.listConnections().find((c) => c.id === conn.id)!;
    expect(pub.models.map((m) => m.id)).toContain('new-key-model');
    expect(pub.models.map((m) => m.id)).not.toContain('old-key-model');
    expect(JSON.stringify(pub)).not.toContain(SECRET_API_KEY);
    expect(JSON.stringify(pub)).not.toContain('testkey-FAKE-ROTATED');
  });

  it('in-flight probe resolving after connection deletion never resurrects the row or crashes with TypeError', async () => {
    const srv = await makeModelsServer();
    const { mgr } = makeManager();
    const createP = mgr.createConnection({
      providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: srv.baseUrl, apiKey: SECRET_API_KEY,
    });
    await waitFor(() => srv.pending.length === 1);
    srv.pending[0]!.respond(200, modelsPayload(['model-a']));
    const conn = await createP;

    const idx = srv.pending.length;
    const p = mgr.testConnection(conn.id);
    await waitFor(() => srv.pending.length === idx + 1);
    await mgr.deleteConnection(conn.id, true);
    srv.pending[idx]!.respond(200, modelsPayload(['model-a']));
    const errs: Array<Error & { code?: string }> = [];
    await p.catch((e: unknown) => { errs.push(e as Error & { code?: string }); });

    expect(errs.length === 0 || (errs[0]!.code === 'NOT_FOUND' && !(errs[0] instanceof TypeError))).toBe(true);
    expect(mgr.listConnections().some((c) => c.id === conn.id)).toBe(false);
  });

  it('distinguishes removed enumerated default model from user-entered custom model IDs and prompts without silent substitution', async () => {
    const srv = await makeModelsServer();
    const { mgr } = makeManager();
    const createP = mgr.createConnection({
      providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: srv.baseUrl, apiKey: SECRET_API_KEY,
      defaultModel: 'removed-enum-model', customModelsText: 'my-typed-custom-model',
    });
    await waitFor(() => srv.pending.length === 1);
    srv.pending[0]!.respond(200, modelsPayload(['removed-enum-model', 'still-here-model']));
    const conn = await createP;
    expect(conn.defaultModel).toBe('removed-enum-model');

    // Custom user-entered default model survives refresh even when not in enumerated provider list.
    const updCustom = mgr.updateConnection(conn.id, { defaultModel: 'my-typed-custom-model' });
    await waitFor(() => srv.pending.length === 2);
    srv.pending[1]!.respond(200, modelsPayload(['still-here-model']));
    const afterCustom = await updCustom;
    expect(afterCustom.defaultModel).toBe('my-typed-custom-model');
    expect(afterCustom.models.map((m) => m.id)).toContain('my-typed-custom-model');
    expect(afterCustom.defaultModelUnsupported).toBe(false);

    // Removed enumerated default model is NOT silently substituted and is flagged for user choice.
    const updBack = mgr.updateConnection(conn.id, { defaultModel: 'removed-enum-model' });
    await waitFor(() => srv.pending.length === 3);
    srv.pending[2]!.respond(200, modelsPayload(['still-here-model']));
    const afterRemoved = await updBack;
    expect(afterRemoved.defaultModel).toBe('removed-enum-model');
    expect(afterRemoved.models.map((m) => m.id)).not.toContain('removed-enum-model');
    expect(afterRemoved.defaultModelUnsupported).toBe(true);
    expect(afterRemoved.statusDetail).toMatch(/no longer|not available|choose/i);
  });

  it('cancelled or superseded login polls never trigger retest, while completed current login still retests once', async () => {
    const fakeTermsState = new Map<string, { id: string; exited: boolean }>();
    let nextTerm = 1;
    const fakeTerms = {
      create: () => {
        const id = `term-${nextTerm++}`;
        fakeTermsState.set(id, { id, exited: false });
        return { id };
      },
      list: () => [...fakeTermsState.values()],
      write: () => {},
      kill: (id: string) => {
        const t = fakeTermsState.get(id);
        if (t) t.exited = true;
      },
    };
    const { mgr, store, dataDir } = makeManager(fakeTerms as unknown as Partial<TerminalManager>);
    const fakeBin = path.join(dataDir, 'fake-codex');
    fs.writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(fakeBin, 0o755);

    const rec: StoredProviderConnection = {
      id: 'conn-codex-login', providerId: 'openai', label: 'Codex OAuth', accountLabel: 'Acct', accountTypeLabel: 'ChatGPT',
      adapterKey: 'codex-oauth', engineId: 'codex', engineLabel: 'Codex', method: 'oauth-cli', methodOptionId: 'openai-codex-oauth',
      transportKind: 'cli', cliKind: 'codex', baseUrl: null, binaryPath: fakeBin, acpArgs: [], envKeyName: null, secretRef: null,
      defaultModel: null, customModelsText: '', models: [],
      capabilities: { chat: true, streaming: true, toolCalling: false, agentLevel: 'limited-agent', modelSelection: 'engine-managed' },
      executionMode: 'agent', verificationLevel: 'configured', lastVerifiedAt: null, status: 'auth_required', statusDetail: 'Not signed in',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastCheckedAt: null,
    };
    store.setKv(CONNECTIONS_KV_KEY, [rec]);

    const probeSpy = vi.spyOn(mgr, 'testConnection').mockResolvedValue({} as never);
    vi.useFakeTimers();

    await mgr.startLogin(rec.id);
    await mgr.cancelLogin(rec.id);
    await vi.advanceTimersByTimeAsync(2500);
    expect(probeSpy).not.toHaveBeenCalled();

    // Superseded terminal exits after a newer terminal became current -> old poll must NOT retest.
    const first = await mgr.startLogin(rec.id);
    const firstTerm = fakeTermsState.get(first.terminalId)!;
    firstTerm.exited = true;
    const second = await mgr.startLogin(rec.id);
    expect(second.terminalId).not.toBe(first.terminalId);
    await vi.advanceTimersByTimeAsync(2500);
    expect(probeSpy).not.toHaveBeenCalled();

    // Current terminal exits naturally -> one retest.
    fakeTermsState.get(second.terminalId)!.exited = true;
    await vi.advanceTimersByTimeAsync(2500);
    expect(probeSpy).toHaveBeenCalledTimes(1);
  });

  it('dispose() cancels login polls and drops late probe results without writing after disposal', async () => {
    const srv = await makeModelsServer();
    const { mgr, store } = makeManager();
    const createP = mgr.createConnection({
      providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: srv.baseUrl, apiKey: SECRET_API_KEY,
    });
    await waitFor(() => srv.pending.length === 1);
    srv.pending[0]!.respond(200, modelsPayload(['model-a']));
    const conn = await createP;

    const idx = srv.pending.length;
    const inFlight = mgr.testConnection(conn.id);
    await waitFor(() => srv.pending.length === idx + 1);
    mgr.dispose();
    srv.pending[idx]!.respond(200, modelsPayload(['model-after-dispose']));
    await inFlight.catch(() => undefined);
    expect(srv.requestCount).toBe(idx + 1);
    const raw = store.getKv<Array<{ id: string; models: Array<{ id: string }> }>>(CONNECTIONS_KV_KEY, []);
    const stored = raw.find((c) => c.id === conn.id)!;
    expect(stored.models.map((m) => m.id)).toEqual(['model-a']);
  });
});
  it('stale liveTestConnection completion cannot revert concurrent defaultModel edit, and assignments stay coherent', async () => {
    const srv = await makeModelsServer();
    const { mgr, store } = makeManager();
    const createP = mgr.createConnection({
      providerId: 'openai', methodOptionId: 'openai-api-key', baseUrl: srv.baseUrl, apiKey: SECRET_API_KEY,
      defaultModel: 'live-old-model',
    });
    await waitFor(() => srv.pending.length === 1);
    srv.pending[0]!.respond(200, modelsPayload(['live-old-model', 'live-new-model']));
    const conn = await createP;

    const chatIdx = srv.pending.length;
    const liveP = mgr.liveTestConnection(conn.id, false);
    await waitFor(() => srv.pending.length === chatIdx + 1);

    const updP = mgr.updateConnection(conn.id, { defaultModel: 'live-new-model' });
    await waitFor(() => srv.pending.length >= chatIdx + 2);
    srv.pending[chatIdx + 1]!.respond(200, modelsPayload(['live-old-model', 'live-new-model']));
    await updP;
    srv.pending[chatIdx]!.respond(200, 'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
    await liveP.catch(() => undefined);

    const pub = mgr.listConnections().find((c) => c.id === conn.id)!;
    expect(pub.defaultModel).toBe('live-new-model');
    expect(pub.verificationLevel).not.toBe('live_tested');
    expect(JSON.stringify(pub)).not.toContain(SECRET_API_KEY);

    const rawConn = store.getKv<Array<{ id: string; secretRef: string | null }>>(CONNECTIONS_KV_KEY, []).find((c) => c.id === conn.id);
    expect(rawConn?.secretRef).toBeTruthy();
  });
