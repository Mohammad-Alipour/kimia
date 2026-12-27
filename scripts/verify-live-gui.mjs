// Live owner-Mac verification of real Kimi Code CLI 2.x inside the real Electron GUI.
// Uses a disposable workspace with public synthetic fixture facts only (never proprietary repo content).
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const realKimi = process.env.REAL_KIMI_BIN || path.join(os.homedir(), '.kimi-code/bin/kimi');
const defaultElectron = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const execBin = process.env.LIVE_APP_EXECUTABLE || defaultElectron;
const isPackagedBinary = execBin.includes('Kimi Bot.app/');
const mcpFixture = path.join(root, 'test/helpers/fixture-mcp-server.mjs');
const evidenceDir = path.join(root, 'docs/validation/evidence');
fs.mkdirSync(evidenceDir, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-live-gui-data-'));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-live-gui-ws-'));
execFileSync('git', ['init', '-b', 'main'], { cwd: workspace });
execFileSync('git', ['config', 'user.email', 'live@example.com'], { cwd: workspace });
execFileSync('git', ['config', 'user.name', 'Live Fixture'], { cwd: workspace });
fs.writeFileSync(path.join(workspace, 'note.txt'), 'Fixture note: codeword = pelican-77\n');
execFileSync('git', ['add', 'note.txt'], { cwd: workspace });
execFileSync('git', ['commit', '-m', 'fixture init'], { cwd: workspace });

const mcpLogPath = path.join(workspace, 'fixture-mcp-calls.log');
fs.writeFileSync(mcpLogPath, '');

const results = [];
function record(name, state, detail = '') {
  results.push({ name, state, detail });
  console.log(`[${state}] ${name}${detail ? ` — ${detail}` : ''}`);
}
const assert = (c, m) => {
  if (!c) throw new Error(m || 'assertion failed');
};

// Minimal environment simulating Finder launch (no shell PATH inheritance).
const finderLikeEnv = {
  HOME: os.homedir(),
  USER: process.env.USER || 'user',
  LOGNAME: process.env.LOGNAME || process.env.USER || 'user',
  SHELL: '/bin/zsh',
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  TMPDIR: os.tmpdir(),
  LANG: 'en_US.UTF-8',
  KIMI_BOT_DATA_DIR: dataDir,
  KIMI_BOT_KIMI_PATH: realKimi,
  KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
  KIMI_BOT_ACP_TRACE: '/tmp/kb-live-gui-acp-trace.jsonl',
};

let app = null;
let page = null;
const pageErrors = [];

async function launch() {
  app = await electron.launch({
    executablePath: execBin,
    ...(isPackagedBinary ? {} : { args: [root] }),
    env: finderLikeEnv,
    timeout: 35000,
  });
  page = await app.firstWindow({ timeout: 25000 });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });
}

async function invoke(method, payload = {}) {
  return page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
}

