import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const scriptRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const targetRoot = path.resolve(process.env.KB_VERIFY_ROOT || scriptRoot);
const requireFromTarget = createRequire(path.join(targetRoot, 'package.json'));
const esbuild = requireFromTarget('esbuild');
const { _electron: electron } = requireFromTarget('playwright-core');

const electronBin = path.join(targetRoot, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const fakeCli = path.join(targetRoot, 'test/helpers/fake-kimi-cli.mjs');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p08-verify-'));
const targetPkgVersion = JSON.parse(fs.readFileSync(path.join(targetRoot, 'package.json'), 'utf8')).version;
const wrapperDir = path.join(work, 'wrapper-app');
fs.mkdirSync(wrapperDir, { recursive: true });
fs.writeFileSync(path.join(wrapperDir, 'package.json'), JSON.stringify({ name: 'kb-wrapper-measure', version: targetPkgVersion, private: true, type: 'module', main: 'wrapper.mjs' }), 'utf8');
fs.writeFileSync(path.join(wrapperDir, 'wrapper.mjs'), `import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { ipcMain } from 'electron';
globalThis.__ipcByMethod = {};
globalThis.__ipcTotal = 0;
const origHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => origHandle(channel, async (event, ...args) => {
  if (channel === 'kb:invoke') {
    globalThis.__ipcTotal++;
    const m = typeof args[0] === 'string' ? args[0] : 'unknown';
    globalThis.__ipcByMethod[m] = (globalThis.__ipcByMethod[m] || 0) + 1;
  }
  return listener(event, ...args);
});
const targetMain = path.resolve(${JSON.stringify(targetRoot)}, 'dist/main/index.mjs');
await import(pathToFileURL(targetMain).href);
`, 'utf8');

// Bundle a typed seeder using targetRoot's store code so it uses real repository methods.
const seedBundle = path.join(work, 'seed.mjs');
await esbuild.build({
  stdin: {
    resolveDir: targetRoot,
    loader: 'ts',
    contents: `
      import fs from 'node:fs';
      import path from 'node:path';
      import crypto from 'node:crypto';
      import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
      import { ProjectPolicySchema } from '@kimi-bot/protocol';
      const dataDir = process.argv[2];
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const db = new AppDatabase(path.join(dataDir, 'kimi-bot.sqlite'));
      const store = new RepositoryStore(db);
      const mkProj = (name, numAgents, numConvs) => {
        const p = store.createProject({ name, policy: ProjectPolicySchema.parse({}) });
        const ags = [];
        for (let i = 0; i < numAgents; i++) {
          ags.push(store.createAgent({
            projectId: p.id, name: name + '_Agent_' + i, role: 'general', avatarSeed: 'x', instructions: '', modelPref: null, thinkingPref: null, modePref: null,
            scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 4 },
            toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
          }));
        }
        let targetConvId = null;
        const targetAgent = ags[numAgents - 1]; // outside first 5 group members
        targetConvId = store.createConversation({ projectId: p.id, kind: 'direct', title: name + '_TargetChat', agentIds: [targetAgent.id] }).id;
        const fillerConvs = [];
        for (let c = 0; c < numConvs; c++) {
          const ids = ags.slice(0, Math.min(5, numAgents - 1)).map((a) => a.id);
          const cv = store.createConversation({ projectId: p.id, kind: c % 7 === 0 ? 'group' : 'direct', title: name + '_Chat_' + String(c).padStart(4, '0'), agentIds: ids }).id;
          fillerConvs.push(cv);
        }
        const msgInsert = db.db.prepare('INSERT INTO messages (id, conversation_id, sender_type, sender_id, agent_name, content, kind, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)');
        for (const cid of [...fillerConvs, targetConvId]) {
          const now = new Date().toISOString();
          msgInsert.run(crypto.randomUUID(), cid, 'user', 'u1', null, 'First preview message for chat', 'text', now, now);
          msgInsert.run(crypto.randomUUID(), cid, 'agent', 'a1', 'Bot', 'Second preview reply 🌟', 'text', now, now);
        }
        return { pid: p.id, name, targetAgentId: targetAgent.id, targetAgentName: targetAgent.name, targetConvId, fillerConvIds: fillerConvs };
      };
      const small = mkProj('SmallScale', 50, 100);
      const large = mkProj('LargeScale', 100, 1000);
      // 560 pending approvals on LargeScale: seq 0 is OLDEST on target agent's chat (beyond first 500 in created_at DESC), 559 on filler chats.
      const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
      let seq = 0;
      db.tx(() => {
        for (let i = 0; i < 560; i++) {
          const cid = i === 0 ? large.targetConvId : large.fillerConvIds[i % large.fillerConvIds.length];
          const id = 'ap-seed-' + i + '-' + crypto.randomBytes(3).toString('hex');
          store.insertApproval({
            id, projectId: large.pid, conversationId: cid, taskId: null, runId: null, engineSessionKey: 'eng',
            kind: 'permission', toolTitle: 't', toolKind: null, actionClass: 'shell_execute', description: 'd', command: null,
            locations: [], argumentsSummary: '{}', rawInput: null, options: [], questions: null, scope: 's', digest: 'dg-' + id,
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          });
          db.run('UPDATE approvals SET created_at = ? WHERE id = ?', new Date(baseMs + seq * 1000).toISOString(), id);
          seq++;
        }
      });
      // Set active project initially to SmallScale via settings? Frontend chooses first project list order (created_at DESC -> LargeScale first). Both projects valid.
      db.close();
      fs.writeFileSync(path.join(dataDir, 'seed-meta.json'), JSON.stringify({ small, large }));
      console.log('SEEDED_OK');
    `,
  },
  outfile: seedBundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'silent',
});

const results = [];
const record = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
};
const assert = (c, m) => { if (!c) throw new Error(m || 'assert failed'); };

