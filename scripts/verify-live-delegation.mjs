// Opt-in live verification of real LLM agent-draft generation (AGT-02) and real Tech Lead -> specialist
// delegation via the scoped MCP gateway `delegate_task` (AGT-05). Uses disposable fixture only.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const appBin = process.env.LIVE_APP_EXECUTABLE || path.join(os.homedir(), 'Applications/Kimi Bot.app/Contents/MacOS/Kimi Bot');
const realKimi = path.join(os.homedir(), '.kimi-code/bin/kimi');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-deleg-data-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-deleg-ws-'));

const app = await electron.launch({
  executablePath: appBin,
  env: {
    HOME: os.homedir(),
    USER: process.env.USER || 'user',
    LOGNAME: process.env.LOGNAME || process.env.USER || 'user',
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    TMPDIR: os.tmpdir(),
    LANG: 'en_US.UTF-8',
    KIMI_BOT_DATA_DIR: dataDir,
    KIMI_BOT_KIMI_PATH: realKimi,
    KIMI_BOT_DISABLE_SINGLE_INSTANCE: '1',
  },
  timeout: 35000,
});

const results = [];
function record(name, state, detail = '') {
  results.push({ name, state, detail });
  console.log(`[${state}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function invoke(page, method, payload = {}) {
  return page.evaluate(([m, p]) => window.kimiBot.invoke(m, p), [method, payload]);
}

try {
  const page = await app.firstWindow({ timeout: 25000 });
  await page.waitForSelector('[data-testid="sidebar"]', { timeout: 20000 });

  for (let i = 0; i < 45; i++) {
    const st = await invoke(page, 'engineGetStatus');
    if (st.authState === 'authenticated' && st.path) break;
    await page.waitForTimeout(1000);
  }

  const p = await invoke(page, 'projectCreate', { path: ws, name: 'DelegationFixture' });
  const lead = await invoke(page, 'agentCreate', {
    projectId: p.id,
    name: 'Tech Lead',
    role: 'tech-lead',
    instructions: 'You coordinate by delegating concrete subtasks to teammates using delegate_task and then summarizing results briefly.',
    scope: { allowDelegation: true, maxFanOut: 2, maxDelegationDepth: 2 },
  });
  const worker = await invoke(page, 'agentCreate', {
    projectId: p.id,
    name: 'Specialist',
    role: 'backend',
    instructions: 'Execute assigned tasks concisely and report exact file contents and task completion.',
  });

  // 1. AGT-02 real model-generated draft JSON
  try {
    const draft = await invoke(page, 'agentGenerateDraft', {
      projectId: p.id,
      description: 'A SQL performance reviewer focused on index analysis and EXPLAIN plans who never executes schema migrations.',
    });
    if (draft && typeof draft.name === 'string' && draft.name.length > 0 && typeof draft.instructions === 'string' && draft.instructions.length > 60) {
      record('AGT-02 live model draft generation (JSON parsed, editable draft)', 'PASS', `name="${draft.name}", role=${draft.role}, instructionsLength=${draft.instructions.length}`);
    } else {
      record('AGT-02 live model draft generation', 'FAIL', JSON.stringify(draft).slice(0, 200));
    }
  } catch (err) {
    record('AGT-02 live model draft generation', 'FAIL', (err?.message ?? String(err)).slice(0, 300));
  }

  // 2. AGT-05 real LLM-driven delegation through gateway MCP delegate_task
  let delegationOk = false;
  let detailInfo = '';
  try {
    const group = await invoke(page, 'conversationCreate', {
      projectId: p.id,
      kind: 'group',
      agentIds: [lead.id, worker.id],
      title: 'Lead + Specialist channel',
    });
    await invoke(page, 'groupDelegationRun', {
      conversationId: group.id,
      coordinatorAgentId: lead.id,
      brief: `Ask the Specialist (${worker.name}, agentId ${worker.id}) using the delegate_task tool to create a file named delegated-note.txt with exact content PEER_DONE in the workspace. Wait for the result, then briefly report the child task ID and outcome.`,
      specialistAgentIds: [worker.id],
      parallel: false,
    });

    const deadline = Date.now() + 260_000;
    while (Date.now() < deadline) {
      // Act as the explicit test operator approving only cards related to this delegated fixture.
      const pending = await invoke(page, 'approvalsList', { status: 'pending' });
      for (const a of pending) {
        const relevant =
          a.toolTitle.includes('delegate_task') ||
          a.toolTitle.includes('list_agents') ||
          a.toolTitle.includes('read_task_result') ||
          a.toolTitle.includes('get_task') ||
          (a.kind === 'app_action' && a.argumentsSummary.includes('delegated-note.txt')) ||
          (a.locations ?? []).some((l) => l.includes('delegated-note.txt'));
        if (!relevant) continue;
        const allow = a.options.find((o) => o.kind === 'allow_once');
        if (allow) {
          await invoke(page, 'approvalDecide', { approvalId: a.id, optionId: allow.optionId, digest: a.digest }).catch(() => undefined);
        }
      }

      const tasks = await invoke(page, 'tasksList', { projectId: p.id });
      const child = tasks.find((t) => t.agentId === worker.id && t.depth >= 1);
      if (child && ['NEEDS_REVIEW', 'COMPLETED'].includes(child.status)) {
        const groupMsgs = await invoke(page, 'messagesGet', { conversationId: group.id, limit: 100 });
        const agentMsgs = groupMsgs.filter((m) => m.senderType === 'agent' && m.senderId === lead.id);
        const fileOk = fs.existsSync(path.join(ws, 'delegated-note.txt')) && fs.readFileSync(path.join(ws, 'delegated-note.txt'), 'utf8').includes('PEER_DONE');
        if (fileOk && agentMsgs.length >= 1) {
          // Wait for lead turn to finish summarizing (activeRuns 0) if still running
          const st = await invoke(page, 'appGetState');
          if (st.activeRuns === 0 || Date.now() > deadline - 30_000) {
            delegationOk = true;
            detailInfo = `childTaskId=${child.id.slice(0, 8)} childStatus=${child.status} depth=${child.depth} fileContentOK=${fileOk} leadReplies=${agentMsgs.length} receipts=${groupMsgs.filter((m) => m.kind === 'task_receipt').length}`;
            break;
          }
        }
      }
      await page.waitForTimeout(1500);
    }
  } catch (err) {
    detailInfo = (err?.message ?? String(err)).slice(0, 300);
  }
  record('AGT-05 live Tech Lead delegate_task -> specialist task -> file artifact -> summary', delegationOk ? 'PASS' : 'FAIL', detailInfo);

  await page.evaluate(() => {
    window.kimiBot.invoke('appRequestQuit', { mode: 'quit_stop' }).catch(() => undefined);
    return true;
  }).catch(() => undefined);
  await page.waitForTimeout(1200).catch(() => undefined);
  await app.close().catch(() => undefined);
} catch (err) {
  record('Delegation live harness fatal', 'FAIL', (err?.stack ?? String(err)).slice(0, 500));
  try { await app.close(); } catch {}
}

const pass = results.filter((r) => r.state === 'PASS').length;
const fail = results.filter((r) => r.state === 'FAIL').length;
fs.writeFileSync(path.join(root, 'docs/validation/delegation-draft-evidence.json'), JSON.stringify({ appBin, passed: pass, failed: fail, results }, null, 2));
console.log(`DELEGATION LIVE SUMMARY: PASS=${pass} FAIL=${fail}`);
process.exit(fail > 0 ? 1 : 0);
