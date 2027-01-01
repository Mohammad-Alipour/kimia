import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveEvidencePaths, summarizeLatencySamples } from './fixture-evidence-lib.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const electronBin = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const defaultFakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');
const enginePath = path.resolve(process.env.KIMIA_PERF_ENGINE_PATH || defaultFakeCli);
const promptTimeoutMs = Math.max(200, Number(process.env.KIMIA_PERF_PROMPT_TIMEOUT_MS || 10_000));
const warmupCount = Math.max(0, Number(process.env.KIMIA_PERF_WARMUP_COUNT ?? 2));
const sampleCount = Math.max(1, Number(process.env.KIMIA_PERF_SAMPLE_COUNT || 12));
const reviewedEvidence = process.argv.includes('--reviewed-evidence') || process.env.KIMIA_PERF_REVIEWED_EVIDENCE === '1';
const outArg = process.argv.find((a) => a.startsWith('--out-dir='))?.slice('--out-dir='.length) || process.env.KIMIA_PERF_OUT_DIR || null;
const tempOut = !reviewedEvidence && !outArg ? fs.mkdtempSync(path.join(os.tmpdir(), 'kb-perf-out-')) : null;
const outPaths = resolveEvidencePaths({ root, reviewedEvidence, outputDir: outArg, tempDir: tempOut });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-perf-data-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-perf-ws-'));
const dbFilePath = path.join(dataDir, 'kimi-bot.sqlite');
let app = null;
let page = null;

const invoke = (method, payload = {}) => page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);

function processTreeSample() {
  const rootPid = app.process().pid;
  const out = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
  const byPid = new Map();
  const childrenOf = new Map();
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const rssKb = Number(m[3]);
    byPid.set(pid, rssKb);
    if (!childrenOf.has(ppid)) childrenOf.set(ppid, []);
    childrenOf.get(ppid).push(pid);
  }
  if (!byPid.has(rootPid)) return { processTreeFound: false, processCount: 0, totalRssMb: null };
  const seen = new Set([rootPid]);
  const queue = [rootPid];
  while (queue.length) {
    const cur = queue.shift();
    for (const childPid of childrenOf.get(cur) || []) {
      if (!seen.has(childPid)) { seen.add(childPid); queue.push(childPid); }
    }
  }
  let totalKb = 0;
  for (const pid of seen) totalKb += byPid.get(pid) || 0;
  return { processTreeFound: true, processCount: seen.size, totalRssMb: Math.round((totalKb / 1024) * 10) / 10 };
}

async function observedSessionCountFor(conversationIds) {
  return app.evaluate((_electronModules, [dbPath, ids]) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare("SELECT DISTINCT conversation_id FROM engine_sessions WHERE state != 'disconnected'").all();
      const liveIds = new Set(rows.map((r) => String(r.conversation_id)));
      return ids.filter((id) => liveIds.has(id)).length;
    } finally {
      db.close();
    }
  }, [dbFilePath, conversationIds]);
}

async function sendAndVerifyExactReply(convId, text) {
  const expectedText = `Fixture reply: ${text}`;
  const start = performance.now();
  await page.evaluate(([cid, t]) => window.kimiBot.invoke('conversationSend', {
    conversationId: cid, text: t, mentions: [], clientRequestId: t, attachmentIds: [], asTask: false,
  }), [convId, text]);
  while (performance.now() - start <= promptTimeoutMs) {
    const found = await page.evaluate(([cid, expected]) => window.kimiBot.invoke('messagesGet', { conversationId: cid, limit: 50 }).then(
      (msgs) => msgs.some((m) => m.senderType === 'agent' && String(m.content).trim() === expected),
    ), [convId, expectedText]);
    if (found) return { ok: true, durationMs: Math.round((performance.now() - start) * 10) / 10, expectedText };
    await page.waitForTimeout(25);
  }
  return { ok: false, durationMs: Math.round((performance.now() - start) * 10) / 10, expectedText };
}

