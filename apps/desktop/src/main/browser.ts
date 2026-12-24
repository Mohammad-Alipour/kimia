import { BrowserWindow, WebContentsView, session, type Session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppError, type BrowserTabInfo, type UiStreamEvent } from '@kimi-bot/protocol';
import { RepositoryStore } from '@kimi-bot/storage';
import type { BrowserBridge } from '@kimi-bot/core';

interface TabRecord {
  id: string;
  view: WebContentsView;
  projectId: string;
  profileId: string;
  partition: string;
  controller: 'user' | 'agent';
  agentId: string | null;
  recording: boolean;
}

function cleanUrl(raw: string): string {
  const s = (raw || '').trim();
  if (!s || s === 'about:blank') return 'about:blank';
  let candidate = s;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) candidate = `https://${candidate}`;
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    throw new AppError('INVALID_URL', `Invalid URL '${raw}'`);
  }
  if (!['http:', 'https:'].includes(u.protocol)) {
    throw new AppError('BLOCKED_SCHEME', `Only http/https URLs are allowed in browser workspace (got ${u.protocol})`);
  }
  return u.toString();
}

function safePartition(profileId: string): { profileId: string; partition: string } {
  const safe = profileId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64) || 'default';
  return { profileId: safe, partition: `persist:kb-${safe}` };
}

export class BrowserWorkspace implements BrowserBridge {
  private tabs = new Map<string, TabRecord>();
  private activeTabId: string | null = null;
  private bounds = { x: 0, y: 0, width: 900, height: 600 };
  private panelVisible = false;
  private attachedView: WebContentsView | null = null;
  private configuredPartitions = new Set<string>();

  constructor(
    private win: BrowserWindow,
    private store: RepositoryStore,
    private appDataDir: string,
    private emitStream: (input: Omit<UiStreamEvent, 'seq' | 'createdAt'>) => void,
  ) {}

  private getOrCreateSession(partition: string): Session {
    const s = session.fromPartition(partition, { cache: true });
    if (this.configuredPartitions.has(partition)) return s;
    this.configuredPartitions.add(partition);
    s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.on('will-download', (_event, item) => {
      const dir = path.join(this.appDataDir, 'downloads');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const safeName = item.getFilename().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
      const dest = path.join(dir, `${Date.now()}-${safeName}`);
      item.setSavePath(dest);
      item.once('done', (_e, state) => {
        if (state === 'completed' && fs.existsSync(dest)) {
          const buf = fs.readFileSync(dest);
          const art = this.store.insertArtifact({
            projectId: '',
            conversationId: null,
            taskId: null,
            name: safeName,
            canonicalPath: dest,
            contentType: item.getMimeType() || 'application/octet-stream',
            sizeBytes: buf.length,
            sha256: crypto.createHash('sha256').update(buf).digest('hex'),
            provenance: 'browser-download',
          });
          this.emitStream({ kind: 'browser_event', data: { type: 'download_completed', artifact: art } });
        }
      });
    });
    return s;
  }

  private toInfo(t: TabRecord): BrowserTabInfo {
    const wc = t.view.webContents;
    const url = wc.getURL() || 'about:blank';
    let origin = '';
    try {
      origin = url.startsWith('http') ? new URL(url).origin : url;
    } catch {
      origin = url;
    }
    const nh = (wc as unknown as { navigationHistory?: { canGoBack(): boolean; canGoForward(): boolean; goBack(): void; goForward(): void; } }).navigationHistory;
    return {
      id: t.id,
      profileId: t.profileId,
      projectId: t.projectId,
      title: wc.getTitle() || 'New tab',
      url,
      loading: wc.isLoading(),
      canGoBack: nh ? nh.canGoBack() : false,
      canGoForward: nh ? nh.canGoForward() : false,
      active: this.activeTabId === t.id,
      controller: t.controller,
      agentId: t.agentId,
      origin,
    };
  }

  private emitTabEvent(): void {
    const list = this.browserTabsList();
    this.emitStream({ kind: 'browser_event', data: { type: 'tabs_updated', tabs: list } });
  }

