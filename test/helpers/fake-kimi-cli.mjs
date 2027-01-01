#!/usr/bin/env node
// TEST-ONLY deterministic ACP fixture server. Never used by production code.
// Simulates a Kimi-like ACP agent over NDJSON stdio for transport/UI tests.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';

const argv = process.argv.slice(2);

if (argv.includes('--version') || argv.includes('-V')) {
  process.stdout.write('2.11.0\n');
  process.exit(0);
}

if (argv[0] === 'doctor') {
  process.stdout.write('Fake doctor OK\n');
  process.exit(0);
}

if (argv[0] === 'login' || argv.includes('--login')) {
  process.stderr.write('Visit https://www.kimi.com/login-test-fixture and enter code FAKE-CODE-123\n');
  setTimeout(() => process.exit(0), 400);
} else if (argv[0] !== 'acp') {

  process.stderr.write('fake-kimi-cli: unsupported args ' + argv.join(' ') + '\n');
  process.exit(2);
}

let nextRpcId = 1;
const pendingReverse = new Map();
const sessions = new Map();
const fragmentWrites = process.env.FAKE_ACP_FRAGMENT === '1';

let writeChain = Promise.resolve();
function writeMsg(obj) {
  const line = JSON.stringify(obj) + '\n';
  if (fragmentWrites) {
    writeChain = writeChain.then(
      () => new Promise((resolve) => {
        process.stdout.write(line.slice(0, 11), () => {
          setTimeout(() => process.stdout.write(line.slice(11), resolve), 1);
        });
      }),
    );
  } else {
    process.stdout.write(line);
  }
}

function respond(id, result) {
  writeMsg({ jsonrpc: '2.0', id, result });
}

function respondError(id, code, message, data) {
  writeMsg({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
}

function notify(method, params) {
  writeMsg({ jsonrpc: '2.0', method, params });
}

function reverseRequest(method, params) {
  const id = nextRpcId++;
  return new Promise((resolve) => {
    pendingReverse.set(String(id), resolve);
    writeMsg({ jsonrpc: '2.0', id, method, params });
  });
}

function configOptionsFor(s) {
  return [
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      category: 'model',
      currentValue: s.config.model,
      options: [
        { value: 'fixture/model-alpha', name: 'Fixture Alpha' },
        { value: 'fixture/model-beta', name: 'Fixture Beta' },
      ],
    },
    {
      type: 'select',
      id: 'thinking',
      name: 'Thinking',
      category: 'thought_level',
      currentValue: s.config.thinking,
      options: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
    },
    {
      type: 'select',
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      currentValue: s.mode,
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' },
      ],
    },
  ];
}

function sessFile(cwd, id) {
  const dir = path.join(cwd, '.fake-sessions');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, id + '.json');
}
function persistSession(s) {
  try {
    fs.writeFileSync(sessFile(s.cwd, s.id), JSON.stringify({ id: s.id, cwd: s.cwd, history: s.history, config: s.config, mode: s.mode, gatewaySocket: s.gatewaySocket }));
  } catch {}
}
function loadSessionFromDisk(cwd, id) {
  try {
    const j = JSON.parse(fs.readFileSync(sessFile(cwd, id), 'utf8'));
    return { ...j, cancelled: false, activeInterval: null, cancelWaiters: [] };
  } catch { return null; }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}


function textChunks(sessionId, text, messageId) {
  // Split into deterministic chunks to exercise streaming accumulation
  const parts = text.match(/.{1,18}/gs) ?? [text];
  for (const p of parts) {
    notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: p } } });
  }
}