async function runProfile(label) {
  const dataDir = path.join(work, `data-${label}`);
  execFileSync(process.execPath, [seedBundle, dataDir], { cwd: targetRoot, encoding: 'utf8' });
  const meta = JSON.parse(fs.readFileSync(path.join(dataDir, 'seed-meta.json'), 'utf8'));
  const wsDir = path.join(work, `ws-${label}`);
  fs.mkdirSync(wsDir, { recursive: true });

  const app = await electron.launch({
    executablePath: electronBin,
    args: [wrapperDir],
    env: {
      ...process.env,
      KIMI_BOT_DATA_DIR: dataDir,
      KIMI_BOT_KIMI_PATH: fakeCli,
      KIMI_BOT_SPEECH_HELPER_PATH: path.join(targetRoot, 'test/helpers/fake-speech-helper.mjs'),
      KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
      KIMI_BOT_NO_LIVE_PROVIDER: '1',
      KIMI_BOT_DISABLE_AUTO_UPDATE_TIMER: '1',
    },
    timeout: 30000,
  });
  try {
    const page = await app.firstWindow({ timeout: 25000 });
    await page.waitForSelector('[data-testid="app-shell"]', { timeout: 25000 });
    await page.waitForTimeout(500);

    const sanityTotal = await app.evaluate(() => globalThis.__ipcTotal || 0);
    // Counter starts at 0 after initial page load settle; perform 1 explicit invoke to verify count tracking.
    await app.evaluate(() => { globalThis.__ipcTotal = 0; globalThis.__ipcByMethod = {}; });
    await page.evaluate(() => window.kimiBot.invoke('settingsGet'));
    const afterOne = await app.evaluate(() => globalThis.__ipcTotal);
    assert(afterOne === 1, `IPC counter sanity expected 0 then 1, got ${sanityTotal} then ${afterOne}`);

    // Measure boot IPC counts separately on SmallScale (100 chats) and LargeScale (1000 chats) profiles via persisted selection.
    async function measureBootForProject(pid) {
      await page.evaluate((id) => localStorage.setItem('kb.activeProjectId', id), pid);
      const samples = [];
      for (let i = 0; i < 3; i++) {
        await app.evaluate(() => { globalThis.__ipcTotal = 0; globalThis.__ipcByMethod = {}; });
        await page.reload({ timeout: 25000 });
        await page.waitForSelector('[data-testid="app-shell"]', { timeout: 25000 });
        await page.waitForFunction(() => !document.querySelector('.kb-boot-screen'), null, { timeout: 20000 });
        await page.waitForTimeout(700);
        samples.push(await app.evaluate(() => ({ total: globalThis.__ipcTotal, byMethod: globalThis.__ipcByMethod })));
      }
      return samples;
    }
    const bootSmall = await measureBootForProject(meta.small.pid);
    const bootLarge = await measureBootForProject(meta.large.pid);
    const bootTotals = { small: bootSmall.map((b) => b.total), large: bootLarge.map((b) => b.total) };
    const bootByMethod = bootLarge[2].byMethod;
    // Switch to LargeScale via real UI and measure IPC + switch wall durations over 5 alternating switches.
    async function switchTo(pid, waitAgentId) {
      await page.click('[data-testid="account-menu-btn"]');
      await page.click('[data-testid="switch-workspace-menu-item"]');
      const opt = page.locator(`[data-testid="workspace-option"][data-project-id="${pid}"]`);
      if (!(await opt.isVisible().catch(() => false))) {
        await page.keyboard.press('Escape');
        return false; // same project already selected or menu item not present
      }
      await app.evaluate(() => { globalThis.__ipcTotal = 0; globalThis.__ipcByMethod = {}; });
      const t0 = performance.now();
      await opt.click();
      await page.waitForSelector(`[data-testid="roster-entry"][data-agent-id="${waitAgentId}"]`, { timeout: 20000 });
      await page.waitForTimeout(60);
      const ms = performance.now() - t0;
      const counts = await app.evaluate(() => ({ total: globalThis.__ipcTotal, byMethod: globalThis.__ipcByMethod }));
      return { ms, ...counts };
    }

    const switches = [];
    for (let i = 0; i < 6; i++) {
      const r1 = await switchTo(meta.large.pid, meta.large.targetAgentId);
      if (r1 !== false) switches.push(r1);
      const r2 = await switchTo(meta.small.pid, meta.small.targetAgentId);
      if (r2 !== false) switches.push(r2);
    }
    const pctl = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] * 10) / 10 : null; };
    const times = switches.map((s) => s.ms).filter(Boolean);

    // Ensure LargeScale active for badge, Quick Switch and Tray verification.
    await switchTo(meta.large.pid, meta.large.targetAgentId);
    const invoke = (m, p = {}) => page.evaluate(([mm, pp]) => window.kimiBot.invoke(mm, pp), [m, p]);
    const agentsLarge = await invoke('agentsList', { projectId: meta.large.pid });
    const targetAgent = agentsLarge.find((a) => a.id === meta.large.targetAgentId);
    assert(targetAgent, 'target agent present in agentsList snapshot');

    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="quick-switch-input"]', { timeout: 8000 });
    await page.fill('[data-testid="quick-switch-input"]', meta.large.targetAgentName);
    await page.waitForTimeout(250);
    const qsText = await page.locator('.quick-switch-list').innerText();
    await page.keyboard.press('Escape');

    await invoke('settingsUpdate', { patch: { trayEnabled: true } });
    await page.waitForTimeout(800);
    const tray = await invoke('trayStatus');
    const appSt = await invoke('appGetState');
    const secSt = await invoke('securityGetState');
    const labels = tray.itemLabels || [];
    const rdb = new DatabaseSync(path.join(dataDir, 'kimi-bot.sqlite'), { readOnly: true });
    const realSqlCount = Number(rdb.prepare("SELECT COUNT(*) AS c FROM approvals WHERE status = 'pending'").get().c);
    rdb.close();
    const hasPendLabel = labels.some((l) => l.startsWith('Pending Approvals ('));

    return {
      bootTotals,
      bootByMethod,
      switchP50: pctl(times, 0.5),
      switchP95: pctl(times, 0.95),
      switchIpcTotalP50: pctl(switches.map((s) => s.total || 0), 0.5),
      switchByMethodSample: switches.at(-1) || null,
      targetStatus: targetAgent?.status,
      quickSwitchContainsTarget: qsText.includes(meta.large.targetAgentName),
      trayHasPendLabel: hasPendLabel,
      trayPendLabelMatches580: labels.includes(`Pending Approvals (${realSqlCount})`),
      realSqlPendingCount: realSqlCount,
      appPending: appSt.pendingApprovals,
      secPending: secSt.pendingApprovals,
    };
  } finally {
    try { await Promise.race([app.close(), new Promise((r) => setTimeout(r, 8000))]); } catch { /* ignore */ }
    try { app.process().kill('SIGKILL'); } catch { /* ignore */ }
  }
}