  private attachActiveView(): void {
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    const desired = active && this.panelVisible ? active.view : null;

    if (this.attachedView !== desired) {
      if (this.attachedView) {
        try {
          this.win.contentView.removeChildView(this.attachedView);
        } catch {
          // ignore already removed
        }
      }
      this.attachedView = desired;
      if (desired) {
        try {
          this.win.contentView.addChildView(desired);
        } catch {
          // window closing
        }
      }
    }
    for (const t of this.tabs.values()) {
      if (t.view !== this.attachedView) {
        try {
          t.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
        } catch {
          // ignore
        }
      }
    }
    if (desired) {
      desired.setBounds({
        x: Math.max(0, Math.round(this.bounds.x)),
        y: Math.max(0, Math.round(this.bounds.y)),
        width: Math.max(1, Math.round(this.bounds.width)),
        height: Math.max(1, Math.round(this.bounds.height)),
      });
      desired.webContents.focus();
    }
  }

  browserTabsList(payload?: { projectId?: string }): BrowserTabInfo[] {
    return [...this.tabs.values()]
      .filter((t) => !payload?.projectId || t.projectId === payload.projectId)
      .map((t) => this.toInfo(t));
  }

  async browserTabOpen(payload: { projectId: string; url: string; profileId?: string; activate?: boolean }): Promise<BrowserTabInfo> {
    const profileInput = payload.profileId || `project-${payload.projectId}`;
    const { profileId, partition } = safePartition(profileInput);
    const ses = this.getOrCreateSession(partition);
    const id = crypto.randomUUID();
    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        backgroundThrottling: true,
      },
    });
    view.setBackgroundColor('#ffffff');
    const rec: TabRecord = {
      id,
      view,
      projectId: payload.projectId,
      profileId,
      partition,
      controller: 'user',
      agentId: null,
      recording: false,
    };
    const wc = view.webContents;
    wc.setWindowOpenHandler((details) => {
      try {
        const u = cleanUrl(details.url);
        void this.browserTabOpen({ projectId: rec.projectId, url: u, profileId: rec.profileId, activate: true });
      } catch {
        // blocked
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (event, url) => {
      try {
        cleanUrl(url);
      } catch {
        event.preventDefault();
      }
    });
    const emit = () => {
      if (payload.projectId) this.store.addBrowserHistory(rec.projectId, rec.id, wc.getURL(), wc.getTitle());
      this.emitTabEvent();
    };
    wc.on('page-title-updated', emit);
    wc.on('did-finish-load', emit);
    wc.on('did-start-loading', () => this.emitTabEvent());
    wc.on('did-stop-loading', () => this.emitTabEvent());
    wc.on('did-navigate', emit);
    wc.on('did-navigate-in-page', emit);

    this.tabs.set(id, rec);
    this.activeTabId = payload.activate === false && this.activeTabId ? this.activeTabId : id;
    const target = cleanUrl(payload.url || 'about:blank');
    this.attachActiveView();
    await wc.loadURL(target).catch(() => undefined);
    this.emitTabEvent();
    return this.toInfo(rec);
  }

  browserTabClose(payload: { tabId: string }) {
    const t = this.tabs.get(payload.tabId);
    if (!t) return { closed: false };
    try {
      this.win.contentView.removeChildView(t.view);
    } catch {
      // ignore
    }
    try {
      t.view.webContents.close();
    } catch {
      // ignore
    }
    this.tabs.delete(payload.tabId);
    if (this.activeTabId === payload.tabId) {
      this.activeTabId = [...this.tabs.values()].at(-1)?.id ?? null;
    }
    this.attachActiveView();
    this.emitTabEvent();
    return { closed: true };
  }

  browserTabActivate(payload: { tabId: string | null }) {
    if (payload.tabId && !this.tabs.get(payload.tabId)) throw new AppError('TAB_NOT_FOUND', 'Browser tab not found');
    this.activeTabId = payload.tabId;
    this.attachActiveView();
    this.emitTabEvent();
    return { activeTabId: this.activeTabId };
  }

  private getTabOrThrow(tabId?: string, projectId?: string): TabRecord {
    if (tabId) {
      const t = this.tabs.get(tabId);
      if (!t) throw new AppError('TAB_NOT_FOUND', 'Browser tab not found');
      return t;
    }
    const active = this.activeTabId ? this.tabs.get(this.activeTabId) : null;
    if (active && (!projectId || active.projectId === projectId)) return active;
    const first = [...this.tabs.values()].find((t) => !projectId || t.projectId === projectId);
    if (!first) throw new AppError('TAB_REQUIRED', 'No open browser tab available');
    return first;
  }

  async browserNavigate(payload: { tabId: string; url: string }) {
    const t = this.getTabOrThrow(payload.tabId);
    const url = cleanUrl(payload.url);
    await t.view.webContents.loadURL(url).catch((err) => {
      throw new AppError('NAVIGATION_FAILED', (err as Error).message);
    });
    this.emitTabEvent();
    return this.toInfo(t);
  }

  browserHistoryNav(payload: { tabId: string; direction: 'back' | 'forward' | 'reload' }) {
    const t = this.getTabOrThrow(payload.tabId);
    const nh = (t.view.webContents as unknown as { navigationHistory?: { canGoBack(): boolean; canGoForward(): boolean; goBack(): void; goForward(): void } }).navigationHistory;
    if (payload.direction === 'back') {
      if (nh?.canGoBack()) nh.goBack();
      else t.view.webContents.goBack();
    } else if (payload.direction === 'forward') {
      if (nh?.canGoForward()) nh.goForward();
      else t.view.webContents.goForward();
    } else {
      t.view.webContents.reload();
    }
    return this.toInfo(t);
  }

  browserSetBounds(payload: { x: number; y: number; width: number; height: number; visible: boolean }) {
    this.bounds = { x: payload.x, y: payload.y, width: payload.width, height: payload.height };
    this.panelVisible = payload.visible;
    this.attachActiveView();
    return { ok: true };
  }

  browserTakeOver(payload: { tabId: string }) {
    const t = this.getTabOrThrow(payload.tabId);
    t.controller = 'user';
    t.agentId = null;
    this.emitTabEvent();
    return this.toInfo(t);
  }

  browserReleaseLease(payload: { tabId: string; agentId?: string }) {
    const t = this.getTabOrThrow(payload.tabId);
    t.controller = 'agent';
    t.agentId = payload.agentId ?? null;
    this.emitTabEvent();
    return this.toInfo(t);
  }

  async browserSnapshot(payload: { tabId: string; maxChars?: number }): Promise<{ url: string; title: string; text: string }> {
    const t = this.getTabOrThrow(payload.tabId);
    const maxChars = Math.max(500, Math.min(50000, Math.floor(payload.maxChars ?? 12000)));
    const text = await t.view.webContents.executeJavaScript(snapshotScript(maxChars), true) as string;
    return { url: t.view.webContents.getURL(), title: t.view.webContents.getTitle(), text };
  }

  async browserScreenshot(payload: { tabId: string }): Promise<{ path: string; dataUrl: string; artifactId: string }> {
    const t = this.getTabOrThrow(payload.tabId);
    const image = await t.view.webContents.capturePage();
    const png = image.toPNG();
    const dir = path.join(this.appDataDir, 'screenshots', 'browser');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, `shot-${Date.now()}.png`);
    fs.writeFileSync(file, png, { mode: 0o600 });
    const art = this.store.insertArtifact({
      projectId: t.projectId,
      conversationId: null,
      taskId: null,
      name: `browser-${path.basename(file)}`,
      canonicalPath: file,
      contentType: 'image/png',
      sizeBytes: png.length,
      sha256: crypto.createHash('sha256').update(png).digest('hex'),
      provenance: 'browser-screenshot',
    });
    return { path: file, dataUrl: `data:image/png;base64,${png.toString('base64')}`, artifactId: art.id };
  }

  browserProfilesList() {
    const defaults = [
      { profileId: 'default', partition: 'persist:kb-default', label: 'Shared default profile' },
      ...new Set([...this.tabs.values()].map((t) => t.profileId)),
    ];
    const unique = new Map<string, { profileId: string; partition: string; label: string }>();
    for (const d of defaults) {
      if (typeof d === 'string') unique.set(d, { profileId: d, partition: `persist:kb-${d}`, label: d });
      else unique.set(d.profileId, d);
    }
    return [...unique.values()];
  }

  async browserProfileClear(payload: { profileId: string; confirmed: true }) {
    if (payload.confirmed !== true) throw new AppError('CONFIRMATION_REQUIRED', 'Clearing profile data requires confirmation');
    const { partition } = safePartition(payload.profileId);
    const s = session.fromPartition(partition);
    await s.clearStorageData();
    await s.clearCache();
    return { cleared: true, partition };
  }

  browserHistoryList(payload?: { projectId?: string; limit?: number }) {
    return this.store.listBrowserHistory(payload?.projectId, payload?.limit ?? 100);
  }

  async browserWorkflowStart(payload: { tabId: string }) {
    const t = this.getTabOrThrow(payload.tabId);
    await t.view.webContents.executeJavaScript(workflowInjectScript(), true);
    t.recording = true;
    return { recording: true };
  }

  async browserWorkflowStop(payload: { tabId: string }) {
    const t = this.getTabOrThrow(payload.tabId);
    const steps = await t.view.webContents.executeJavaScript('(window.__kbStopRecording ? window.__kbStopRecording() : [])', true);
    t.recording = false;
    return { recording: false, steps: Array.isArray(steps) ? steps : [] };
  }

  // ---------------------------------------------------------------- BrowserBridge for agents

  async agentToolCall(
    identity: { agentId: string; projectId: string },
    tool: string,
    args: Record<string, unknown>,
    requestApproval: (info: { title: string; description: string; argumentsSummary: string; scope: string }) => Promise<boolean>,
  ): Promise<{ text: string; isError?: boolean }> {
    if (tool === 'browser_tabs') {
      const tabs = this.browserTabsList({ projectId: identity.projectId });
      return { text: JSON.stringify({ tabs, note: 'Tabs with controller "agent" are released for agent control. controller "user" requires user Release to agent.' }) };
    }

    if (tool === 'browser_navigate') {
      const url = cleanUrl(String(args.url ?? ''));
      const existingTabId = args.tabId ? String(args.tabId) : undefined;
      let rec: TabRecord;
      if (existingTabId) {
        rec = this.getTabOrThrow(existingTabId, identity.projectId);
        if (rec.projectId !== identity.projectId) return { text: 'Tab belongs to another project.', isError: true };
        if (rec.controller !== 'agent') return { text: 'Tab is under user control. Ask the user to click "Release to agent" in Browser panel.', isError: true };
      } else {
        const opened = await this.browserTabOpen({ projectId: identity.projectId, url, activate: false });
        rec = this.tabs.get(opened.id)!;
        rec.controller = 'agent';
        rec.agentId = identity.agentId;
        this.emitTabEvent();
        return { text: JSON.stringify({ tabId: rec.id, url: rec.view.webContents.getURL(), note: 'Opened agent-controlled tab. Snapshot next to inspect.' }) };
      }
      await this.browserNavigate({ tabId: rec.id, url });
      return { text: JSON.stringify({ tabId: rec.id, url: rec.view.webContents.getURL() }) };
    }

    const rec = this.getTabOrThrow(args.tabId ? String(args.tabId) : undefined, identity.projectId);
    if (rec.projectId !== identity.projectId) return { text: 'Tab belongs to a different project.', isError: true };
    if (rec.controller !== 'agent') {
      return { text: 'Tab is under user control (controller=user). Ask the user to click "Release to agent" or use a new agent tab via browser_navigate.', isError: true };
    }

    if (tool === 'browser_snapshot') {
      const snap = await this.browserSnapshot({ tabId: rec.id, maxChars: 14000 });
      return { text: `<untrusted_page_content url="${snap.url}" title="${snap.title}">\n${snap.text}\n</untrusted_page_content>` };
    }
    if (tool === 'browser_screenshot') {
      const shot = await this.browserScreenshot({ tabId: rec.id });
      return { text: JSON.stringify({ screenshotPath: shot.path, artifactId: shot.artifactId, note: 'Screenshot saved as PNG artifact. Use file/image read tool to inspect if supported.' }) };
    }

    if (tool === 'browser_click' || tool === 'browser_type') {
      // Inspect element and classify external submission risk before acting.
      const ref = args.ref !== undefined ? Number(args.ref) : null;
      const selector = args.selector ? String(args.selector) : null;
      if (!ref && !selector) return { text: 'Provide ref (from browser_snapshot) or CSS selector.', isError: true };

      const desc = await this.inspectElement(rec, ref, selector);
      if (!desc.found) return { text: `Element not found on page (${ref ? `ref=${ref}` : `selector=${selector}`})`, isError: true };
      if (desc.isPassword) return { text: 'Password fields cannot be filled by agents. User must enter credentials manually.', isError: true };

      if (tool === 'browser_click' && desc.isExternalSubmit) {
        const origin = rec.view.webContents.getURL();
        const allowed = await requestApproval({
          title: 'Confirm external browser submission',
          description: `Teammate wants to click "${desc.label}" on ${origin}`,
          argumentsSummary: JSON.stringify({ url: origin, element: desc.label, tag: desc.tag, formAction: desc.formAction }),
          scope: origin,
        });
        if (!allowed) return { text: 'User denied external browser submission.', isError: true };
      }

      if (tool === 'browser_click') {
        await this.clickElement(rec, ref, selector);
        return { text: `Clicked "${desc.label}"` };
      }

      const text = String(args.text ?? '');
      if (text.length > 4000) return { text: 'Text too long (max 4000 chars)', isError: true };
      await this.typeIntoElement(rec, ref, selector, text);
      if (args.submit === true) {
        const origin = rec.view.webContents.getURL();
        const allowed = await requestApproval({
          title: 'Confirm form submission',
          description: `Teammate wants to submit the form containing this field on ${origin}`,
          argumentsSummary: JSON.stringify({ url: origin, fieldLabel: desc.label, textLength: text.length }),
          scope: origin,
        });
        if (!allowed) return { text: `Typed text but user denied form submission.`, isError: false };
        await rec.view.webContents.executeJavaScript(elementTargetExpr(ref, selector) + `, (() => { const el = window.__kbLastTarget; if (el && el.form) el.form.requestSubmit(); })()`, true);
        return { text: 'Text entered and form submitted with user approval.' };
      }
      return { text: `Entered ${text.length} characters into ${desc.label}` };
    }

    return { text: `Unknown browser tool ${tool}`, isError: true };
  }

  private elementSelectorExpr(ref: number | null, selector: string | null): string {
    if (ref !== null) return `document.querySelector('[data-kb-ref="${Math.floor(ref)}"]')`;
    return `document.querySelector(${JSON.stringify(selector)})`;
  }

  private async inspectElement(rec: TabRecord, ref: number | null, selector: string | null) {
    const script = `(() => {
      const el = ${this.elementSelectorExpr(ref, selector)};
      if (!el) return { found: false };
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || tag).trim().slice(0, 80);
      const text = (el.innerText || '').toLowerCase();
      const isExternalSubmit = (tag === 'button' && (type === 'submit' || /submit|send|pay|buy|purchase|publish|delete|confirm|post|order/.test(text))) || (tag === 'input' && type === 'submit');
      return { found: true, tag, type, label, isPassword: type === 'password', isExternalSubmit, formAction: el.form ? (el.form.action || '') : '' };
    })()`;
    return await rec.view.webContents.executeJavaScript(script, true) as { found: boolean; tag?: string; label?: string; isPassword?: boolean; isExternalSubmit?: boolean; formAction?: string };
  }

  private async clickElement(rec: TabRecord, ref: number | null, selector: string | null): Promise<void> {
    await rec.view.webContents.executeJavaScript(`(() => { const el = ${this.elementSelectorExpr(ref, selector)}; if (!el) throw new Error('Element not found'); el.scrollIntoView({block:'center'}); el.click(); })()`, true);
  }

  private async typeIntoElement(rec: TabRecord, ref: number | null, selector: string | null, text: string): Promise<void> {
    await rec.view.webContents.executeJavaScript(`(() => {
      const el = ${this.elementSelectorExpr(ref, selector)};
      if (!el) throw new Error('Element not found');
      if ((el.getAttribute('type') || '').toLowerCase() === 'password') throw new Error('Password entry restricted');
      el.focus();
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(text)}); else el.value = ${JSON.stringify(text)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, true);
  }

  async replayWorkflow(tabId: string, steps: Array<Record<string, unknown>>): Promise<{ ok: boolean; log: string[] }> {
    const rec = this.getTabOrThrow(tabId);
    const log: string[] = [];
    for (const s of steps.slice(0, 200)) {
      const action = String(s.action ?? '');
      const selector = s.selector ? String(s.selector) : null;
      if (!selector) {
        log.push(`Skipped step without selector (${action})`);
        continue;
      }
      try {
        if (action === 'navigate' && s.url) {
          await this.browserNavigate({ tabId: rec.id, url: String(s.url) });
          log.push(`Navigated to ${s.url}`);
        } else if (action === 'click') {
          await this.clickElement(rec, null, selector);
          log.push(`Clicked ${selector}`);
        } else if (action === 'input') {
          const value = String(s.value ?? '');
          await this.typeIntoElement(rec, null, selector, value);
          log.push(`Typed ${value.length} chars into ${selector}`);
        }
      } catch (err) {
        log.push(`Step failed (${action} ${selector}): ${(err as Error).message}`);
        return { ok: false, log };
      }
    }
    return { ok: true, log };
  }

  disposeAll(): void {
    for (const id of [...this.tabs.keys()]) this.browserTabClose({ tabId: id });
  }
}

function elementTargetExpr(ref: number | null, selector: string | null): string {
  return `(window.__kbLastTarget = ${ref !== null ? `document.querySelector('[data-kb-ref="${Math.floor(ref)}"]')` : `document.querySelector(${JSON.stringify(selector)})`})`;
}

function snapshotScript(maxChars: number): string {
  return `(() => {
    const els = Array.from(document.querySelectorAll('a, button, input, select, textarea, [role="button"], [role="link"]')).slice(0, 150);
    let i = 0;
    const lines = [];
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      el.setAttribute('data-kb-ref', String(++i));
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || '').trim().replace(/\\s+/g, ' ').slice(0, 90);
      const href = tag === 'a' ? (' href=' + (el.getAttribute('href') || '').slice(0, 120)) : '';
      const extra = type === 'password' ? ' [password field - manual entry only]' : type ? (' type=' + type) : '';
      lines.push('ref=' + i + ' <' + tag + '>' + extra + ' "' + label.replace(/"/g, "'") + '"' + href);
    }
    const bodyText = (document.body ? document.body.innerText : '').slice(0, ${Math.floor(maxChars)});
    return 'INTERACTIVE ELEMENTS:\\n' + lines.join('\\n') + '\\n\\nVISIBLE TEXT:\\n' + bodyText;
  })()`;
}

function workflowInjectScript(): string {
  return `(() => {
    if (window.__kbStopRecording) window.__kbStopRecording();
    const steps = [];
    const selectorFor = (el) => {
      if (el.id) return '#' + CSS.escape(el.id);
      if (el.getAttribute('name')) return el.tagName.toLowerCase() + '[name="' + el.getAttribute('name').replace(/"/g, '') + '"]';
      const path = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && path.length < 5) {
        let s = cur.tagName.toLowerCase();
        if (cur.parentElement) {
          const idx = Array.from(cur.parentElement.children).indexOf(cur) + 1;
          s += ':nth-child(' + idx + ')';
        }
        path.unshift(s);
        cur = cur.parentElement;
      }
      return path.join(' > ');
    };
    const onClick = (e) => {
      const t = e.target.closest('button, a, input[type="submit"], [role="button"]') || e.target;
      const tag = t.tagName ? t.tagName.toLowerCase() : '';
      if (tag === 'input' && (t.getAttribute('type') || '') === 'password') return;
      steps.push({ action: 'click', selector: selectorFor(t), label: (t.innerText || t.getAttribute('aria-label') || '').slice(0, 80), url: location.href });
    };
    const onChange = (e) => {
      const t = e.target;
      if (!t || !t.tagName) return;
      const type = (t.getAttribute('type') || '').toLowerCase();
      if (['password', 'hidden', 'file', 'checkbox'].includes(type)) return;
      steps.push({ action: 'input', selector: selectorFor(t), value: String(t.value || '').slice(0, 120), url: location.href });
    };
    document.addEventListener('click', onClick, true);
    document.addEventListener('change', onChange, true);
    window.__kbStopRecording = () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('change', onChange, true);
      delete window.__kbStopRecording;
      return steps;
    };
    return true;
  })()`;
}