async function handlePrompt(msg) {
  const { sessionId, prompt } = msg.params;
  const s = sessions.get(sessionId);
  if (!s) {
    respondError(msg.id, -32602, 'Unknown session');
    return;
  }
  if (s.cancelled) s.cancelled = false;
  const joined = (prompt ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  try {
    fs.appendFileSync(path.join(s.cwd, '.fake-prompts.jsonl'), JSON.stringify({ sessionId, text: joined }) + '\n');
  } catch {}
  try {
    fs.writeFileSync(path.join(s.cwd, '.fake-last-prompt.json'), JSON.stringify({ blockTypes: (prompt ?? []).map((b) => b.type), textBlocks: (prompt ?? []).filter((b) => b.type === 'text').map((b) => b.text) }));
  } catch {}
  const marker = 'New message for you to respond to now (from User or task coordinator):\n';
  const userText = (joined.includes(marker) ? joined.slice(joined.lastIndexOf(marker) + marker.length) : joined).replace(/^<kimi_bot_context[\s\S]*?<\/kimi_bot_context>\s*/, '').trim();
  s.history.push({ role: 'user', text: userText });
  persistSession(s);
  const msgId = 'm-' + crypto.randomUUID().slice(0, 8);
  const gatewayMatch = userText.trim().match(/^GATEWAY_CALL:([a-z_]+):([\s\S]+)$/);
  if (gatewayMatch) {
    let toolArgs = {};
    let parseErr = null;
    try { toolArgs = JSON.parse(gatewayMatch[2]); } catch (e) { parseErr = e.message; }
    const gw = parseErr
      ? { ok: false, error: 'Bad args JSON: ' + parseErr }
      : await callGatewayTool(s.gatewaySocket, s.gatewayToken, gatewayMatch[1], toolArgs).catch((e) => ({ ok: false, error: String(e && e.message ? e.message : e) }));
    const resultObj = gw && gw.result ? gw.result : gw;
    const isErr = Boolean(gw && gw.ok === false) || Boolean(resultObj && resultObj.isError) || Boolean(gw && gw.error && !resultObj?.text);
    const textOut = `Gateway outcome (${gatewayMatch[1]}): ${isErr ? 'ERROR' : 'OK'} :: ${(resultObj && resultObj.text) || (gw && gw.error) || JSON.stringify(gw)}`;
    textChunks(sessionId, textOut, msgId);
    s.history.push({ role: 'agent', text: textOut });
    persistSession(s);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if (userText.includes('CRASH_NOW')) {
    process.exit(1);
  }

  if (userText.includes('MALFORMED_LINE')) {
    process.stdout.write('{ this is not json\n');
  }

  if (userText.includes('BURST_STREAM')) {
    const parts = Array.from({ length: 200 }, (_, i) => ('burst-' + String(i).padStart(4, '0') + '-').padEnd(32, 'x'));
    for (let i = 0; i < parts.length; i++) {
      notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: msgId, content: { type: 'text', text: parts[i] } } });
      if (i % 20 === 19) await sleep(5);
    }
    const reply = parts.join('');
    s.history.push({ role: 'agent', text: reply });
    persistSession(s);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if (userText.includes('TIMEOUT_LATE_SETTLE')) {
    // Controlled fixture timeline: deterministic offsets from prompt start, independent of cancel,
    // so tests observe whether late text, permission and completion are isolated after timeout.
    const delayMs = Number(process.env.FAKE_LATE_DELAY_MS || 350);
    await sleep(delayMs);
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-late-a-' + msgId,
        title: 'Write late-a.txt',
        kind: 'edit',
        status: 'pending',
        rawInput: { path: path.join(s.cwd, 'late-a.txt'), content: 'LATE_A_WRITE' },
        locations: [{ path: path.join(s.cwd, 'late-a.txt') }],
      },
    });
    textChunks(sessionId, 'LATE_TEXT_FROM_A_TIMEOUT', msgId);
    notify('session/update', { sessionId, update: { sessionUpdate: 'agent_thought_chunk', messageId: msgId, content: { type: 'text', text: 'LATE_THOUGHT_A' } } });
    const latePerm = await reverseRequest('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'tc-late-a-' + msgId, title: 'Write late-a.txt', kind: 'edit', rawInput: { path: path.join(s.cwd, 'late-a.txt'), content: 'LATE_A_WRITE' }, locations: [{ path: path.join(s.cwd, 'late-a.txt') }] },
      options: [
        { optionId: 'allow-once-fix', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once-fix', name: 'Reject', kind: 'reject_once' },
      ],
    }).catch(() => ({ outcome: { outcome: 'cancelled' } }));
    const lateOutcome = latePerm?.outcome;
    const lateChosen = lateOutcome?.outcome === 'selected' ? lateOutcome.optionId : 'cancelled';
    try { fs.writeFileSync(path.join(s.cwd, '.fake-late-perm.json'), JSON.stringify({ chosen: lateChosen })); } catch {}
    if (lateChosen === 'allow-once-fix') {
      fs.writeFileSync(path.join(s.cwd, 'late-a.txt'), 'LATE_A_WRITE');
    }
    respond(msg.id, { stopReason: 'end_turn' });
    await sleep(Number(process.env.FAKE_LATE_STEP_MS || 100));
    textChunks(sessionId, 'POST_COMPLETION_LATE_A', msgId);
    try { fs.writeFileSync(path.join(s.cwd, '.fake-late-done'), 'done\n'); } catch {}
    return;
  }

  if (userText.includes('TIMEOUT_IGNORE_CANCEL')) {
    // Ignores session/cancel and never settles session/prompt. Used to verify bounded grace + process retirement.
    await new Promise(() => {});
    return;
  }

  if (userText.includes('SLOW_TURN')) {
    let i = 0;
    const timer = setInterval(() => {
      notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: msgId, content: { type: 'text', text: `tick ${++i} ` } } });
    }, 150);
    s.activeInterval = timer;
    while (!s.cancelled && i < 200) {
      await sleep(100);
    }
    clearInterval(timer);
    s.activeInterval = null;
    if (s.cancelled) {
      respond(msg.id, { stopReason: 'cancelled' });
      return;
    }
    textChunks(sessionId, 'Finished slow turn', msgId);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if (userText.includes('PERMISSION_WRITE')) {
    const target = path.join(s.cwd, 'permission-target.txt');
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-' + msgId,
        title: 'Write permission-target.txt',
        kind: 'edit',
        status: 'pending',
        rawInput: { path: target, content: 'HELLO_APPROVED' },
        locations: [{ path: target }],
      },
    });
    const perm = await reverseRequest('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'tc-' + msgId, title: 'Write permission-target.txt', kind: 'edit', rawInput: { path: target, content: 'HELLO_APPROVED' }, locations: [{ path: target }] },
      options: [
        { optionId: 'allow-once-fix', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once-fix', name: 'Reject', kind: 'reject_once' },
      ],
    });
    const outcome = perm?.outcome;
    const chosen = outcome?.outcome === 'selected' ? outcome.optionId : 'cancelled';
    if (chosen === 'allow-once-fix') {
      fs.writeFileSync(target, 'HELLO_APPROVED');
      notify('session/update', {
        sessionId,
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-' + msgId, status: 'completed', rawOutput: { ok: true } },
      });
      textChunks(sessionId, 'Approved write completed; permission-target.txt written.', msgId);
    } else {
      notify('session/update', {
        sessionId,
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-' + msgId, status: 'failed' },
      });
      textChunks(sessionId, 'Write rejected by user; no file was created.', msgId);
    }
    s.history.push({ role: 'agent', text: 'permission write handled' });
    persistSession(s);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if (userText.includes('ASK_QUESTION')) {
    const elic = await reverseRequest('elicitation/create', {
      sessionId,
      mode: 'form',
      message: 'Which color do you prefer?',
      requestedSchema: { type: 'object', properties: { color: { type: 'string', title: 'Color', enum: ['red', 'blue'] } } },
    }).catch(() => null);
    textChunks(sessionId, 'Elicitation outcome: ' + JSON.stringify(elic), msgId);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if (userText.includes('PLAN_DEMO')) {
    notify('session/update', {
      sessionId,
      update: {
        sessionUpdate: 'plan',
        entries: [
          { content: 'Inspect fixture', priority: 'high', status: 'completed' },
          { content: 'Write summary', priority: 'medium', status: 'in_progress' },
        ],
      },
    });
    notify('session/update', { sessionId, update: { sessionUpdate: 'agent_thought_chunk', messageId: msgId, content: { type: 'text', text: 'Thinking about summary structure…' } } });
  }

  if (userText.includes('RATE_LIMIT_ME')) {
    respondError(msg.id, -32603, 'Provider rate limit 429: too many requests', { code: 'rate_limit_exceeded' });
    return;
  }

  if ((userText.includes('RICH_MD_DEMO') || userText.includes('Summarize the 0.4.0 release verification steps'))) {
    const md = [
      'Here is the release verification summary for **Kimia 0.4.0**:',
      '',
      '| Area | Check | Status |',
      '| --- | --- | --- |',
      '| Unit & integration | `npm test` | 127 passing |',
      '| Electron E2E | `npm run test:e2e` | 39 steps passing |',
      '',
      '### Key improvements',
      '1. Settings live inside the main left sidebar with grouped macOS controls.',
      '2. Plugins, Skills and MCP are unified in a dedicated page.',
      '',
      '```bash',
      'npm run lint && npm run test:e2e',
      'shasum -a 256 -c SHA256SUMS.txt --ignore-missing',
      '```',
      'All checks are ready for review.',
    ].join('\n');
    textChunks(sessionId, md, msgId);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if ((userText.includes('FA_MD_DEMO') || userText.includes('لطفاً وضعیت انتشار ۰.۴.۰ را خلاصه کن'))) {
    const fa = [
      'بله، نسخهٔ **۰.۴.۰** با چیدمان جدید آمادهٔ بررسی است. متن فارسی با فونت **Vazirmatn** کاملاً راست‌چین است و سایدبار در سمت چپ ثابت مانده است.',
      '',
      '- تنظیمات در ۹ بخش واقعی داخل همان سایدبار اصلی قرار می‌گیرند.',
      '- پلاگین‌ها و سرورهای MCP در صفحهٔ مستقل `src/views/PluginsView.tsx` مدیریت می‌شوند.',
      '',
      '```bash',
      'npm run test:e2e',
      'npm run build',
      '```',
      'همهٔ بررسی‌ها آماده است.',
    ].join('\n');
    textChunks(sessionId, fa, msgId);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if (userText.includes('CODE_BLOCK_DEMO')) {
    textChunks(sessionId, '```bash\nnpm run lint && npm run test:e2e\nshasum -a 256 -c SHA256SUMS.txt --ignore-missing\n```', msgId);
    respond(msg.id, { stopReason: 'end_turn' });
    return;
  }

  if (userText.includes('STEER_TEST')) {
    let n = 0;
    const timer = setInterval(() => {
      notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: msgId, content: { type: 'text', text: `orig ${++n} ` } } });
    }, 120);
    s.activeInterval = timer;
    await sleep(1500);
    clearInterval(timer);
    s.activeInterval = null;
    respond(msg.id, { stopReason: s.cancelled ? 'cancelled' : 'end_turn' });
    return;
  }

  await sleep(40);
  const reply = `Fixture reply: ${userText.slice(0, 140)}`;
  textChunks(sessionId, reply, msgId);
  s.history.push({ role: 'agent', text: reply });
  persistSession(s);
  respond(msg.id, { stopReason: 'end_turn' });
  if (userText.includes('EMIT_BACKGROUND_AFTER_REPLY')) {
    setTimeout(() => {
      notify('session/update', { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'bg-' + crypto.randomUUID().slice(0, 6), content: { type: 'text', text: 'BACKGROUND_IDLE_UPDATE' } } });
    }, Number(process.env.FAKE_BG_DELAY_MS || 60));
  }
}