try {
  const res = await runProfile(process.env.KB_VERIFY_LABEL || 'run');
  record('IPC counter sanity and real Electron read-path run completed', true);
  record('Agent badge truthful with oldest pending approval beyond 500 window', res.targetStatus === 'needs_you', `targetStatus=${res.targetStatus}`);
  record('Quick Switch lists target agent from same project snapshot', res.quickSwitchContainsTarget === true, String(res.quickSwitchContainsTarget));
  record('Tray, appGetState and securityGetState agree on uncapped pending approvals', res.realSqlPendingCount > 200 && res.appPending === res.realSqlPendingCount && res.secPending === res.realSqlPendingCount && res.trayPendLabelMatches580, JSON.stringify({ realSqlCount: res.realSqlPendingCount, appPending: res.appPending, secPending: res.secPending, labelsMatch: res.trayPendLabelMatches580 }));
  console.log(`RESULT_JSON:${JSON.stringify(res)}`);
} catch (err) {
  record('Workspace read-path verification failed', false, String(err?.stack || err).slice(0, 600));
}
fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
const failed = results.filter((r) => !r.ok).length;
console.log(`WORKSPACE_READ_SUMMARY: PASS=${results.length - failed} FAIL=${failed}`);
process.exit(failed > 0 ? 1 : 0);
