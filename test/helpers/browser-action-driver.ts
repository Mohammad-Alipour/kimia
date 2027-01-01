import { app, BrowserWindow } from 'electron';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { BrowserWorkspace } from '../../apps/desktop/src/main/browser.js';
import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
import { ProjectPolicySchema } from '@kimi-bot/protocol';

interface CheckRow { name: string; ok: boolean; detail: string }

async function main(): Promise<void> {
  await app.whenReady();
  const appDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-bact-data-'));
  const db = new AppDatabase(path.join(appDataDir, 'test.sqlite'));
  const store = new RepositoryStore(db);
  const pA = store.createProject({ name: 'PA', policy: ProjectPolicySchema.parse({}) });
  const pB = store.createProject({ name: 'PB', policy: ProjectPolicySchema.parse({}) });

  const postHits = { ok: 0, changed: 0, prevent: 0 };
  const pageHtml = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Fixture Form</title></head><body>${body}</body></html>`;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    req.resume();
    if (u.pathname === '/submit-ok' || u.pathname === '/submit-changed' || u.pathname === '/submit-prevent') {
      req.on('end', () => {
        if (u.pathname === '/submit-ok') postHits.ok++;
        else if (u.pathname === '/submit-changed') postHits.changed++;
        else postHits.prevent++;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(pageHtml(`<p>Submitted ${u.pathname}</p>`));
      });
      return;
    }
    if (u.pathname === '/download-file') {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="report.txt"' });
      res.end('download-content-123');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (u.pathname === '/form-change') {
      res.end(pageHtml(`<form id="f" method="post" action="/submit-ok"><input id="inp" name="q" oninput="this.form.action=location.origin+'/submit-changed'"></form>`));
      return;
    }
    if (u.pathname === '/no-form') {
      res.end(pageHtml(`<input id="nof" name="x" placeholder="standalone">`));
      return;
    }
    if (u.pathname === '/form-prevent') {
      res.end(pageHtml(`<form id="f" method="post" action="/submit-prevent"><input id="inp" name="q"></form><script>document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); window.__submitPreventedFired = true; });</script>`));
      return;
    }
    if (u.pathname === '/form-nav') {
      res.end(pageHtml(`<form id="f" method="post" action="/submit-ok"><input id="inp" name="q" oninput="window.location.href=location.origin+'/nav-target'"></form>`));
      return;
    }
    if (u.pathname === '/nav-target') {
      res.end(pageHtml('<p>Navigated away</p>'));
      return;
    }
    if (u.pathname === '/click-page') {
      res.end(pageHtml(`<button id="b" onclick="window.__clicks=(window.__clicks||0)+1">B</button><a id="dl" href="/download-file" download="report.txt">DL</a>`));
      return;
    }
    res.end(pageHtml(`<form id="f" method="post" action="/submit-ok"><input id="inp" name="q"></form>`));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const win = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { sandbox: true, contextIsolation: true } });
  const safety = { emergency: false };
  const ws = new BrowserWorkspace(win, store, appDataDir, () => undefined);
  ws.setSafetyHooks({ isEmergencyStopped: () => safety.emergency });

  const checks: CheckRow[] = [];
  const record = (name: string, cond: boolean, detail: string) => {
    checks.push({ name, ok: Boolean(cond), detail: detail.slice(0, 400) });
    process.stdout.write(`[${cond ? 'PASS' : 'FAIL'}] ${name}${cond ? '' : ' — ' + detail.slice(0, 260)}\n`);
  };

  const agentId = 'agentA';
  const identity = { agentId, projectId: pA.id };

  async function openTab(url: string, projectId = pA.id): Promise<string> {
    const t = await ws.browserTabOpen({ projectId, url, activate: false });
    ws.browserReleaseLease({ tabId: t.id, agentId });
    const wc = (ws as unknown as { tabs: Map<string, { view: { webContents: Electron.WebContents } }> }).tabs.get(t.id)!.view.webContents;
    for (let i = 0; i < 50; i++) {
      const ready = await wc.executeJavaScript('document.readyState').catch(() => '');
      if (ready === 'complete') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 100));
    return t.id;
  }

  async function inputVal(tabId: string): Promise<string> {
    const wc = (ws as unknown as { tabs: Map<string, { view: { webContents: Electron.WebContents } }> }).tabs.get(tabId)?.view.webContents;
    if (!wc || wc.isDestroyed()) return '__DESTROYED__';
    return wc.executeJavaScript(`(() => { const i = document.querySelector('#inp,#nof'); return i ? String(i.value) : '__NO_EL__'; })()`, true).catch(() => '__CTX_GONE__');
  }

  async function runTool(tabId: string, tool: string, args: Record<string, unknown>, approval: () => Promise<boolean>): Promise<{ text: string; isError?: boolean }> {
    try {
      return await ws.agentToolCall({ agentId, projectId: pA.id }, tool, { tabId, ...args }, approval);
    } catch (err) {
      return { text: `THREW: ${(err as Error)?.message || String(err)}`, isError: true };
    }
  }

  try {
    // S1: approved type + submit on valid form -> one POST, honest "submission requested" (not remote success claim).
    const s1Tab = await openTab(`${origin}/form-ok`);
    const beforeOk1 = postHits.ok;
    const s1 = await runTool(s1Tab, 'browser_type', { selector: '#inp', text: 'hello-1', submit: true }, async () => true);
    await new Promise((r) => setTimeout(r, 400));
    record('S1 approved form submit requests one POST and reports local submission requested without remote-success claim',
      s1.isError !== true && /submission requested/i.test(s1.text) && postHits.ok - beforeOk1 === 1, JSON.stringify({ s1, postDelta: postHits.ok - beforeOk1 }));

    // S2: input handler changes form.action after typing -> must block submit to BOTH original and changed URLs.
    const s2Tab = await openTab(`${origin}/form-change`);
    const okBefore = postHits.ok;
    const chBefore = postHits.changed;
    const s2 = await runTool(s2Tab, 'browser_type', { selector: '#inp', text: 'abc', submit: true }, async () => true);
    await new Promise((r) => setTimeout(r, 400));
    record('S2 form action changed after typing blocks submission with zero requests to original or changed target',
      s2.isError === true && postHits.ok === okBefore && postHits.changed === chBefore && !/form submitted with user approval/.test(s2.text),
      JSON.stringify({ s2, okDelta: postHits.ok - okBefore, changedDelta: postHits.changed - chBefore }));

    // S3: no form element with submit=true -> no false submitted message and no unapproved submit.
    const s3Tab = await openTab(`${origin}/no-form`);
    const beforeOk3 = postHits.ok;
    const s3 = await runTool(s3Tab, 'browser_type', { selector: '#nof', text: 'typed-value', submit: true }, async () => true);
    await new Promise((r) => setTimeout(r, 250));
    const s3Val = await inputVal(s3Tab);
    record('S3 field without form reports honest non-submit outcome (no false success, zero POST)',
      s3.isError === true && postHits.ok === beforeOk3 && !/form submitted/i.test(s3.text) && s3Val === '',
      JSON.stringify({ s3, s3Val }));

    // S4: page submit handler calls preventDefault -> server receives zero POSTs and result reports cancelled/prevented.
    const s4Tab = await openTab(`${origin}/form-prevent`);
    const preventBefore = postHits.prevent;
    const s4 = await runTool(s4Tab, 'browser_type', { selector: '#inp', text: 'abc', submit: true }, async () => true);
    await new Promise((r) => setTimeout(r, 300));
    const preventedFlag = await (ws as unknown as { tabs: Map<string, { view: { webContents: Electron.WebContents } }> }).tabs.get(s4Tab)!.view.webContents.executeJavaScript('window.__submitPreventedFired === true', true).catch(() => false);
    record('S4 preventDefault submit handler results in zero network POST and truthful cancelled outcome',
      s4.isError === true && postHits.prevent === preventBefore && preventedFlag === true && /preventDefault|cancelled|not submitted/i.test(s4.text) && !/form submitted with user approval/.test(s4.text),
      JSON.stringify({ s4, preventDelta: postHits.prevent - preventBefore, preventedFlag }));

    // S5: navigation triggered during typing -> submission blocked and no submit POST.
    const s5Tab = await openTab(`${origin}/form-nav`);
    const beforeOk5 = postHits.ok;
    const s5 = await runTool(s5Tab, 'browser_type', { selector: '#inp', text: 'abc', submit: true }, async () => true);
    await new Promise((r) => setTimeout(r, 500));
    record('S5 navigation during typing blocks form submission with no POST and structured outcome',
      s5.isError === true && postHits.ok === beforeOk5 && !s5.text.startsWith('THREW:'), JSON.stringify({ s5, okDelta: postHits.ok - beforeOk5 }));

    // S6: lease takeover while awaiting approval -> no typing happens.
    const s6Tab = await openTab(`${origin}/form-ok`);
    const beforeOk6 = postHits.ok;
    const s6 = await runTool(s6Tab, 'browser_type', { selector: '#inp', text: 'should-not-type', submit: true }, async () => {
      ws.browserTakeOver({ tabId: s6Tab });
      return true;
    });
    const s6Val = await inputVal(s6Tab);
    record('S6 lease takeover during approval blocks typing and submit',
      s6.isError === true && (s6Val === '' || s6Val === '__NO_EL__') && postHits.ok === beforeOk6, JSON.stringify({ s6, s6Val }));

    // S7: Emergency Stop during approval -> no typing or submit; restore hook afterwards.
    const s7Tab = await openTab(`${origin}/form-ok`);
    const beforeOk7 = postHits.ok;
    const s7 = await runTool(s7Tab, 'browser_type', { selector: '#inp', text: 'should-not-type', submit: true }, async () => {
      safety.emergency = true;
      return true;
    });
    safety.emergency = false;
    const s7Val = await inputVal(s7Tab);
    record('S7 Emergency Stop during approval blocks typing and submit',
      s7.isError === true && (s7Val === '' || s7Val === '__NO_EL__') && postHits.ok === beforeOk7, JSON.stringify({ s7, s7Val }));

    // S8: takeover in the narrow gap after typing but before submit -> input-only reported, zero submit POST.
    const s8Tab = await openTab(`${origin}/form-ok`);
    const beforeOk8 = postHits.ok;
    const wsAny = ws as unknown as { readBoundElementDescriptor: (r: unknown, t: string) => Promise<unknown> };
    const origRead = wsAny.readBoundElementDescriptor.bind(ws);
    let readCount = 0;
    wsAny.readBoundElementDescriptor = async (r: unknown, t: string) => {
      const out = await origRead(r, t);
      readCount++;
      if (readCount === 2) { ws.browserTakeOver({ tabId: s8Tab }); }
      return out;
    };
    const s8 = await runTool(s8Tab, 'browser_type', { selector: '#inp', text: 'typed-mid', submit: true }, async () => true);
    wsAny.readBoundElementDescriptor = origRead;
    await new Promise((r) => setTimeout(r, 350));
    const s8Val = await inputVal(s8Tab);
    record('S8 takeover between typing and submit reports input-only and performs zero form submission',
      s8.isError === true && s8Val === 'typed-mid' && postHits.ok === beforeOk8 && /input|entered/i.test(s8.text) && /block|not.*submit|no.*submit/i.test(s8.text) && !s8.text.startsWith('THREW:'),
      JSON.stringify({ s8, s8Val, postDelta: postHits.ok - beforeOk8 }));

    // S9: approved click once, project partition isolation, denied permissions and download recorded for owner project.
    const tB = await openTab(`${origin}/click-page`, pB.id);
    const s9Tab = await openTab(`${origin}/click-page`, pA.id);
    const tabsMap = (ws as unknown as { tabs: Map<string, { partition: string; projectId: string }> }).tabs;
    const partA = tabsMap.get(s9Tab)!.partition;
    const partB = tabsMap.get(tB)!.partition;
    const perm = await (ws as unknown as { tabs: Map<string, { view: { webContents: Electron.WebContents } }> }).tabs.get(s9Tab)!.view.webContents.executeJavaScript('Notification.requestPermission()', true);
    const c1 = await runTool(s9Tab, 'browser_click', { selector: '#b' }, async () => true);
    const clicks = await (ws as unknown as { tabs: Map<string, { view: { webContents: Electron.WebContents } }> }).tabs.get(s9Tab)!.view.webContents.executeJavaScript('window.__clicks || 0', true);

    const artsBefore = store.listArtifacts({}).filter((a) => a.provenance.startsWith('browser-download')).length;
    await runTool(s9Tab, 'browser_click', { selector: '#dl' }, async () => true);
    let dlArts: ReturnType<RepositoryStore['listArtifacts']> = [];
    for (let i = 0; i < 50; i++) {
      dlArts = store.listArtifacts({}).filter((a) => a.provenance.startsWith('browser-download'));
      if (dlArts.length > artsBefore) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const dlArt = dlArts.find((a) => a.name.includes('report'));
    record('S9 click once, isolated project partitions, denied permissions, download artifact scoped to owner project',
      c1.text.includes('with user approval') && clicks === 1 && partA !== partB && perm === 'denied' && Boolean(dlArt && dlArt.projectId === pA.id && fs.existsSync(dlArt.canonicalPath)),
      JSON.stringify({ c1, clicks, partA, partB, perm, dlCount: dlArts.length, dlProject: dlArt?.projectId }));

    // S11: HTML5 validation blocks requestSubmit submit event -> zero POST and SUBMIT_NOT_DISPATCHED outcome.
    const s11Tab = await openTab(`${origin}/form-num`);
    await (ws as unknown as { tabs: Map<string, { view: { webContents: Electron.WebContents } }> }).tabs.get(s11Tab)!.view.webContents.executeJavaScript(`
      (() => { const f = document.getElementById('f'); if (f) { const i = f.querySelector('input'); i.type = 'number'; i.required = true; } })()`, true);
    const beforeOk11 = postHits.ok;
    const s11 = await runTool(s11Tab, 'browser_type', { selector: '#inp', text: 'not-a-number', submit: true }, async () => true);
    await new Promise((r) => setTimeout(r, 250));
    record('S11 HTML5 constraint validation failure results in zero submit POST and non-success outcome',
      s11.isError === true && postHits.ok === beforeOk11 && /validation|not dispatched|not submitted/i.test(s11.text), JSON.stringify({ s11, okDelta: postHits.ok - beforeOk11 }));

    // S12: typed text excluded from notification-bound description and sensitive URL query redacted in history.
    const approvalInfos: Array<{ description: string; argumentsSummary: string }> = [];
    const s12Tab = await openTab(`${origin}/form-ok?token=secreturltoken123&page=3#fragsecret`);
    const s12 = await ws.agentToolCall(identity, 'browser_type', { tabId: s12Tab, selector: '#inp', text: 'sensitive-typed-xyz', submit: false }, async (info) => {
      approvalInfos.push({ description: info.description, argumentsSummary: info.argumentsSummary });
      return true;
    });
    const capturedInfo = approvalInfos.at(-1) ?? null;
    const hist = ws.browserHistoryList({ projectId: pA.id }).filter((h) => h.url.includes('/form-ok'));
    const histForOurUrl = hist.find((h) => h.url.includes('token='));
    record('S12 approval notification description excludes raw typed text and history redacts sensitive URL token',
      Boolean(capturedInfo && !capturedInfo.description.includes('sensitive-typed-xyz') && !capturedInfo.description.includes('secreturltoken123') && capturedInfo.description.includes('characters') && !capturedInfo.argumentsSummary.includes('secreturltoken123') && histForOurUrl && histForOurUrl.url.includes('token=redacted') && !histForOurUrl.url.includes('fragsecret')),
      JSON.stringify({ desc: capturedInfo?.description, argsUrl: capturedInfo ? JSON.parse(capturedInfo.argumentsSummary).url : null, histUrl: histForOurUrl?.url }));


    // Ensure stale bound element does not execute after cleanup.
    const stillBound = await (ws as unknown as { tabs: Map<string, { view: { webContents: Electron.WebContents } }> }).tabs.get(s1Tab)?.view.webContents.executeJavaScript('window.__kbBoundToken ? "bound" : "clean"', true).catch(() => 'closed');
    record('S10 bound element token cleaned after tool calls', stillBound === 'clean' || stillBound === 'closed', String(stillBound));
  } catch (err) {
    record('Driver fatal error', false, String((err as Error)?.stack || err));
  } finally {
    ws.disposeAll();
    await new Promise((r) => setTimeout(r, 200));
    db.close();
    server.close();
    server.closeAllConnections?.();
    try { fs.rmSync(appDataDir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* ignore */ }
  }

  const failed = checks.filter((c) => !c.ok).length;
  process.stdout.write(`\nBROWSER_ACTION_DRIVER_SUMMARY: PASS=${checks.length - failed} FAIL=${failed}\n`);
  app.exit(failed > 0 ? 1 : 0);
}

void main().catch((err) => {
  process.stderr.write(`FATAL_DRIVER: ${String((err as Error)?.stack || err)}\n`);
  app.exit(2);
});