function extractGatewayEnv(mcpServers) {
  const out = {};
  for (const m of (mcpServers || [])) {
    if (m && m.name === 'kimi-bot-teammate-gateway' && Array.isArray(m.env)) {
      for (const ev of m.env) out[ev.name] = ev.value;
    }
  }
  return out;
}

function callGatewayTool(socketPath, token, tool, args) {
  return new Promise((resolve, reject) => {
    if (!socketPath || !token) { reject(new Error('No gateway socket/token in session mcpServers')); return; }
    const sock = net.createConnection(socketPath);
    let buf = '';
    sock.setEncoding('utf8');
    sock.setTimeout(120000, () => { try { sock.destroy(); } catch {} reject(new Error('Gateway socket call timed out')); });
    sock.on('connect', () => {
      sock.write(JSON.stringify({ id: 'gw-' + Date.now(), token, method: 'callTool', name: tool, arguments: args }) + '\n');
    });
    sock.on('data', (d) => {
      buf += String(d);
      const idx = buf.indexOf('\n');
      if (idx !== -1) {
        try { sock.destroy(); } catch {}
        try { resolve(JSON.parse(buf.slice(0, idx))); } catch (e) { reject(e); }
      }
    });
    sock.on('error', (e) => reject(e));
  });
}

const steeringSupported = process.env.FAKE_NO_STEERING !== '1';

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    void dispatch(msg);
  }
});