async function waitZeroActiveRuns() {
  const start = performance.now();
  while (performance.now() - start < 10_000) {
    const st = await invoke('appGetState');
    if (st.activeRuns === 0) return true;
    await page.waitForTimeout(50);
  }
  return false;
}

const runToken = crypto.randomBytes(3).toString('hex');
const failures = [];
const timeouts = [];
let latencies = [];
const report = {
  status: 'FAIL',
  ok: false,
  measuredAt: new Date().toISOString(),
  evidence: {
    fixture: { measured: false, kind: 'fixture ACP subprocess + unpackaged Electron + synthetic temp SQLite/workspace' },
    liveProvider: { measured: false, note: 'Not measured: perf:baseline never calls live model providers. Live GUI checks are separate approved evidence.' },
    packaged: { measured: false, note: 'Not measured: perf:baseline launches Electron against repo dist/ build, not a packaged or installed DMG app.' },
  },
  fixture: {
    kind: enginePath === defaultFakeCli ? 'fake-kimi-cli-acp (default fixture)' : 'custom KIMIA_PERF_ENGINE_PATH override fixture',
    relativePath: path.relative(root, enginePath).startsWith('..') ? 'custom-temp-fixture-script' : path.relative(root, enginePath),
    sha256: fs.existsSync(enginePath) ? crypto.createHash('sha256').update(fs.readFileSync(enginePath)).digest('hex') : null,
    promptTimeoutMs,
  },
  method: {
    clock: 'performance.now() monotonic',
    warmupCount,
    sampleCount,
    promptMatch: 'exact trimmed assistant message content equality (never substring across indices)',
    percentileMethod: 'nearest-rank: sorted_ascending[ceil(p * n) - 1]',
    memoryAttribution: 'live PID tree rooted at this Electron app main PID via ps pid/ppid/rss (no command strings or path matching)',
  },
  memory: {},
  fixturePromptToPersistedMs: summarizeLatencySamples([], sampleCount),
};

