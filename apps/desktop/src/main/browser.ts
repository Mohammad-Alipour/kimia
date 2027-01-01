import { BrowserWindow, WebContentsView, session, type Session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AppError, type BrowserTabInfo, type UiStreamEvent } from '@kimi-bot/protocol';
import { RepositoryStore } from '@kimi-bot/storage';
import {
  checkAgentTabOwnership,
  classifyBrowserClickApproval,
  classifyBrowserTypeApproval,
  normalizeApprovalUrl,
  presentBrowserSubmitOutcome,
  recordBrowserDownloadArtifact,
  sanitizeUrlForStorage,
  verifyPostApprovalExecution,
  type BrowserBridge,
  type BrowserElementDescriptor,
} from '@kimi-bot/core';

interface TabRecord {
  id: string;
  view: WebContentsView;
  projectId: string;
  profileId: string;
  partition: string;
  controller: 'user' | 'agent';
  agentId: string | null;
  recording: boolean;
  leaseEpoch: number;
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
  private safetyHooks: { isEmergencyStopped: () => boolean } = { isEmergencyStopped: () => false };

  setSafetyHooks(hooks: { isEmergencyStopped: () => boolean }): void {
    this.safetyHooks = hooks;
  }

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
    s.on('will-download', (_event, item, wc) => {
      const ownerTab = [...this.tabs.values()].find((tab) => tab.view.webContents === wc);
      if (!ownerTab || !ownerTab.projectId) {
        item.cancel();
        return;
      }
      const dir = path.join(this.appDataDir, 'downloads', ownerTab.projectId);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const safeName = item.getFilename().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || 'download';
      const dest = path.join(dir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${safeName}`);
      item.setSavePath(dest);
      item.once('done', (_e, state) => {
        try {
          if (state === 'completed') {
            const art = recordBrowserDownloadArtifact(this.store, {
              projectId: ownerTab.projectId,
              tabId: ownerTab.id,
              filePath: dest,
              fileName: safeName,
              mimeType: item.getMimeType(),
            });
            this.store.addAudit({ projectId: ownerTab.projectId, actionClass: 'browser_download', target: art.name, outcome: 'completed', metadata: { artifactId: art.id, tabId: ownerTab.id } });
            this.emitStream({ kind: 'browser_event', projectId: ownerTab.projectId, data: { type: 'download_completed', artifact: art } });
          } else {
            try { fs.rmSync(dest, { force: true }); } catch { /* ignore partial cleanup */ }
            this.emitStream({ kind: 'browser_event', projectId: ownerTab.projectId, data: { type: 'download_cancelled', fileName: safeName, state } });
          }
        } catch (err) {
          try {
            this.store.addAudit({ projectId: ownerTab.projectId, actionClass: 'browser_download', target: safeName, outcome: 'failed', metadata: { message: (err as Error).message.slice(0, 200) } });
          } catch { /* audit best-effort */ }
          this.emitStream({ kind: 'browser_event', projectId: ownerTab.projectId, data: { type: 'download_failed', fileName: safeName, error: (err as Error).message } });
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
        backgroundThrottling: false,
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
      leaseEpoch: 0,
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
      if (payload.projectId) this.store.addBrowserHistory(rec.projectId, rec.id, sanitizeUrlForStorage(wc.getURL()), wc.getTitle());
      this.emitTabEvent();
    };
    wc.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        rec.leaseEpoch++;
        void this.clearAnyBoundElement(rec);
      }
    });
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
    t.leaseEpoch++;
    void this.clearAnyBoundElement(t);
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
    t.leaseEpoch++;
    t.controller = 'user';
    t.agentId = null;
    void this.clearAnyBoundElement(t);
    this.emitTabEvent();
    return this.toInfo(t);
  }

  browserReleaseLease(payload: { tabId: string; agentId?: string }) {
    const t = this.getTabOrThrow(payload.tabId);
    t.leaseEpoch++;
    t.controller = 'agent';
    t.agentId = payload.agentId ?? null;
    void this.clearAnyBoundElement(t);
    this.emitTabEvent();
    return this.toInfo(t);
  }

  stopAllAgentLeases(): void {
    for (const t of this.tabs.values()) {
      t.leaseEpoch++;
      if (t.controller === 'agent') {
        t.controller = 'user';
        t.agentId = null;
      }
      void this.clearAnyBoundElement(t);
    }
    this.emitTabEvent();
  }

  async browserSnapshot(payload: { tabId: string; maxChars?: number }): Promise<{ url: string; title: string; text: string }> {
    const t = this.getTabOrThrow(payload.tabId);
    const maxChars = Math.max(500, Math.min(50000, Math.floor(payload.maxChars ?? 12000)));
    const text = await t.view.webContents.executeJavaScript(snapshotScript(maxChars), true) as string;
    return { url: t.view.webContents.getURL(), title: t.view.webContents.getTitle(), text };
  }

  async browserScreenshot(payload: { tabId: string }): Promise<{ path: string; dataUrl: string; artifactId: string }> {
    const t = this.getTabOrThrow(payload.tabId);
    const orig = t.view.getBounds();
    const needsSize = orig.width < 50 || orig.height < 50;
    if (needsSize) t.view.setBounds({ x: -10000, y: 0, width: 1280, height: 800 });

    let png: Buffer | null = null;
    const dbg = t.view.webContents.debugger;
    let attachedByUs = false;
    try {
      if (!dbg.isAttached()) { dbg.attach('1.3'); attachedByUs = true; }
      const res = (await Promise.race([
        dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('CDP screenshot timed out')), 5000)),
      ])) as { data?: string };
      if (res?.data) png = Buffer.from(res.data, 'base64');
    } catch {
      png = null;
    } finally {
      if (attachedByUs && dbg.isAttached()) {
        try { dbg.detach(); } catch { /* ignore */ }
      }
      if (needsSize) {
        try { t.view.setBounds(orig); } catch { /* ignore */ }
      }
    }

    if (!png || png.length === 0) {
      // Fallback bounded capturePage when CDP debugger is unavailable.
      const img = await Promise.race([
        t.view.webContents.capturePage(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('capturePage timed out')), 3000)),
      ]);
      if (img.isEmpty()) throw new AppError('SCREENSHOT_EMPTY', 'Browser page did not produce pixels for screenshot');
      png = img.toPNG();
    }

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
    if (this.safetyHooks.isEmergencyStopped()) return { text: 'Emergency Stop is active; browser agent actions are disabled.', isError: true };
    if (tool === 'browser_tabs') {
      const tabs = this.browserTabsList({ projectId: identity.projectId });
      return { text: JSON.stringify({ tabs, note: 'Tabs must have controller "agent" and be leased to your agentId (or unclaimed released lease) before you can act.' }) };
    }

    if (tool === 'browser_navigate') {
      const url = cleanUrl(String(args.url ?? ''));
      const existingTabId = args.tabId ? String(args.tabId) : undefined;
      if (existingTabId) {
        const rec = this.tabs.get(existingTabId) ?? null;
        const own = checkAgentTabOwnership(identity, rec ? { id: rec.id, projectId: rec.projectId, controller: rec.controller, agentId: rec.agentId, url: rec.view.webContents.getURL() } : null);
        if (!own.ok) return { text: own.reason!, isError: true };
        if (!rec!.agentId) { rec!.agentId = identity.agentId; }
        await this.browserNavigate({ tabId: rec!.id, url });
        const recAfter = this.tabs.get(rec!.id);
        if (!recAfter) return { text: 'Tab closed during navigation.', isError: true };
        return { text: JSON.stringify({ tabId: recAfter.id, url: recAfter.view.webContents.getURL() }) };
      }
      const opened = await this.browserTabOpen({ projectId: identity.projectId, url, activate: false });
      const rec = this.tabs.get(opened.id);
      if (rec) { rec.controller = 'agent'; rec.agentId = identity.agentId; this.emitTabEvent(); }
      return { text: JSON.stringify({ tabId: opened.id, url: rec?.view.webContents.getURL() ?? url, note: 'Opened agent-controlled tab leased to your agentId.' }) };
    }

    const rec = this.tabs.get(args.tabId ? String(args.tabId) : this.resolveDefaultTabId(identity.projectId)) ?? null;
    const own = checkAgentTabOwnership(identity, rec ? { id: rec.id, projectId: rec.projectId, controller: rec.controller, agentId: rec.agentId, url: rec.view.webContents.getURL() } : null);
    if (!own.ok) return { text: own.reason!, isError: true };
    if (!rec!.agentId) rec!.agentId = identity.agentId; // claim released shared lease atomically on first use

    if (tool === 'browser_snapshot') {
      const snap = await this.browserSnapshot({ tabId: rec!.id, maxChars: 14000 });
      return { text: `<untrusted_page_content url="${snap.url}" title="${snap.title}">\n${snap.text}\n</untrusted_page_content>` };
    }
    if (tool === 'browser_screenshot') {
      const shot = await this.browserScreenshot({ tabId: rec!.id });
      return { text: JSON.stringify({ screenshotPath: shot.path, artifactId: shot.artifactId, note: 'Screenshot saved as PNG artifact.' }) };
    }

    if (tool === 'browser_click' || tool === 'browser_type') {
      const ref = args.ref !== undefined ? Number(args.ref) : null;
      const selector = args.selector ? String(args.selector) : null;
      if (!ref && !selector) return { text: 'Provide ref (from browser_snapshot) or CSS selector.', isError: true };

      const text = tool === 'browser_type' ? String(args.text ?? '') : '';
      if (text.length > 4000) return { text: 'Text too long (max 4000 chars)', isError: true };

      const bindToken = crypto.randomUUID();
      const leaseEpochAtStart = rec!.leaseEpoch;
      const isTabAlive = (t: TabRecord | null): t is TabRecord => this.isTabAliveTab(t);
      const leaseStillValid = () => {
        const cur = this.tabs.get(rec!.id) ?? null;
        if (!isTabAlive(cur)) return false;
        if (cur.leaseEpoch !== leaseEpochAtStart || this.safetyHooks.isEmergencyStopped()) return false;
        const ownNow = checkAgentTabOwnership(identity, { id: cur.id, projectId: cur.projectId, controller: cur.controller, agentId: cur.agentId, url: cur.view.webContents.getURL() });
        return ownNow.ok;
      };

      try {
        // Bind the exact DOM node now; both inspection and post-approval execution use this exact node reference.
        const desc = await this.inspectAndBindElement(rec!, ref, selector, bindToken);
        if (!desc.found) return { text: `Element not found on page (${ref ? `ref=${ref}` : `selector=${selector}`})`, isError: true };
        if (desc.isPassword) return { text: 'Password fields cannot be filled by agents. User must enter credentials manually.', isError: true };

        const submitRequested = tool === 'browser_type' && args.submit === true;
        if (submitRequested && !desc.inForm && !desc.formAction) {
          return { text: 'Target field is not associated with a form; refused to type or submit so nothing was typed or falsely reported as submitted.', isError: true };
        }

        const beforeUrl = rec!.view.webContents.getURL();
        const safeBeforeUrl = sanitizeUrlForStorage(beforeUrl);
        const policy = tool === 'browser_click'
          ? classifyBrowserClickApproval(desc)
          : classifyBrowserTypeApproval(submitRequested);

        if (policy.requiresApproval) {
          const textSha256 = tool === 'browser_type' ? crypto.createHash('sha256').update(text, 'utf8').digest('hex') : null;
          const allowed = await requestApproval({
            title: tool === 'browser_click' ? 'Approve browser action' : 'Confirm form submission',
            description: tool === 'browser_click'
              ? `Teammate wants to click "${desc.label}" (${policy.reason}) on ${safeBeforeUrl}`
              : `Teammate wants to type ${text.length} characters into "${desc.label}"${submitRequested ? ' and submit form' : ''} on ${safeBeforeUrl}`,
            argumentsSummary: JSON.stringify({
              url: safeBeforeUrl, element: desc.label, tag: desc.tag, type: desc.type, inForm: desc.inForm,
              formAction: desc.formAction ? sanitizeUrlForStorage(desc.formAction) : '', formMethod: desc.formMethod || '', formTarget: desc.formTarget || '',
              policyReason: policy.reason, textLength: text.length, textSha256, textPreview: text ? text.slice(0, 100) : undefined,
            }),
            scope: beforeUrl,
          });
          if (!allowed) return { text: 'User denied this browser action.', isError: true };

          const recAfter = this.tabs.get(rec!.id) ?? null;
          const afterDesc = recAfter && isTabAlive(recAfter) ? await this.readBoundElementDescriptor(recAfter, bindToken).catch(() => null) : null;
          const recNowAfterRead = this.tabs.get(rec!.id) ?? null;
          const post = verifyPostApprovalExecution({
            identity,
            tabAfter: isTabAlive(recNowAfterRead) ? { id: recNowAfterRead.id, projectId: recNowAfterRead.projectId, controller: recNowAfterRead.controller, agentId: recNowAfterRead.agentId, url: recNowAfterRead.view.webContents.getURL() } : null,
            beforeUrl,
            approvedScope: beforeUrl,
            beforeDesc: desc,
            afterDesc,
            emergencyStopped: this.safetyHooks.isEmergencyStopped(),
          });
          if (!leaseStillValid() || !post.ok) {
            return { text: !post.ok ? post.reason! : 'Lease, ownership or emergency stop state changed while awaiting approval; action aborted.', isError: true };
          }
          if (tool === 'browser_type' && (textSha256 === null || crypto.createHash('sha256').update(text, 'utf8').digest('hex') !== textSha256)) {
            return { text: 'Typed text changed after approval; action aborted.', isError: true };
          }
        } else if (!leaseStillValid()) {
          return { text: 'Lease or emergency-stop state changed before action execution; browser action aborted.', isError: true };
        }

        if (tool === 'browser_click') {
          try {
            const clickRes = await this.runBoundElementAction(rec!, bindToken, 'click', '', { tag: desc.tag, label: desc.label, formAction: desc.formAction });
            if (!clickRes.ok) return { text: clickRes.reason || 'Click aborted before execution.', isError: true };
          } catch (err) {
            return { text: `Click could not be executed on current page: ${String((err as Error)?.message || err).slice(0, 160)}`, isError: true };
          }
          return { text: `Clicked "${desc.label}"${policy.requiresApproval ? ' with user approval' : ''}` };
        }

        try {
          const typeRes = await this.runBoundElementAction(rec!, bindToken, 'type', text);
          if (!typeRes.ok) return { text: typeRes.reason || 'Typing aborted before input.', isError: true };
        } catch (err) {
          return { text: `Typing failed before any form submission: ${String((err as Error)?.message || err).slice(0, 160)}`, isError: true };
        }

        if (!submitRequested) {
          return { text: `Entered ${text.length} characters into ${desc.label}` };
        }

        // After typing: recheck ownership, lease epoch, stop state, scope URL and bound descriptor right before requesting submission.
        const midDesc = await this.readBoundElementDescriptor(rec!, bindToken).catch(() => null);
        const recNow = this.tabs.get(rec!.id) ?? null;
        const midCheck = verifyPostApprovalExecution({
          identity,
          tabAfter: isTabAlive(recNow) ? { id: recNow.id, projectId: recNow.projectId, controller: recNow.controller, agentId: recNow.agentId, url: recNow.view.webContents.getURL() } : null,
          beforeUrl,
          approvedScope: beforeUrl,
          beforeDesc: desc,
          afterDesc: midDesc,
          emergencyStopped: this.safetyHooks.isEmergencyStopped(),
        });
        if (!leaseStillValid() || !midCheck.ok || !midDesc) {
          const reason = !leaseStillValid()
            ? 'lease ownership, takeover or emergency stop state changed after typing'
            : (midCheck.reason || 'target element or form descriptor changed after typing');
          return {
            text: `Input was entered into the field, but form submission was blocked before requestSubmit (${reason}). No form submission was requested; only local input occurred.`,
            isError: true,
          };
        }
        if (normalizeApprovalUrl(recNow!.view.webContents.getURL()) !== normalizeApprovalUrl(beforeUrl)) {
          return { text: 'Input was entered, but page URL changed before submission; form submission blocked.', isError: true };
        }

        // Single synchronous DOM script: verifies form descriptor again and calls requestSubmit in the same turn, capturing submit event and defaultPrevented.
        let domResult: { code: Parameters<typeof presentBrowserSubmitOutcome>[0]['code']; navigated?: boolean };
        try {
          domResult = await this.submitBoundElementInDom(rec!, bindToken, beforeUrl, {
            formAction: midDesc.formAction || '',
            formMethod: String(midDesc.formMethod || '').toLowerCase(),
            formTarget: midDesc.formTarget || '',
            formaction: midDesc.formaction || '',
          });
        } catch {
          domResult = { code: 'UNKNOWN_OUTCOME' };
        }
        return presentBrowserSubmitOutcome(domResult);
      } finally {
        if (this.tabs.get(rec!.id) === rec) await this.clearBoundElement(rec!, bindToken).catch(() => undefined);
      }
    }

    return { text: `Unknown browser tool ${tool}`, isError: true };
  }

  private resolveDefaultTabId(projectId: string): string {
    return this.getTabOrThrow(undefined, projectId).id;
  }

  private elementSelectorExpr(ref: number | null, selector: string | null): string {
    if (ref !== null) return `document.querySelector('[data-kb-ref="${Math.floor(ref)}"]')`;
    return `document.querySelector(${JSON.stringify(selector)})`;
  }

  private async inspectAndBindElement(rec: TabRecord, ref: number | null, selector: string | null, token: string): Promise<BrowserElementDescriptor> {
    return await rec.view.webContents.executeJavaScript(`(() => {
      const el = ${this.elementSelectorExpr(ref, selector)};
      if (!el) return { found: false };
      window.__kbBoundElement = el;
      window.__kbBoundToken = ${JSON.stringify(token)};
      return ${this.elementDescriptorExpr('el')};
    })()`, true);
  }

  private async readBoundElementDescriptor(rec: TabRecord, token: string): Promise<BrowserElementDescriptor> {
    return await rec.view.webContents.executeJavaScript(`(() => {
      if (window.__kbBoundToken !== ${JSON.stringify(token)} || !window.__kbBoundElement || !window.__kbBoundElement.isConnected) return { found: false };
      const el = window.__kbBoundElement;
      return ${this.elementDescriptorExpr('el')};
    })()`, true);
  }

  private elementDescriptorExpr(varName: string): string {
    const el = varName;
    return `(() => {
      const tag = ${el}.tagName.toLowerCase();
      const type = (${el}.getAttribute('type') || '').toLowerCase();
      const label = (${el}.innerText || ${el}.getAttribute('aria-label') || ${el}.getAttribute('placeholder') || ${el}.name || tag).trim().slice(0, 80);
      const form = ${el}.form || (${el}.closest ? ${el}.closest('form') : null);
      const role = ${el}.getAttribute('role') || '';
      const ae = ${el}.getAttribute('aria-expanded');
      return {
        found: true, tag, type, label,
        isPassword: type === 'password',
        formAction: form ? (form.action || '') : '',
        inForm: Boolean(form),
        formMethod: form ? String(form.getAttribute('method') || 'get').toLowerCase() : '',
        formTarget: form ? String((${el}.getAttribute('formtarget') ? ${el}.formTarget : (form.getAttribute('target') || '')) || '') : '',
        formaction: ${el}.getAttribute('formaction') || '',
        role,
        ariaExpanded: ae === null ? null : ae === 'true',
        href: tag === 'a' ? (${el}.getAttribute('href') || '') : ''
      };
    })()`;
  }

  private async runBoundElementAction(
    rec: TabRecord,
    token: string,
    kind: 'click' | 'type',
    text = '',
    expected?: { tag?: string; label?: string; formAction?: string },
  ): Promise<{ ok: boolean; reason?: string }> {
    return await rec.view.webContents.executeJavaScript(`(() => {
      if (window.__kbBoundToken !== ${JSON.stringify(token)} || !window.__kbBoundElement || !window.__kbBoundElement.isConnected) {
        return { ok: false, reason: 'Bound target element changed or disconnected before execution' };
      }
      const el = window.__kbBoundElement;
      const cur = ${this.elementDescriptorExpr('el')};
      const expected = ${JSON.stringify(expected || null)};
      if ((${JSON.stringify(kind)}) === 'click') {
        if (expected && (cur.tag !== expected.tag || cur.formAction !== (expected.formAction || '') || cur.label !== expected.label)) {
          return { ok: false, reason: 'Click target descriptor changed immediately before click; action aborted' };
        }
        el.scrollIntoView({ block: 'center' });
        el.click();
        return { ok: true };
      }
      if ((el.getAttribute('type') || '').toLowerCase() === 'password') return { ok: false, reason: 'Password entry restricted' };
      el.focus();
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      const val = ${JSON.stringify(text)};
      if (setter) setter.call(el, val); else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    })()`, true);
  }

  private async submitBoundElementInDom(
    rec: TabRecord,
    token: string,
    beforeUrl: string,
    expectedForm: { formAction: string; formMethod: string; formTarget: string; formaction: string },
  ): Promise<{ code: Parameters<typeof presentBrowserSubmitOutcome>[0]['code']; navigated?: boolean }> {
    return await rec.view.webContents.executeJavaScript(`(() => {
      try {
        if (window.__kbBoundToken !== ${JSON.stringify(token)} || !window.__kbBoundElement || !window.__kbBoundElement.isConnected) {
          return { code: 'BLOCKED_TOKEN_INVALID' };
        }
        const el = window.__kbBoundElement;
        const cur = ${this.elementDescriptorExpr('el')};
        const exp = ${JSON.stringify(expectedForm)};
        if (!cur.inForm || (!cur.formAction && !cur.formaction)) {
          return { code: 'BLOCKED_NO_FORM' };
        }
        if (
          cur.formAction !== exp.formAction ||
          String(cur.formMethod || '').toLowerCase() !== exp.formMethod ||
          String(cur.formTarget || '') !== exp.formTarget ||
          String(cur.formaction || '') !== exp.formaction
        ) {
          return { code: 'BLOCKED_DESCRIPTOR_CHANGED' };
        }
        const form = el.form || el.closest('form');
        if (!form || !el.isConnected) return { code: 'BLOCKED_NO_FORM' };

        let submitEv = null;
        const listener = (ev) => { submitEv = ev; };
        form.addEventListener('submit', listener, { once: true });
        try {
          form.requestSubmit();
        } finally {
          form.removeEventListener('submit', listener);
        }
        if (!submitEv) {
          return { code: 'SUBMIT_NOT_DISPATCHED' };
        }
        if (submitEv.defaultPrevented) {
          return { code: 'SUBMIT_PREVENTED' };
        }
        const navNow = location.href !== ${JSON.stringify(beforeUrl)} && location.href.split('#')[0] !== ${JSON.stringify(beforeUrl)}.split('#')[0];
        return { code: 'SUBMISSION_REQUESTED', navigated: Boolean(navNow) };
      } catch (e) {
        return { code: 'UNKNOWN_OUTCOME' };
      }
    })()`, true);
  }

  private isTabAliveTab(rec: TabRecord | null): boolean {
    return Boolean(rec && this.tabs.get(rec.id) === rec && !rec.view.webContents.isDestroyed());
  }

  private async clearAnyBoundElement(rec: TabRecord): Promise<void> {
    if (!this.isTabAliveTab(rec)) return;
    try {
      await rec.view.webContents.executeJavaScript('window.__kbBoundElement = null; window.__kbBoundToken = null; true;', false);
    } catch { /* ignore navigation/close */ }
  }

  private async clearBoundElement(rec: TabRecord, token: string): Promise<void> {
    await rec.view.webContents.executeJavaScript(`(() => {
      if (window.__kbBoundToken === ${JSON.stringify(token)}) { window.__kbBoundElement = null; window.__kbBoundToken = null; }
      return true;
    })()`, true);
  }

  // Kept for legacy workflow replay helpers below.
  private async clickElement(rec: TabRecord, ref: number | null, selector: string | null): Promise<void> {
    await rec.view.webContents.executeJavaScript(`(() => { const el = ${this.elementSelectorExpr(ref, selector)}; if (!el) throw new Error('Element not found'); el.scrollIntoView({block:'center'}); el.click(); })()`, true);
  }

  private async typeIntoElement(rec: TabRecord, ref: number | null, selector: string | null, text: string): Promise<void> {
    await rec.view.webContents.executeJavaScript(`(() => {
      const el = (window.__kbLastTarget = ${this.elementSelectorExpr(ref, selector)});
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