process.stdin.on('end', () => {
  for (const s of sessions.values()) {
    if (s.activeInterval) clearInterval(s.activeInterval);
  }
  process.exit(0);
});

async function dispatch(msg) {
  // Response to a reverse request
  if (msg.id !== undefined && !msg.method) {
    const resolve = pendingReverse.get(String(msg.id));
    if (resolve) {
      pendingReverse.delete(String(msg.id));
      resolve(msg.result);
    }
    return;
  }
  if (msg.method && msg.id === undefined) {
    if (msg.method === 'session/cancel') {
      const s = sessions.get(msg.params.sessionId);
      if (s) {
        s.cancelled = true;
        try { fs.writeFileSync(path.join(s.cwd, '.fake-cancel-received'), String(Date.now()) + '\n'); } catch {}
      }
    }
    return;
  }

  try {
    switch (msg.method) {
      case 'initialize': {
        respond(msg.id, {
          protocolVersion: 1,
          agentInfo: { name: 'FakeKimiForTests', title: 'Fake Kimi Test Fixture', version: '2.11.0' },
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true, audio: false, embeddedContext: true },
            sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {}, additionalDirectories: {} },
            mcpCapabilities: { http: true, sse: true },
            auth: { logout: {} },
          },
          authMethods: [{ id: 'login', name: 'Login', type: 'terminal' }],
          ...(steeringSupported ? { _meta: { steering: { supported: true } } } : {}),
        });
        break;
      }
      case 'authenticate':
        respond(msg.id, {});
        break;
      case 'session/new': {
        if (process.env.FAKE_EXIT_ON_OPEN === '1') {
          process.exit(1);
        }
        if (!fs.existsSync(msg.params.cwd)) {
          respondError(msg.id, -32603, 'cwd does not exist');
          break;
        }
        const sid = 'fake-sess-' + crypto.randomUUID().slice(0, 12);
        const gwEnv = extractGatewayEnv(msg.params.mcpServers);
        const created = {
          gatewaySocket: gwEnv.KB_GATEWAY_SOCKET || null,
          gatewayToken: gwEnv.KB_SESSION_TOKEN || null,
          id: sid,
          cwd: msg.params.cwd,
          history: [],
          config: { model: 'fixture/model-alpha', thinking: 'high' },
          mode: 'default',
          cancelled: false,
          activeInterval: null,
          cancelWaiters: [],
        };
        sessions.set(sid, created);
        persistSession(created);
        notify('session/update', { sessionId: sid, update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'help', description: 'help' }] } });
        respond(msg.id, {
          sessionId: sid,
          configOptions: configOptionsFor(sessions.get(sid)),
          modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }, { id: 'auto', name: 'Auto' }, { id: 'yolo', name: 'YOLO' }] },
        });
        break;
      }
      case 'session/resume':
      case 'session/load': {
        const s = sessions.get(msg.params.sessionId) ?? loadSessionFromDisk(msg.params.cwd, msg.params.sessionId);
        if (s) {
          const gw = extractGatewayEnv(msg.params.mcpServers);
          if (gw.KB_GATEWAY_SOCKET) s.gatewaySocket = gw.KB_GATEWAY_SOCKET;
          if (gw.KB_SESSION_TOKEN) s.gatewayToken = gw.KB_SESSION_TOKEN;
          sessions.set(s.id, s);
        }
        if (!s) {
          respondError(msg.id, -32603, 'Session not found on disk');
          break;
        }
        if (msg.method === 'session/load') {
          for (const h of s.history) {
            notify('session/update', {
              sessionId: s.id,
              update: { sessionUpdate: h.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk', messageId: 'replay-' + crypto.randomUUID().slice(0, 8), content: { type: 'text', text: h.text } },
            });
          }
        }
        respond(msg.id, { configOptions: configOptionsFor(s), modes: { currentModeId: s.mode, availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] } });
        break;
      }
      case 'session/prompt':
        await handlePrompt(msg);
        break;
      case 'session/set_config_option': {
        const s = sessions.get(msg.params.sessionId);
        const { configId, value } = msg.params;
        if (configId === 'model') {
          if (value !== 'fixture/model-alpha' && value !== 'fixture/model-beta') {
            respondError(msg.id, -32603, 'Unknown model');
            break;
          }
          s.config.model = value;
        } else if (configId === 'thinking') {
          s.config.thinking = value;
        }
        respond(msg.id, { configOptions: configOptionsFor(s) });
        break;
      }
      case 'session/set_mode': {
        const s = sessions.get(msg.params.sessionId);
        s.mode = msg.params.modeId;
        try { fs.appendFileSync(path.join(s.cwd, '.fake-mode-set'), msg.params.modeId + '\n'); } catch {}
        respond(msg.id, {});
        break;
      }
      case 'session/close':
        respond(msg.id, {});
        break;
      case 'session/delete': {
        const beforeDel = sessions.get(msg.params.sessionId);
        const cwdForDel = beforeDel ? beforeDel.cwd : process.cwd();
        sessions.delete(msg.params.sessionId);
        try { fs.rmSync(sessFile(cwdForDel, msg.params.sessionId), { force: true }); } catch {}
        respond(msg.id, {});
      }
        break;
      case '_session/steering': {
        const s = sessions.get(msg.params.sessionId);
        if (s && s.activeInterval) {
          s.cancelled = true;
          notify('session/update', { sessionId: s.id, update: { sessionUpdate: 'agent_message_chunk', messageId: 'steer', content: { type: 'text', text: ' [steered input applied] ' } } });
          respond(msg.id, { outcome: 'injected' });
        } else {
          respond(msg.id, { outcome: 'promptRequired', reason: 'noRunningTurn' });
        }
        break;
      }
      default:
        respondError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (err) {
    respondError(msg.id, -32603, (err && err.message) || 'fixture error');
  }
}
