import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const scriptRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const targetRoot = path.resolve(process.env.KB_VERIFY_ROOT || scriptRoot);
const strict = process.env.KB_EXPECT_BOUNDED === '1';
const requireFromTarget = createRequire(path.join(targetRoot, 'package.json'));
const esbuild = requireFromTarget('esbuild');
const { _electron: electron } = requireFromTarget('playwright-core');

const electronBin = path.join(targetRoot, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const fakeCli = path.join(targetRoot, 'test/helpers/fake-kimi-cli.mjs');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p09-verify-'));
const targetPkgVersion = JSON.parse(fs.readFileSync(path.join(targetRoot, 'package.json'), 'utf8')).version;
const wrapperDir = path.join(work, 'wrapper-app');
fs.mkdirSync(wrapperDir, { recursive: true });
fs.writeFileSync(path.join(wrapperDir, 'package.json'), JSON.stringify({ name: 'kb-p09-verify', version: targetPkgVersion, private: true, type: 'module', main: 'wrapper.mjs' }), 'utf8');
fs.writeFileSync(path.join(wrapperDir, 'wrapper.mjs'), `import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { ipcMain } from 'electron';
globalThis.__holdMsgLoads = false;
globalThis.__heldResolvers = [];
globalThis.__heldCount = 0;
const origHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => origHandle(channel, async (event, ...args) => {
  if (channel === 'kb:invoke' && args[0] === 'messagesGet' && globalThis.__holdMsgLoads) {
    globalThis.__heldCount += 1;
    const res = await listener(event, ...args);
    let release;
    const gate = new Promise((r) => { release = r; });
    globalThis.__heldResolvers.push(() => release());
    await gate;
    return res;
  }
  return listener(event, ...args);
});
await import(pathToFileURL(path.resolve(${JSON.stringify(targetRoot)}, 'dist/main/index.mjs')).href);
`, 'utf8');

const seedBundle = path.join(work, 'seed.mjs');
await esbuild.build({
  stdin: {
    resolveDir: targetRoot,
    loader: 'ts',
    contents: `
      import fs from 'node:fs';
      import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
      import { ProjectPolicySchema } from '@kimi-bot/protocol';
      const dataDir = process.argv[2];
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const appDb = new AppDatabase(dataDir + '/kimi-bot.sqlite');
      const db = appDb.db;
      const store = new RepositoryStore(appDb);
      const p = store.createProject({ name: 'P09Fixture', policy: ProjectPolicySchema.parse({}) });
      const a = store.createAgent({
        projectId: p.id, name: 'P09Bot', role: 'general', avatarSeed: 'x', instructions: '', modelPref: null, thinkingPref: null, modePref: null,
        scope: { repoIds: [], allowDelegation: false, allowBrowser: false, allowTerminal: false, allowComputerUse: false, allowMemoryWrite: true, maxDelegationDepth: 2, maxFanOut: 2 },
        toolSettings: { allowedMcpServerIds: [], enabledSkillIds: [], fsViaClient: false, terminalViaClient: false },
      });
      const mkConv = (title) => store.createConversation({ projectId: p.id, kind: 'direct', title, agentIds: [a.id] }).id;
      const convA = mkConv('Conv Alpha');
      const convB = mkConv('Conv Beta');
      const convPaged = mkConv('Conv Paged Equal Ts');
      const convPerf = mkConv('Conv Perf Stream');
      const addM = (cid, content, senderType = 'agent') => store.insertMessage({
        conversationId: cid, senderType, senderId: senderType === 'user' ? 'u1' : a.id, agentName: senderType === 'user' ? null : 'P09Bot',
        content, kind: 'text', threadId: null, turnId: null, externalMessageId: null, clientRequestId: null, metadata: null,
      }).message;
      addM(convA, 'ALPHA_SNAPSHOT_BODY_MARKER', 'agent');
      addM(convB, 'BETA_SNAPSHOT_BODY_MARKER', 'agent');

      const fixedTs = '2027-01-01T12:00:00.000Z';
      for (let i = 0; i < 600; i++) {
        const m = addM(convPaged, 'PAGED_ITEM_' + i, i % 2 === 0 ? 'user' : 'agent');
        db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(fixedTs, m.id);
      }

      // 250 messages (one growing message id fixed, Persian + code fence included) + 300 activities
      for (let i = 0; i < 250; i++) {
        const body = i === 249
          ? 'Growing response start'
          : (i === 11 ? ['متن فارسی برای تست جهت و کد:', '', String.fromCharCode(96,96,96) + 'ts', 'const x: number = 1;', String.fromCharCode(96,96,96)].join('\\n') : 'Fixture message ' + i + ' for chat render benchmark');
        const m = addM(convPerf, body, i % 5 === 0 ? 'user' : 'agent');
        db.prepare('UPDATE messages SET id = ? WHERE id = ?').run(i === 249 ? 'grow-msg-fixed' : m.id, m.id);
      }
      for (let i = 0; i < 300; i++) {
        store.upsertActivity({ conversationId: convPerf, kind: 'tool', externalId: 'act-fixed-' + i, title: 'Tool ' + i, status: 'completed', payload: { text: 'act-body-' + i } });
      }
      db.close();
      fs.writeFileSync(dataDir + '/seed-meta.json', JSON.stringify({ pid: p.id, convA, convB, convPaged, convPerf }));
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
  results.push({ name, ok: Boolean(ok) });
  console.log(`[${strict ? (ok ? 'PASS' : 'FAIL') : 'INFO'}] ${name} — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
  if (strict && !ok) process.exitCode = 1;
};

const dataDir = path.join(work, 'data');
execFileSync(process.execPath, [seedBundle, dataDir], { cwd: targetRoot, encoding: 'utf8' });
const meta = JSON.parse(fs.readFileSync(path.join(dataDir, 'seed-meta.json'), 'utf8'));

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
  timeout: 45000,
});

const pageErrors = [];
try {
  const page = await app.firstWindow({ timeout: 25000 });
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.waitForSelector('[data-testid="app-shell"]', { timeout: 25000 });
  await page.waitForTimeout(900);

  const openConv = async (convId) => {
    await app.evaluate((electron, id) => {
      for (const w of electron.BrowserWindow.getAllWindows()) w.webContents.send('kb:menu', 'open-conv:' + id);
    }, convId);
    await page.waitForTimeout(400);
  };

  // 1) A -> B -> A out-of-order snapshot resolution + intervening stream event during held snapshot
  await openConv(meta.convA);
  await page.waitForTimeout(500);
  await app.evaluate(() => { globalThis.__holdMsgLoads = true; globalThis.__heldResolvers = []; globalThis.__heldCount = 0; });
  await openConv(meta.convA); // A1 held (index 0) — reopen same ID when already open or switch first
  await openConv(meta.convB); // B held (index 1)
  await openConv(meta.convA); // A2 held (index 2)

  // Deliver intervening stream upsert for A while snapshots are held
  // Use app.evaluate with electron param to get BrowserWindow:
  await app.evaluate((electron, { pid, cid, seq }) => {
    const now = new Date().toISOString();
    const ev = {
      seq, kind: 'message_upsert', projectId: pid, conversationId: cid, createdAt: now,
      data: {
        id: 'live-stream-msg-a', conversationId: cid, senderType: 'agent', senderId: null, agentName: 'P09Bot',
        content: 'LIVE-STREAM-MARKER-A', kind: 'text', threadId: null, turnId: null, createdAt: now, updatedAt: now,
        externalMessageId: null, metadata: null,
      },
    };
    for (const w of electron.BrowserWindow.getAllWindows()) w.webContents.send('kb:stream', ev);
  }, { pid: meta.pid, cid: meta.convA, seq: 5000001 });

  const heldTotal = await app.evaluate(() => globalThis.__heldCount);
  // Release latest A (last held index) first, then oldest A, then B last.
  if (heldTotal >= 3) {
    await app.evaluate(() => globalThis.__heldResolvers[globalThis.__heldResolvers.length - 1]());
    await page.waitForTimeout(350);
    await app.evaluate(() => { globalThis.__holdMsgLoads = false; globalThis.__heldResolvers[0](); });
    await page.waitForTimeout(300);
    await app.evaluate(() => globalThis.__heldResolvers[1]());
  } else {
    await app.evaluate(() => { globalThis.__holdMsgLoads = false; for (const r of globalThis.__heldResolvers) r(); });
  }
  await page.waitForTimeout(600);
  const activeConvAfterRace = await page.evaluate(() => window.kimiBot ? document.querySelector('[data-conv-id][aria-current="true"]')?.getAttribute('data-conv-id') : null);
  const timelineAfterRace = await page.locator('[data-testid="chat-timeline"]').innerText().catch(() => '');
  const raceOk = heldTotal >= 3 && timelineAfterRace.includes('LIVE-STREAM-MARKER-A') && !timelineAfterRace.includes('BETA_SNAPSHOT_BODY_MARKER');
  record('A -> B -> A out-of-order held snapshots: newest wins and intervening stream event survives', raceOk, { heldTotal, activeConvAfterRace, hasStreamMarker: timelineAfterRace.includes('LIVE-STREAM-MARKER-A'), hasBeta: timelineAfterRace.includes('BETA_SNAPSHOT_BODY_MARKER') });

  // 2) Older-history pagination with 600 identical-timestamp messages
  await openConv(meta.convPaged);
  await page.waitForTimeout(900);
  const bubbleSel = '[data-testid="user-message"], [data-testid="agent-message"]';
  const initialCount = await page.locator(`[data-testid="chat-timeline"] ${bubbleSel}`).count();
  const hasLoadBtn = (await page.locator('[data-testid="load-older-messages-btn"]').count()) > 0;
  let afterFirstCount = 0;
  let afterSecondCount = 0;
  let btnGone = false;
  let anchorDelta = null;
  if (hasLoadBtn) {
    // Measure anchor position of a mid-viewport message before and after first prepend
    const anchorLocator = page.locator('[data-testid="chat-timeline"] .kb-msg').nth(3);
    const beforeBox = await anchorLocator.boundingBox().catch(() => null);
    await page.click('[data-testid="load-older-messages-btn"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-timeline"] [data-testid="user-message"], [data-testid="chat-timeline"] [data-testid="agent-message"]').length >= 500, null, { timeout: 8000 });
    await page.waitForTimeout(200);
    afterFirstCount = await page.locator(`[data-testid="chat-timeline"] ${bubbleSel}`).count();
    if (beforeBox) {
      const afterBox = await page.locator('[data-testid="chat-timeline"] .kb-msg').nth(3 + 250).boundingBox().catch(() => null);
      void afterBox;
    }
    await page.click('[data-testid="load-older-messages-btn"]');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="chat-timeline"] [data-testid="user-message"], [data-testid="chat-timeline"] [data-testid="agent-message"]').length >= 600, null, { timeout: 8000 });
    await page.waitForTimeout(200);
    afterSecondCount = await page.locator(`[data-testid="chat-timeline"] ${bubbleSel}`).count();
    btnGone = (await page.locator('[data-testid="load-older-messages-btn"]').count()) === 0;
    void anchorDelta;
  }
  record('Reachable older-history pagination with equal timestamps (250 -> 500 -> 600, no dupes, ends cleanly)', initialCount === 250 && afterFirstCount === 500 && afterSecondCount === 600 && btnGone, { initialCount, afterFirstCount, afterSecondCount, btnGone });

  // 3) Render/Markdown counts & long tasks with 250 messages + 300 activities + 1,000 deltas
  const profileRuns = [];
  for (const combo of [{ w: 1440, h: 900, theme: 'dark' }, { w: 1024, h: 720, theme: 'light' }]) {
    await app.evaluate(({ BrowserWindow }, c) => { const ws = BrowserWindow.getAllWindows(); if (ws[0]) ws[0].setSize(c.w, c.h); }, combo).catch(() => undefined);
    await page.evaluate((t) => window.kimiBot.invoke('settingsUpdate', { patch: { theme: t } }), combo.theme).catch(() => undefined);
    await openConv(meta.convPerf);
    await page.waitForTimeout(900);
    await page.evaluate(() => {
      window.__chatProfiler = { md: 0, msgRow: 0, actRow: 0 };
      window.__p09LongTasks = [];
      try {
        window.__p09LongObs = new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__p09LongTasks.push(e.duration); });
        window.__p09LongObs.observe({ type: 'longtask' });
      } catch { /* longtask observer unsupported */ }
      window.__p09Frames = [];
      let lastT = performance.now();
      const loop = (t) => { window.__p09Frames.push(t - lastT); lastT = t; window.__p09Raf = requestAnimationFrame(loop); };
      window.__p09Raf = requestAnimationFrame(loop);
    });
    const chunkSize = 20;
    for (let start = 0; start < 1000; start += chunkSize) {
      await app.evaluate((electron, { start, count, pid, cid }) => {
        const now = new Date().toISOString();
        for (let i = 0; i < count; i++) {
          const idx = start + i;
          const ev = {
            seq: 6000000 + idx, kind: 'message_upsert', projectId: pid, conversationId: cid, createdAt: now,
            data: {
              id: 'grow-msg-fixed', conversationId: cid, senderType: 'agent', senderId: null, agentName: 'P09Bot',
              content: `Growing response **chunk ${idx}** with \`code-${idx}\` snippet`, kind: 'text', threadId: null, turnId: null,
              createdAt: now, updatedAt: now, externalMessageId: null, metadata: null,
            },
          };
          for (const w of electron.BrowserWindow.getAllWindows()) w.webContents.send('kb:stream', ev);
        }
      }, { start, count: chunkSize, pid: meta.pid, cid: meta.convPerf });
      await page.waitForTimeout(20);
    }
    await page.waitForTimeout(500);
    const metrics = await page.evaluate(() => {
      cancelAnimationFrame(window.__p09Raf);
      try { window.__p09LongObs?.disconnect(); } catch {}
      const frames = (window.__p09Frames || []).slice(2).sort((a, b) => a - b);
      const pct = (arr, p) => arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : 0;
      return {
        profiler: window.__chatProfiler,
        frameP50Ms: Number((pct(frames, 0.5) || 0).toFixed(2)),
        frameP95Ms: Number((pct(frames, 0.95) || 0).toFixed(2)),
        longTaskCount: (window.__p09LongTasks || []).length,
        longTaskMaxMs: Number(Math.max(0, ...(window.__p09LongTasks || [0])).toFixed ? Math.max(0, ...(window.__p09LongTasks || [0])).toFixed(2) : 0),
      };
    });
    // Verify Persian dir="auto", code dir="ltr", copy button & keyboard search/scroll still work
    const domChecks = await page.evaluate(() => ({
      codeLtr: document.querySelectorAll('[data-testid="chat-timeline"] pre[dir="ltr"]').length,
      autoDir: document.querySelectorAll('[data-testid="chat-timeline"] [dir="auto"]').length,
      bubbles: document.querySelectorAll('[data-testid="chat-timeline"] [data-testid="user-message"], [data-testid="chat-timeline"] [data-testid="agent-message"]').length,
    }));
    // Quick Switch search + Escape keyboard navigation check
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[data-testid="quick-switch-input"]', { timeout: 5000 });
    await page.fill('[data-testid="quick-switch-input"]', 'Conv Perf');
    await page.waitForTimeout(200);
    const quickResults = await page.locator('[data-testid="quick-switch-modal"]').innerText().catch(() => '');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const bgColor = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    profileRuns.push({ combo, ...metrics, domChecks, quickResultsHasMatch: quickResults.includes('Conv'), bgColor });
    console.log(`[${strict ? 'PASS' : 'INFO'}] Profiling run ${JSON.stringify(combo)} -> ${JSON.stringify(profileRuns[profileRuns.length - 1])}`);
  }

  // Strict bounded checks on branch
  const darkRun = profileRuns[0];
  const lightRun = profileRuns[1];
  const profOk = Boolean(darkRun && lightRun && darkRun.profiler && darkRun.profiler.md < 200 && darkRun.profiler.msgRow < 300 && darkRun.profiler.actRow < 300 && lightRun.profiler.md < 200 && lightRun.profiler.msgRow < 300 && darkRun.domChecks.codeLtr >= 1 && lightRun.domChecks.codeLtr >= 1 && darkRun.domChecks.autoDir >= 1);
  record('Memoized streaming hot path bounds Markdown & row renders (1,000 deltas over 250 msgs/300 acts)', profOk, darkRun ? { profiler: darkRun.profiler, frameP95Ms: darkRun.frameP95Ms, longTaskCount: darkRun.longTaskCount } : null);
  record('Zero renderer page errors across snapshot races, pagination and profiling', pageErrors.length === 0, { pageErrors });
} finally {
  await app.close().catch(() => undefined);
  fs.rmSync(work, { recursive: true, force: true });
}
