import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Orchestrator } from '../../packages/core/src/orchestrator.js';
import { testMcpConnection } from '../../packages/tools/src/mcp.js';
import { AppDatabase } from '../../packages/storage/src/index.js';
import { InsightsService } from '../../packages/core/src/insights/service.js';
import type { McpTransport } from '@kimi-bot/protocol';
import type { McpTestResult } from '../../packages/tools/src/mcp.js';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) {
    try { await cleanups.pop()!(); } catch { /* ignore */ }
  }
});

async function makeOrch(): Promise<Orchestrator> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p11-mcp-'));
  const orch = new Orchestrator({
    appDataDir: dataDir, appVersion: '0.7.0-test', gatewayScriptPath: path.join(dataDir, 'gw.mjs'),
    ptyHelperPath: path.resolve(process.cwd(), 'resources/native/kb-pty'), cuHelperPath: '/nonexistent',
    secretCipher: {
      kind: 't', isAvailable: () => true,
      encrypt: (s: string) => 't:' + Buffer.from(s).toString('base64'),
      decrypt: (s: string) => Buffer.from(s.slice(2), 'base64').toString('utf8'),
    },
  });
  await orch.init({ autoProbeEngine: false, startRoutines: false });
  cleanups.push(async () => {
    await orch.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  return orch;
}

function deferredResult() {
  let resolve!: (v: McpTestResult) => void;
  const promise = new Promise<McpTestResult>((r) => { resolve = r; });
  return { promise, resolve };
}

function httpTransport(url: string, token = 'initial'): McpTransport {
  return { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } as McpTransport;
}

describe('Phase 11 — MCP test races and transport closure', () => {
  it('stale MCP test result never overwrites edited transport, concurrent enable toggle, or deleted server; older test resolving last is dropped', async () => {
    const orch = await makeOrch();
    const d1 = deferredResult();
    const d2 = deferredResult();

    const SECRET_MCP = 'super-secret-mcp-token-998877';
    const created = orch.mcpUpsert({ name: 'RaceMcp', scope: 'global', transport: httpTransport('http://127.0.0.1:59991/mcp', SECRET_MCP) });
    const testP1 = orch.mcpTest({ mcpId: created.id }, () => d1.promise);

    // Concurrent transport edit + explicit trust toggle while test is in flight.
    orch.mcpUpsert({ id: created.id, name: 'RaceMcpRenamed', scope: 'global', transport: httpTransport('http://127.0.0.1:59992/mcp', 'tok-B') });
    orch.store.db.run('UPDATE mcp_servers SET enabled = 1, trusted = 1 WHERE id = ?', created.id);
    d1.resolve({ ok: false, tools: [], error: `Upstream rejected token ${SECRET_MCP}`, durationMs: 10 });
    await testP1;

    const afterEdit = orch.store.getMcpServer(created.id)!;
    expect(afterEdit.name).toBe('RaceMcpRenamed');
    expect(afterEdit.transport).toMatchObject({ url: 'http://127.0.0.1:59992/mcp' });
    expect(afterEdit.enabled).toBe(true);
    expect(afterEdit.trusted).toBe(true);
    expect(afterEdit.tools.map((t) => t.name)).not.toContain('stale_tool');

    // Enable/trust state set AFTER test start must survive even when transport unchanged.
    orch.store.db.run("UPDATE mcp_servers SET last_status = 'ok' WHERE id = ?", created.id);
    const dEnable = deferredResult();
    const testPEnable = orch.mcpTest({ mcpId: created.id }, () => dEnable.promise);
    orch.mcpSetEnabled({ mcpId: created.id, enabled: false, trustConfirmed: false });
    dEnable.resolve({ ok: true, tools: [{ name: 'new_tool', description: '', inputSchema: {} }], error: null, durationMs: 12 });
    await testPEnable;
    const afterToggle = orch.store.getMcpServer(created.id)!;
    expect(afterToggle.enabled).toBe(false);
    expect(afterToggle.trusted).toBe(true); // mcpSetEnabled({enabled:false}) preserves existing trust flag; mcpTest must not revert it
    expect(afterToggle.lastStatus).toBe('ok'); // status field from matching-revision test applied

    // Out-of-order concurrent tests: test B resolves first, test A resolves last -> test A dropped.
    const dA = deferredResult();
    const dB = deferredResult();
    const testA = orch.mcpTest({ mcpId: created.id }, () => dA.promise);
    const testB = orch.mcpTest({ mcpId: created.id }, () => dB.promise);
    dB.resolve({ ok: true, tools: [{ name: 'tool_from_newer_test', description: '', inputSchema: {} }], error: null, durationMs: 5 });
    await testB;
    dA.resolve({ ok: false, tools: [], error: 'stale failure from older test', durationMs: 50 });
    await testA.catch(() => undefined);
    const afterTwo = orch.store.getMcpServer(created.id)!;
    const audits = orch.store.listAudit({ limit: 50 }).map((a) => JSON.stringify(a)).join('\n');
    expect(audits).not.toContain(SECRET_MCP);
    expect(JSON.stringify(afterTwo)).not.toContain(SECRET_MCP);
    expect(afterTwo.lastStatus).toBe('ok');
    expect(afterTwo.lastError ?? '').not.toContain('stale failure');
    expect(afterTwo.tools.map((t) => t.name)).toEqual(['tool_from_newer_test']);

    // Deletion during test never resurrects the MCP row.
    const delDefer = deferredResult();
    const testDel = orch.mcpTest({ mcpId: created.id }, () => delDefer.promise);
    orch.mcpDelete({ mcpId: created.id });
    delDefer.resolve({ ok: true, tools: [], error: null, durationMs: 3 });
    const delOutcome = await testDel.then((v) => ({ v }), () => null);
    void delOutcome;
    expect(orch.store.getMcpServer(created.id)).toBeNull();
  });

  it('testMcpConnection closes stdio child process and HTTP stream on timeout', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p11-mcp-timeout-'));
    const pidFile = path.join(dir, 'child.pid');
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const script = path.join(dir, 'slow-mcp.cjs');
    fs.writeFileSync(script, `
      require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
      process.stdin.resume();
      setInterval(() => {}, 1000);
    `);

    const res = await testMcpConnection({ type: 'stdio', command: process.execPath, args: [script], env: {} }, 400);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/timed out/i);
    const childPid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(childPid).toBeGreaterThan(0);
    let exited = false;
    for (let i = 0; i < 30; i++) {
      try { process.kill(childPid, 0); } catch { exited = true; break; }
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(exited).toBe(true);

    // HTTP MCP server that accepts request bodies but never replies to initialize -> client closes socket on timeout.
    let socketClosed = false;
    const httpServer = http.createServer((req) => {
      req.resume();
      req.on('close', () => { socketClosed = true; });
      // Intentionally never respond.
    });
    httpServer.listen(0, '127.0.0.1');
    await new Promise<void>((r) => httpServer.once('listening', () => r()));
    cleanups.push(() => new Promise<void>((r) => httpServer.close(() => r())));
    const port = (httpServer.address() as AddressInfo).port;

    const httpRes = await testMcpConnection({ type: 'http', url: `http://127.0.0.1:${port}/mcp`, headers: {} }, 400);
    expect(httpRes.ok).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(socketClosed).toBe(true);
  });
});

