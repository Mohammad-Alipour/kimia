import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const electronBin = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const fakeCli = path.join(root, 'test/helpers/fake-kimi-cli.mjs');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-perf-data-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-perf-ws-'));

const t0 = Date.now();
const app = await electron.launch({
  executablePath: electronBin,
  args: [root],
  env: {
    ...process.env,
    KIMI_BOT_DATA_DIR: dataDir,
    KIMI_BOT_KIMI_PATH: fakeCli,
    KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
  },
  timeout: 30000,
});
const page = await app.firstWindow({ timeout: 20000 });
await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
const coldStartMs = Date.now() - t0;

function rssMb() {
  const out = execFileSync('/bin/ps', ['-axo', 'rss=,command='], { encoding: 'utf8' });
  let totalKb = 0;
  let procs = 0;
  for (const line of out.split('\n')) {
    if (!line.includes(root + '/node_modules/electron')) continue;
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!m) continue;
    totalKb += Number(m[1]);
    procs++;
  }
  return { totalRssMb: Math.round((totalKb / 1024) * 10) / 10, electronProcesses: procs };
}

const report = {
  measuredAt: new Date().toISOString(),
  machine: execFileSync('uname', ['-m'], { encoding: 'utf8' }).trim() + ' ' + (os.cpus()[0]?.model ?? ''),
  mode: 'Fixture ACP engine (local deterministic subprocess, zero model API calls); real Electron processes and SQLite persistence. Live single-session real Kimi GUI latency is recorded separately in live-gui-evidence.json.',
  coldStartMs,
};

report.memory = { idle: rssMb() };

const project = await page.evaluate(async (w) => window.kimiBot.invoke('projectCreate', { path: w }), ws);
const agent = await page.evaluate(async (pid) => window.kimiBot.invoke('agentCreate', { projectId: pid, name: 'PerfMain', role: 'backend', instructions: '' }), project.id);
const conv = await page.evaluate(async ([pid, aid]) => window.kimiBot.invoke('conversationCreate', { projectId: pid, kind: 'direct', agentIds: [aid] }), [project.id, agent.id]);

const latencies = [];
for (let i = 0; i < 12; i++) {
  const start = Date.now();
  await page.evaluate(([cid, n]) => window.kimiBot.invoke('conversationSend', { conversationId: cid, text: `perf-${n}`, mentions: [], clientRequestId: `perf-${n}`, attachmentIds: [], asTask: false }), [conv.id, i]);
  for (let j = 0; j < 200; j++) {
    const found = await page.evaluate(([cid, n]) => window.kimiBot.invoke('messagesGet', { conversationId: cid, limit: 50 }).then((msgs) => msgs.some((m) => m.senderType === 'agent' && m.content.includes(`Fixture reply: perf-${n}`))), [conv.id, i]);
    if (found) break;
    await page.waitForTimeout(20);
  }
  latencies.push(Date.now() - start);
}
latencies.sort((a, b) => a - b);
report.fixturePromptToPersistedMs = { p50: latencies[Math.floor(latencies.length * 0.5)], p95: latencies[Math.floor(latencies.length * 0.95)], samples: latencies };

// Open additional live engine sessions (fake subprocess sessions) up to 3 then 5
const keepConvIds = [conv.id];
for (let i = 1; i < 4; i++) {
  const a = await page.evaluate(async ([pid, idx]) => window.kimiBot.invoke('agentCreate', { projectId: pid, name: `Perf${idx}`, role: 'general', instructions: '' }), [project.id, i]);
  const c = await page.evaluate(async ([pid, aid, idx]) => window.kimiBot.invoke('conversationCreate', { projectId: pid, kind: 'direct', agentIds: [aid], title: `Perf ${idx}` }), [project.id, a.id, i]);
  await page.evaluate(async (cid) => window.kimiBot.invoke('conversationSend', { conversationId: cid, text: 'hello', mentions: [], clientRequestId: `init-${cid}`, attachmentIds: [], asTask: false }), c.id);
  keepConvIds.push(c.id);
  await page.waitForTimeout(600);
  if (i === 1) report.memory.threeSessionsApprox = rssMb();
}
await page.waitForTimeout(1000);
report.memory.fourSessions = rssMb();
// Fifth session via runtime engine_sessions in another task
await page.evaluate(async ([pid, aid]) => {
  await window.kimiBot.invoke('taskCreate', { projectId: pid, agentId: aid, brief: 'fifth session task', priority: 50, repoId: null, dependsOnIds: [], useWorktree: false });
}, [project.id, agent.id]);
await page.waitForTimeout(1500);
report.memory.fiveSessionsOrActive = rssMb();
report.note = 'Fixture turns are short text replies (no tools). Numbers are local fixture baselines, not LLM latency guarantees.';

fs.writeFileSync(path.join(root, 'docs/validation/perf-baseline.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await app.close();
process.exit(0);