let exitOk = false;
try {
  const launchStart = performance.now();
  app = await electron.launch({
    executablePath: electronBin,
    args: [root],
    env: {
      ...process.env,
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_KIMI_PATH: enginePath,
      KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
      KIMI_BOT_NO_LIVE_PROVIDER: '1',
    },
    timeout: 30000,
  });
  page = await app.firstWindow({ timeout: 20000 });
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
  report.coldStartMs = Math.round(performance.now() - launchStart);
  report.machine = {
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: os.cpus()[0]?.model ?? 'unknown',
    nodeVersion: process.version,
    electronVersion: await app.evaluate(() => process.versions.electron),
  };
  report.evidence.fixture.measured = true;

  const probeStart = performance.now();
  let engineReady = false;
  while (performance.now() - probeStart < 15_000) {
    const st = await invoke('engineGetStatus');
    if (st.authState === 'authenticated' && st.path) { engineReady = true; break; }
    await page.waitForTimeout(200);
  }
  if (!engineReady) {
    failures.push({ stage: 'engine-probe', reason: 'Fixture engine did not report authenticated before timeout' });
  } else {
    const project = await page.evaluate(async (w) => window.kimiBot.invoke('projectCreate', { path: w }), ws);
    const agent = await page.evaluate(async (pid) => window.kimiBot.invoke('agentCreate', { projectId: pid, name: 'PerfMain', role: 'backend', instructions: '' }), project.id);
    const convs = [];
    for (let k = 0; k < 5; k++) {
      const c = await page.evaluate(async ([pid, aid, idx]) => window.kimiBot.invoke('conversationCreate', {
        projectId: pid, kind: 'direct', agentIds: [aid], title: `Perf Conv ${idx + 1}`,
      }), [project.id, agent.id, k]);
      convs.push(c.id);
    }

    const idleTree = processTreeSample();
    const idleSessions = await observedSessionCountFor(convs);
    report.memory.idle = { expectedSessions: 0, observedSessions: idleSessions, ...idleTree };

    // Warmup prompts verified but excluded from latency samples.
    report.warmupMs = [];
    let warmupOk = true;
    for (let w = 0; w < warmupCount; w++) {
      const text = `warmup-${w}-${runToken}`;
      const r = await sendAndVerifyExactReply(convs[0], text);
      if (!r.ok) {
        warmupOk = false;
        timeouts.push({ kind: 'timeout', stage: 'warmup', index: w, expectedText: r.expectedText, timeoutMs: promptTimeoutMs });
        failures.push({ stage: 'warmup', index: w, reason: 'Expected warmup reply not persisted before deadline' });
        break;
      }
      report.warmupMs.push(r.durationMs);
    }

    // Verified live session scaling: only publish a named session sample when expected replies,
    // zero active runs and observed non-disconnected engine_sessions counts match the label.
    if (warmupOk) {
      for (const target of [1, 3, 5]) {
        const startIdx = target === 1 ? 0 : target === 3 ? 1 : 3;
        for (let k = startIdx; k < target; k++) {
          const text = `sess-${target}-${k}-${runToken}`;
          const r = await sendAndVerifyExactReply(convs[k], text);
          if (!r.ok) {
            timeouts.push({ kind: 'timeout', stage: 'session-activation', index: k, targetSessions: target, expectedText: r.expectedText, timeoutMs: promptTimeoutMs });
            failures.push({ stage: 'session-activation', targetSessions: target, index: k, reason: 'Session activation reply missing before deadline' });
            break;
          }
        }
        const idleReached = await waitZeroActiveRuns();
        const targetConvIds = convs.slice(0, target);
        const observedSessions = await observedSessionCountFor(targetConvIds);
        const tree = processTreeSample();
        const sampleOk = failures.length === 0 && idleReached && observedSessions === target && tree.processTreeFound;
        if (sampleOk) {
          report.memory[`sessions_${target}`] = {
            expectedSessions: target,
            observedSessions,
            activeRunsZero: true,
            ...tree,
          };
        } else {
          failures.push({ stage: 'session-verification', expectedSessions: target, observedSessions, idleReached, processTreeFound: tree.processTreeFound });
          break;
        }
      }
    }

    // Repeated measured latency samples (only on all-pass warmup/session checks; fail-fast on timeout).
    latencies = [];
    if (failures.length === 0) {
      for (let i = 0; i < sampleCount; i++) {
        const text = `perf-${i}-${runToken}`;
        const r = await sendAndVerifyExactReply(convs[0], text);
        if (!r.ok) {
          timeouts.push({ kind: 'timeout', stage: 'measured-sample', index: i, expectedText: r.expectedText, timeoutMs: promptTimeoutMs });
          failures.push({ stage: 'measured-sample', index: i, reason: 'Expected reply not persisted before deadline; aborted remaining samples' });
          break;
        }
        latencies.push(r.durationMs);
      }
    }
    report.fixturePromptToPersistedMs = summarizeLatencySamples(latencies, sampleCount);
  }

  exitOk = failures.length === 0 && report.fixturePromptToPersistedMs.ok && Boolean(report.memory.sessions_1 && report.memory.sessions_3 && report.memory.sessions_5);
  report.ok = exitOk;
  report.status = exitOk ? 'PASS' : 'FAIL';
  report.failures = failures;
  report.timeouts = timeouts;
} catch (err) {
  failures.push({ stage: 'fatal', reason: String(err?.message || err).slice(0, 300) });
  report.ok = false;
  report.status = 'FAIL';
  report.failures = failures;
  report.timeouts = timeouts;
  report.fixturePromptToPersistedMs = summarizeLatencySamples([], sampleCount);
} finally {
  try { if (app) await Promise.race([app.close(), new Promise((r) => setTimeout(r, 10000))]); } catch { /* ignore */ }
  try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
  try { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 3 }); } catch { /* ignore */ }
  fs.mkdirSync(path.dirname(outPaths.perfPath), { recursive: true });
  fs.writeFileSync(outPaths.perfPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

process.exit(exitOk ? 0 : 1);