describe('Phase 11 — quota refresh races', () => {
  it('older quota refresh resolving after newer one is dropped; deletion/credential rotation isCurrent guard prevents stale write; transient error keeps last valid snapshot', async () => {
    const appDb = new AppDatabase(':memory:');
    cleanups.push(() => appDb.close());
    const svc = new InsightsService(appDb.db);

    let alive = true;
    let keyRevision = 'key-rev-1';
    const makeFetch = (remaining: number, delayKey?: string) => {
      return (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
        void delayKey;
        return new Response(JSON.stringify({ data: { limit: 100, limit_remaining: remaining, usage: 100 - remaining, is_free_tier: false } }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }) as unknown as typeof fetch;
    };
    void keyRevision;

    // Use deferred fetch functions for out-of-order completion.
    let resolveA!: (r: Response) => void;
    let resolveB!: (r: Response) => void;
    const fetchA = (() => new Promise<Response>((r) => { resolveA = r; })) as unknown as typeof fetch;
    const fetchB = (() => new Promise<Response>((r) => { resolveB = r; })) as unknown as typeof fetch;

    const base = { connectionId: 'conn-q', providerId: 'openrouter', apiKey: 'key-1', isCurrent: () => alive };
    const pA = svc.refreshAccountQuota({ ...base, fetchFn: fetchA });
    const pB = svc.refreshAccountQuota({ ...base, fetchFn: fetchB });
    resolveB(new Response(JSON.stringify({ data: { limit: 100, limit_remaining: 77, usage: 23 } }), { status: 200 }));
    await pB;
    resolveA(new Response(JSON.stringify({ data: { limit: 100, limit_remaining: 11, usage: 89 } }), { status: 200 }));
    await pA;

    const row = appDb.db.prepare('SELECT snapshot_json, last_error FROM account_quota_snapshots WHERE connection_id = ?').get('conn-q') as { snapshot_json: string; last_error: string | null };
    const snap = JSON.parse(row.snapshot_json) as { remainingCredits: number | null };
    expect(snap.remainingCredits).toBe(77);
    expect(row.last_error).toBeNull();

    // Transient failure after valid snapshot preserves windows/remainingCredits and marks stale error.
    const failRes = await svc.refreshAccountQuota({
      ...base,
      fetchFn: (async () => new Response('bad gateway', { status: 502 })) as unknown as typeof fetch,
    });
    expect(failRes.error).toBeTruthy();
    const rowAfterErr = appDb.db.prepare('SELECT snapshot_json, last_error FROM account_quota_snapshots WHERE connection_id = ?').get('conn-q') as { snapshot_json: string; last_error: string | null };
    expect((JSON.parse(rowAfterErr.snapshot_json) as { remainingCredits: number | null }).remainingCredits).toBe(77);
    expect(rowAfterErr.last_error).toBeTruthy();

    // Connection deleted / credentials rotated during fetch -> result never overwrites snapshot.
    const slowFetch = (() => new Promise<Response>((r) => {
      alive = false; // simulate deletion happening while request is in flight
      setTimeout(() => r(new Response(JSON.stringify({ data: { limit: 100, limit_remaining: 3 } }), { status: 200 })), 5);
    })) as unknown as typeof fetch;
    await svc.refreshAccountQuota({ ...base, fetchFn: slowFetch });
    const rowAfterDelete = appDb.db.prepare('SELECT snapshot_json, last_error FROM account_quota_snapshots WHERE connection_id = ?').get('conn-q') as { snapshot_json: string; last_error: string | null };
    expect((JSON.parse(rowAfterDelete.snapshot_json) as { remainingCredits: number | null }).remainingCredits).toBe(77);
    void makeFetch;
  });

  it('returns supported:false truthfully for providers without official quota API without fabricating windows', async () => {
    const appDb = new AppDatabase(':memory:');
    cleanups.push(() => appDb.close());
    const svc = new InsightsService(appDb.db);
    const res = await svc.refreshAccountQuota({ connectionId: 'conn-noq', providerId: 'openai', apiKey: 'testkey-FAKE-X' });
    expect(res.supported).toBe(false);
    expect(res.windows).toEqual([]);
    expect(res.error).toBeNull();
  });
});