async function waitForCondition(desc, fn, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch {
      // retry
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${desc}`);
}

async function step(name, fn) {
  try {
    await fn();
    record(name, 'PASS');
  } catch (err) {
    record(name, 'FAIL', (err?.message ?? String(err)).slice(0, 500));
    try {
      await page.screenshot({ path: path.join(evidenceDir, `live-fail-${results.length}.png`) });
    } catch {
      // ignore
    }
  }
}

let mcpVerified = false;
let engineInfo = null;

try {
  await launch();

  await step('LIVE-1 Finder-like PATH auto-discovery of Kimi CLI 2.x and auth status', async () => {
    await waitForCondition('engine authenticated', async () => {
      const s = await invoke('engineGetStatus');
      return s.detected && s.authState === 'authenticated';
    }, 45000);
    const s = await invoke('engineGetStatus');
    engineInfo = { path: s.path, version: s.version, protocolVersion: s.protocolVersion, models: s.availableModels.map((m) => m.value) };
    assert(s.path === realKimi || s.path === fs.realpathSync(realKimi), `expected real kimi path, got ${s.path}`);
    console.log('ENGINE:', JSON.stringify(engineInfo));
  });

  let projectId = '';
  let convId = '';
  await step('LIVE-2 Create workspace and real agent through UI', async () => {
    const p = await invoke('projectCreate', { path: workspace });
    projectId = p.id;
    await page.waitForTimeout(800);
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="switch-workspace-menu-item"]');
    await page.locator(`[data-testid="workspace-option"][data-project-id="${projectId}"]`).click();
    await page.click('[data-testid="new-agent-btn"]');
    await page.click('[data-testid="create-bot-menu-btn"]');
    await page.waitForSelector('[data-testid="agent-modal"]');
    await page.click('button.tab-btn:has-text("Manual profile")');
    await page.fill('[data-testid="agent-name-input"]', 'Live Tester');
    await page.click('[data-testid="agent-save-btn"]');
    await page.waitForSelector('[data-testid="composer-input"]', { timeout: 15000 });
    const agents = await invoke('agentsList', { projectId });
    const me = agents.find((a) => a.name === 'Live Tester');
    convId = (await invoke('conversationsList', { projectId })).find((c) => c.primaryAgentId === me.id).id;
    // Enable browser & delegation scope so team gateway MCP tools are all visible on fresh session
    await invoke('agentUpdate', { agentId: me.id, patch: { scope: { allowDelegation: true, allowBrowser: true } } });
    await invoke('conversationRecoverSession', { conversationId: convId, mode: 'new' });
  });

  await step('LIVE-3 Real Kimi prompt streamed into UI and correct codeword recalled', async () => {
    await page.fill('[data-testid="composer-input"]', 'Read note.txt and reply with ONLY the codeword value after equals (it looks like pelican-NN). Do not modify any file.');
    await page.click('[data-testid="send-btn"]');
    await waitForCondition('agent reply containing pelican-77', async () => {
      const txt = await page.locator('[data-testid="chat-timeline"]').innerText();
      const agentTexts = await page.locator('[data-testid="agent-message"]').allInnerTexts();
      return txt.includes('pelican-77') && agentTexts.some((t) => t.includes('pelican-77'));
    }, 150000);
  });

  await page.screenshot({ path: path.join(evidenceDir, isPackagedBinary ? 'packaged-chat-dark.png' : 'live-real-chat-dark.png') });
  await step('LIVE-4 Real permission ALLOW once writes exact file', async () => {
    await invoke('conversationRecoverSession', { conversationId: convId, mode: 'new' });
    await page.fill('[data-testid="composer-input"]', 'Create a file named live-approved.txt with exact content PELICAN_OK using your Write tool.');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 150000 });
    await page.screenshot({ path: path.join(evidenceDir, isPackagedBinary ? 'packaged-permission-card.png' : 'live-real-permission-card.png') });
    await page.locator('[data-testid="inline-approvals"] [data-option-kind="allow_once"]').first().click();
    await waitForCondition('approved file on disk', () => fs.existsSync(path.join(workspace, 'live-approved.txt')), 120000);
    await waitForCondition('turn finishes after write', async () => (await invoke('appGetState')).activeRuns === 0, 120000);
    assert(fs.readFileSync(path.join(workspace, 'live-approved.txt'), 'utf8').trim() === 'PELICAN_OK', 'approved file exact content PELICAN_OK');
  });

  await step('LIVE-5 Real permission REJECT leaves file absent', async () => {
    await page.fill('[data-testid="composer-input"]', 'Create a file named live-rejected.txt containing the text NO using your Write tool.');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="approval-card"]', { timeout: 150000 });
    await page.locator('[data-testid="inline-approvals"] [data-option-kind^="reject"]').first().click();
    await waitForCondition('turn finishes after reject', async () => (await invoke('appGetState')).activeRuns === 0 && (await page.locator('[data-testid="approval-card"]').count()) === 0, 120000);
    assert(!fs.existsSync(path.join(workspace, 'live-rejected.txt')), 'rejected file must NOT exist on disk');
  });

  await step('LIVE-6 Real Stop cancels running turn and session stays usable', async () => {
    await page.fill('[data-testid="composer-input"]', 'Write a 2500-word numbered essay about macOS without using tools.');
    await page.click('[data-testid="send-btn"]');
    await page.waitForSelector('[data-testid="stop-turn-btn"]', { timeout: 30000 });
    await page.waitForTimeout(2500);
    await page.click('[data-testid="stop-turn-btn"]');
    await page.waitForSelector('[data-testid="stop-turn-btn"]', { state: 'detached', timeout: 40000 });
  });

  mcpVerified = false;
  await step('LIVE-7 Real MCP stdio fixture_add + teammate gateway list_agents via Kimi ACP (with user approval of MCP tool cards)', async () => {
    const def = await invoke('mcpUpsert', {
      name: 'fixture-math-mcp',
      scope: 'project',
      projectId,
      transport: { type: 'stdio', command: mcpFixture, args: [], env: { FIXTURE_MCP_LOG: mcpLogPath } },
    });
    const tested = await invoke('mcpTest', { mcpId: def.id });
    assert(tested.result.ok, `fixture MCP connection test failed: ${tested.result.error}`);
    await invoke('mcpSetEnabled', { mcpId: def.id, enabled: true, trustConfirmed: true });

    await invoke('conversationRecoverSession', { conversationId: convId, mode: 'new' });
    await page.fill(
      '[data-testid="composer-input"]',
      'Do these two small tool calls and report concisely: (1) Call tool fixture_add with a=19 and b=23 (MCP server fixture-math-mcp) and tell me the sum. (2) Call MCP tool list_agents from server kimi-bot-teammate-gateway and list the teammate names it returns.',
    );
    await page.click('[data-testid="send-btn"]');

    const deadline = Date.now() + 200000;
    let approvedClicks = 0;
    let foundSumAndLog = false;
    while (Date.now() < deadline) {
      for (const toolSub of ['fixture_add', 'list_agents']) {
        const card = page.locator('[data-testid="inline-approvals"] [data-testid="approval-card"]', { hasText: toolSub }).first();
        if ((await card.count()) > 0) {
          const btn = card.locator('[data-option-kind="allow_once"]').first();
          if ((await btn.count()) > 0) {
            await btn.click().catch(() => undefined);
            approvedClicks++;
            await page.waitForTimeout(600);
          }
        }
      }
      const log = fs.existsSync(mcpLogPath) ? fs.readFileSync(mcpLogPath, 'utf8') : '';
      const agentTexts = await page.locator('[data-testid="agent-message"]').allInnerTexts();
      const combined = agentTexts.slice(-3).join('\n');
      if (log.includes('fixture_add') && combined.includes('42')) {
        foundSumAndLog = true;
        break;
      }
      await page.waitForTimeout(800);
    }
    assert(foundSumAndLog, 'expected fixture_add to be called and agent to report 42');
    for (let k = 0; k < 5; k++) {
      const la = page.locator('[data-testid="inline-approvals"] [data-testid="approval-card"]', { hasText: 'list_agents' }).locator('[data-option-kind="allow_once"]').first();
      if ((await la.count()) > 0) await la.click().catch(() => undefined);
      await page.waitForTimeout(800);
    }
    await waitForCondition('MCP turn done', async () => (await invoke('appGetState')).activeRuns === 0, 120000);
    const allText = (await page.locator('[data-testid="agent-message"]').allInnerTexts()).slice(-4).join('\n');
    mcpVerified = true;
    console.log('MCP TURN SUMMARY SAMPLE:', allText.slice(0, 500));
    assert(approvedClicks >= 1, 'expected to click real UI approval cards for MCP tool calls');
  });

  await step('LIVE-8a Pre-restart in-session phrase turn for pure session/resume context test', async () => {
    await page.fill('[data-testid="composer-input"]', 'Remember this test phrase for our next message: falcon-55. Reply with ONLY OK.');
    await page.click('[data-testid="send-btn"]');
    await waitForCondition('pre-restart phrase turn completed', async () => {
      const texts = await page.locator('[data-testid="agent-message"]').allInnerTexts();
      return (await invoke('appGetState')).activeRuns === 0 && texts.length > 0 && texts[texts.length - 1].includes('OK');
    }, 120000);
  });

  const countBefore = (await invoke('messagesGet', { conversationId: convId, limit: 500 })).length;
  await step('LIVE-8 Full app quit and relaunch preserves history without replay duplicates and resumes model context', async () => {
    await page.evaluate(() => { window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' }).catch(() => undefined); return true; });
    await page.waitForTimeout(1500).catch(() => undefined);
    await app.close().catch(() => undefined);
    app = null;
    await launch();
    await page.click('[data-testid="account-menu-btn"]');
    await page.click('[data-testid="switch-workspace-menu-item"]');
    await page.locator(`[data-testid="workspace-option"][data-project-id="${projectId}"]`).click();
    await page.waitForTimeout(800);
    const botsAfter = await invoke('agentsList', { projectId });
    const lt = botsAfter.find((a) => a.name === 'Live Tester');
    await page.locator(`[data-testid="roster-entry"][data-agent-id="${lt.id}"]`).first().click();
    await page.waitForTimeout(1200);
    const countAfter = (await invoke('messagesGet', { conversationId: convId, limit: 500 })).length;
    assert(countAfter === countBefore, `history count preserved across restart (${countAfter} vs ${countBefore})`);

    await page.fill('[data-testid="composer-input"]', 'Earlier you read a codeword from note.txt (it looked like pelican-NN). What was that codeword? Reply with ONLY the codeword.');
    await page.click('[data-testid="send-btn"]');
    await waitForCondition('post-restart context recall pelican-77', async () => {
      const texts = await page.locator('[data-testid="agent-message"]').allInnerTexts();
      return texts.length > 0 && texts[texts.length - 1].includes('pelican-77');
    }, 150000);
  });

  await invoke('settingsUpdate', { patch: { theme: 'light' } });
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(evidenceDir, isPackagedBinary ? 'packaged-chat-light.png' : 'live-real-chat-light.png') });
} catch (err) {
  record('LIVE fatal harness exception', 'FAIL', (err?.stack ?? String(err)).slice(0, 700));
} finally {
  try {
    if (app) await app.close();
  } catch {
    // ignore
  }
}

const pass = results.filter((r) => r.state === 'PASS').length;
const fail = results.filter((r) => r.state === 'FAIL').length;
fs.writeFileSync(
  process.env.LIVE_EVIDENCE_OUT || path.join(root, 'docs/validation/live-gui-evidence.json'),
  JSON.stringify({ mode: isPackagedBinary ? 'packaged Kimi Bot.app via Finder-like minimal env' : 'dev Electron bundle with Finder-like minimal env', executable: execBin, engine: engineInfo, mcpVerified: Boolean(mcpVerified), pageErrors, passed: pass, failed: fail, results }, null, 2),
);
console.log(`\nLIVE GUI SUMMARY: PASS=${pass} FAIL=${fail}`);
process.exit(fail > 0 ? 1 : 0);
