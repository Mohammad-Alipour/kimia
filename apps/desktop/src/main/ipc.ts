import { app, clipboard, dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { AppError, IPC_CONTRACT, KIMIA_LATEST_RELEASE_URL,
  KIMIA_HOMEBREW_UPGRADE_CMD, type AppIconMode, type IpcChannelName } from '@kimi-bot/protocol';
import { runUsageExportWithDialog, type Orchestrator } from '@kimi-bot/core';
import type { AnalyticsFilter } from '@kimi-bot/protocol';
import { canonicalExisting } from '@kimi-bot/tools';
import type { BrowserWorkspace } from './browser.js';
import type { DockIconController } from './app-icon.js';
import type { AppUpdateManager } from './updater.js';
import type { KimiPluginManager } from './kimi-plugins.js';
import type { VoiceDictationManager } from './voice-dictation.js';

export interface MainContext {
  win: BrowserWindow;
  orch: Orchestrator;
  browser: BrowserWorkspace;
  iconCtl: DockIconController;
  updater: AppUpdateManager;
  plugins: KimiPluginManager;
  voice: VoiceDictationManager;
  onRequestQuitMode: (mode: 'background' | 'quit_stop' | 'cancel') => void;
  onSettingsApplied?: (s: ReturnType<Orchestrator['settingsGet']>) => void;
  getTrayStatus?: () => { visible: boolean; itemLabels: string[] };
  refreshMenu?: (lang: string) => void;
}

let activeUsageExportController: AbortController | null = null;

export function registerIpcHandlers(ctx: MainContext): void {
  const { win, orch, browser } = ctx;

  ipcMain.handle('kb:invoke', async (event, rawChannel: unknown, rawPayload: unknown) => {
    // Sender identity verification: only main window main frame may invoke application IPC.
    try {
      const senderOk = event.sender.id === win.webContents.id && event.senderFrame === win.webContents.mainFrame;
      const url = event.senderFrame?.url ?? '';
      const originOk = url.startsWith('file://') || url.startsWith('http://localhost:') || url.startsWith('http://127.0.0.1:');
      if (!senderOk || !originOk) {
        return { ok: false, error: { code: 'FORBIDDEN_IPC_SENDER', message: 'IPC call rejected: unauthorized sender frame' } };
      }

      if (typeof rawChannel !== 'string' || !(rawChannel in IPC_CONTRACT)) {
        return { ok: false, error: { code: 'UNKNOWN_CHANNEL', message: `Unknown IPC channel '${String(rawChannel)}'` } };
      }
      const channel = rawChannel as IpcChannelName;
      const spec = IPC_CONTRACT[channel];
      const parsed = spec.req.safeParse(rawPayload ?? {});
      if (!parsed.success) {
        return { ok: false, error: { code: 'INVALID_PAYLOAD', message: `Invalid IPC payload for ${channel}: ${parsed.error.issues[0]?.message ?? 'schema error'}` } };
      }
      const p = (parsed.data ?? {}) as Record<string, unknown>;
      const data = await dispatch(channel, p, ctx, orch, browser);
      return { ok: true, data: data === undefined ? null : data };
    } catch (err) {
      const e = err as { code?: string; message?: string; details?: Record<string, unknown> };
      const code = e instanceof AppError ? e.code : e.code && typeof e.code === 'string' ? e.code : 'INTERNAL_ERROR';
      return {
        ok: false,
        error: {
          code,
          message: (e?.message ?? String(err)).slice(0, 1500),
          ...(e?.details ? { details: e.details } : {}),
        },
      };
    }
  });
}

async function dispatch(
  channel: IpcChannelName,
  p: Record<string, unknown>,
  ctx: MainContext,
  orch: Orchestrator,
  browser: BrowserWorkspace,
): Promise<unknown> {
  const { win } = ctx;
  switch (channel) {
    case 'trayStatus':
      return ctx.getTrayStatus ? ctx.getTrayStatus() : { visible: false, itemLabels: [] };
    case 'voiceGetStatus':
      return ctx.voice.getStatus(p.locale ? String(p.locale) : undefined);
    case 'voiceStart':
      return ctx.voice.start(p.mode as 'dictate' | 'voice', p.locale ? String(p.locale) : undefined);
    case 'voiceStop':
      await ctx.voice.stop();
      return { ok: true };
    case 'voiceCancel':
      await ctx.voice.cancel();
      return { ok: true };

    // Engine & settings
    case 'engineGetStatus':
      return orch.engineGetStatus();
    case 'engineProbe':
      return orch.engineProbe(p as { overridePath?: string | null; force?: boolean });
    case 'engineSelectBinary': {
      const r = await dialog.showOpenDialog(win, { title: 'Select official Kimi CLI executable', properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return null;
      return orch.engineProbe({ overridePath: r.filePaths[0], force: true });
    }
    case 'engineStartLogin':
      return orch.engineStartLogin();
    case 'engineCancelLogin':
      return orch.engineCancelLogin();
    case 'providersCatalog':
      return orch.providers.catalog();
    case 'providersScanLocal':
      return orch.providers.runDiscovery();
    case 'providersListConnections':
      return orch.providers.listConnections();
    case 'providersCreateConnection':
      return orch.providers.createConnection(p as unknown as Parameters<Orchestrator['providers']['createConnection']>[0]);
    case 'providersUpdateConnection':
      return orch.providers.updateConnection(String(p.connectionId), (p.patch ?? {}) as Parameters<Orchestrator['providers']['updateConnection']>[1]);
    case 'providersDeleteConnection':
      return orch.providers.deleteConnection(String(p.connectionId), p.confirmed === true, p.replacementConnectionId ? String(p.replacementConnectionId) : null);
    case 'providersTestConnection':
      return orch.providers.testConnection(String(p.connectionId));
    case 'providersFetchModels':
      return orch.providers.fetchModels(String(p.connectionId));
    case 'providersOpenRouterFreeModels':
      return orch.providers.openRouterFreeModels();
    case 'providersStartLogin':
      return orch.providers.startLogin(String(p.connectionId));
    case 'providersCancelLogin':
      return orch.providers.cancelLogin(String(p.connectionId));
    case 'providersAcpAuthenticate':
      return orch.providers.authenticateAcp(String(p.connectionId), p.methodId ? String(p.methodId) : undefined);
    case 'agentsGetEngineAssignments':
      return orch.providers.listAgentAssignments(p.projectId ? String(p.projectId) : undefined);
    case 'agentsSetEngineAssignment':
      return orch.setAgentEngineAssignment(String(p.agentId), String(p.connectionId), p.model === undefined ? undefined : (p.model as string | null), { contextConfirmed: p.contextConfirmed === true, contextMode: p.contextMode === 'with-history' ? 'with-history' : 'fresh' });
    case 'providersReconnect':
      return orch.providers.reconnectConnection(String(p.connectionId));
    case 'providersLiveTest':
      return orch.providers.liveTestConnection(String(p.connectionId), p.confirmedCost === true);
    case 'providersConnectionUsage':
      return orch.providers.getConnectionUsage(String(p.connectionId));
    case 'engineOpenInstallGuide':
      await shell.openExternal('https://moonshotai.github.io/kimi-code/en/guides/getting-started');
      return { ok: true };
    case 'settingsGet':
      return orch.settingsGet();
    case 'settingsUpdate': {
      const patchObj = (p.patch ?? {}) as Record<string, unknown>;
      const updated = orch.settingsUpdate((p.patch ?? {}) as Record<string, never>);
      if ('launchAtLogin' in patchObj) {
        app.setLoginItemSettings({ openAtLogin: Boolean(updated.launchAtLogin) });
      }
      if ('appIcon' in patchObj) {
        ctx.iconCtl.apply(updated.appIcon);
      }
      if ('autoCheckUpdates' in patchObj || 'autoDownloadUpdates' in patchObj || 'betaUpdates' in patchObj) {
        ctx.updater.applySettings(updated);
      }
      ctx.onSettingsApplied?.(updated);
      return updated;
    }
    case 'appIconSet': {
      const updated = orch.settingsUpdate({ appIcon: p.mode as AppIconMode });
      return ctx.iconCtl.apply(updated.appIcon);
    }
    case 'appIconGetState':
      return ctx.iconCtl.getState();
    case 'updatesGetState':
      return ctx.updater.getState();
    case 'updatesCheck':
      return ctx.updater.check(p.manual as boolean);
    case 'updatesDownload':
      await ctx.updater.download();
      return ctx.updater.getState();
    case 'updatesCancelDownload':
      return ctx.updater.cancelDownload();
    case 'updatesRestartAndInstall':
      return ctx.updater.restartAndInstall();
    case 'updatesOpenManualRelease':
      await shell.openExternal(KIMIA_LATEST_RELEASE_URL);
      return { ok: true };
    case 'updatesSnooze':
      return ctx.updater.snoozeCurrentVersion();
    case 'updatesDismissNotice':
      return ctx.updater.clearPostInstallNotice();
    case 'updatesCopyHomebrewCommand':
      clipboard.writeText(KIMIA_HOMEBREW_UPGRADE_CMD);
      return { ok: true };

    // Projects & repos
    case 'projectsList':
      return orch.projectsList(p as { includeArchived?: boolean });
    case 'projectCreate': {
      let pathInput = p.path as string | undefined;
      if (!pathInput) {
        const r = await dialog.showOpenDialog(win, { title: 'Choose workspace folder', properties: ['openDirectory', 'createDirectory'] });
        if (r.canceled || !r.filePaths[0]) return null;
        pathInput = r.filePaths[0];
      }
      return orch.projectCreate({ ...(p as Record<string, unknown>), path: pathInput } as never);
    }
    case 'projectUpdate':
      return orch.projectUpdate(p as never);
    case 'projectDelete':
      return orch.projectDelete(p as never);
    case 'repoAdd': {
      let pathInput = p.path as string | undefined;
      if (!pathInput) {
        const r = await dialog.showOpenDialog(win, { title: 'Choose repository folder', properties: ['openDirectory'] });
        if (r.canceled || !r.filePaths[0]) return null;
        pathInput = r.filePaths[0];
      }
      return orch.repoAdd({ projectId: String(p.projectId), path: pathInput });
    }
    case 'repoRemove':
      return orch.repoRemove(p as never);
    case 'repoInspect':
      return orch.repoInspect(p as never);
    case 'repoDiff':
      return orch.repoDiff(p as never);
    case 'repoCommit':
      return orch.repoCommit(p as never);
    case 'repoCreateDraftPr':
      return orch.repoCreateDraftPr(p as never);
    case 'worktreeList':
      return orch.worktreeList(p as never);
    case 'worktreeCreate':
      return orch.worktreeCreate(p as never);
    case 'worktreeRemove':
      return orch.worktreeRemove(p as never);

    // Agents & conversations
    case 'agentsList':
      return orch.agentsList(p as never);
    case 'agentCreate':
      return orch.agentCreate(p as never);
    case 'agentGenerateDraft':
      return orch.agentGenerateDraft(p as never);
    case 'agentUpdate':
      return orch.agentUpdate(p as never);
    case 'agentDelete':
      return orch.agentDelete(p as never);
    case 'conversationsList':
      return orch.conversationsList(p as never);
    case 'conversationCreate':
      return orch.conversationCreate(p as never);
    case 'conversationUpdate':
      return orch.conversationUpdate(p as never);
    case 'conversationDelete':
      return orch.conversationDelete(p as never);
    case 'conversationExportMarkdown': {
      const conv = orch.store.getConversation(String(p.conversationId));
      if (!conv) throw new AppError('NOT_FOUND', 'Conversation not found');
      const msgs = orch.messagesGet({ conversationId: conv.id, limit: 500 });
      const lines = [`# ${conv.title}`, '', `Exported: ${new Date().toISOString()}`, ''];
      for (const m of msgs) {
        if (m.kind === 'notice') continue;
        const who = m.senderType === 'user' ? 'You' : m.agentName ?? 'Teammate';
        lines.push(`### ${who} · ${m.createdAt}`, '', m.content, '');
      }
      const r = await dialog.showSaveDialog(win, { title: 'Export conversation as Markdown', defaultPath: `${conv.title.replace(/[^A-Za-z0-9._-]+/g, '-')}.md`, filters: [{ name: 'Markdown', extensions: ['md'] }] });
      if (r.canceled || !r.filePath) return null;
      fs.writeFileSync(r.filePath, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
      return { exportedTo: r.filePath };
    }
    case 'messagesGet':
      return orch.messagesGet(p as never);
    case 'conversationPreviewsList':
      return orch.conversationPreviewsList(p as never);
    case 'activitiesGet':
      return orch.activitiesGet(p as never);
    case 'conversationSend':
      return orch.conversationSend(p as never);
    case 'conversationCancel':
      return orch.conversationCancel(p as never);
    case 'conversationSteer':
      return orch.conversationSteer(p as never);
    case 'conversationSetOption':
      return orch.conversationSetOption(p as never);
    case 'conversationSetMode':
      return orch.conversationSetMode(p as never);
    case 'conversationRecoverSession':
      return orch.conversationRecoverSession(p as never);
    case 'sessionConfigSnapshot':
      return orch.sessionConfigSnapshot(String(p.conversationId));
    case 'groupDelegationRun':
      return orch.groupDelegationRun(p as never);

    // Approvals & security
    case 'approvalsList':
      return orch.approvalsList(p as never);
    case 'approvalDecide':
      return orch.approvalDecide(p as never);
    case 'securityEmergencyStop':
      return orch.securityEmergencyStop(p as never);
    case 'securityResumeAfterStop':
      return orch.securityResumeAfterStop();
    case 'auditList':
      return orch.auditList(p as never);
    case 'securityGetState':
      return orch.securityGetState();

    // Tasks
    case 'tasksList':
      return orch.tasksList(p as never);
    case 'taskDetail':
      return orch.taskDetail(p as never);
    case 'taskCreate':
      return orch.taskCreate(p as never);
    case 'taskCancel':
      return orch.taskCancel(p as never);
    case 'taskRetry':
      return orch.taskRetry(p as never);
    case 'taskAcceptReview':
      return orch.taskAcceptReview(p as never);
    case 'taskSetDependencies':
      return orch.taskSetDependencies(p as never);

    // Memory
    case 'memoryList':
      return orch.memoryList(p as never);
    case 'memoryCreate':
      return orch.memoryCreate(p as never);
    case 'memoryUpdate':
      return orch.memoryUpdate(p as never);
    case 'memorySetState':
      return orch.memorySetState(p as never);
    case 'memoryDelete':
      return orch.memoryDelete(p as never);

    // Routines
    case 'routinesList':
      return orch.routinesList(p as never);
    case 'routinePreview':
      return orch.routinePreview(p as never);
    case 'routineCreate':
      return orch.routineCreate(p as never);
    case 'routineUpdate':
      return orch.routineUpdate(p as never);
    case 'routineDelete':
      return orch.routineDelete(p as never);
    case 'routineRunNow':
      return orch.routineRunNow(p as never);
    case 'routineRunsList':
      return orch.routineRunsList(p as never);

    // Skills & MCP
    case 'skillsList':
      return orch.skillsList(p as never);
    case 'skillImport': {
      const r = await dialog.showOpenDialog(win, {
        title: 'Import skill (SKILL.md, .md file or skill folder)',
        properties: ['openFile', 'openDirectory'],
        filters: [{ name: 'Skill markdown', extensions: ['md'] }, { name: 'All files', extensions: ['*'] }],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      return orch.skillImportFromPath(r.filePaths[0]);
    }
    case 'skillReadFile':
      return orch.skillReadFile(p as never);
    case 'skillApprove':
      return orch.skillApprove(p as never);
    case 'skillSetEnabled':
      return orch.skillSetEnabled(p as never);
    case 'skillDeleteStaged':
      return orch.skillDeleteStaged(p as never);
    case 'skillWriteCustom':
      return orch.skillWriteCustom(p as never);
    case 'skillReplayWorkflow':
      return orch.skillReplayWorkflow(p as never);
    case 'mcpList':
      return orch.mcpList(p as never);
    case 'mcpUpsert':
      return orch.mcpUpsert(p as never);
    case 'mcpDelete':
      return orch.mcpDelete(p as never);
    case 'mcpTest':
      return orch.mcpTest(p as never);
    case 'mcpSetEnabled':
      return orch.mcpSetEnabled(p as never);

    case 'pluginsMarketplace':
      return ctx.plugins.listMarketplace(Boolean(p.refresh));
    case 'pluginsInstalled':
      return ctx.plugins.listInstalled();
    case 'pluginGetInfo':
      return ctx.plugins.getInfo(String(p.id));
    case 'pluginPreview':
      return ctx.plugins.preview(String(p.id));
    case 'pluginInstall':
      return ctx.plugins.install({ source: p.source as string | undefined, marketplaceId: p.marketplaceId as string | undefined });
    case 'pluginSetEnabled':
      await ctx.plugins.setEnabled(String(p.id), Boolean(p.enabled));
      return { ok: true };
    case 'pluginRemove':
      await ctx.plugins.remove(String(p.id));
      return { ok: true };
    case 'pluginIcon':
      return ctx.plugins.getIcon({ pluginId: p.pluginId as string | undefined, iconUrl: p.iconUrl as string | undefined });

    // Browser
    case 'browserTabsList':
      return browser.browserTabsList(p as never);
    case 'browserTabOpen':
      return browser.browserTabOpen(p as never);
    case 'browserTabClose':
      return browser.browserTabClose(p as never);
    case 'browserTabActivate':
      return browser.browserTabActivate(p as never);
    case 'browserNavigate':
      return browser.browserNavigate(p as never);
    case 'browserHistoryNav':
      return browser.browserHistoryNav(p as never);
    case 'browserSetBounds':
      return browser.browserSetBounds(p as never);
    case 'browserTakeOver':
      return browser.browserTakeOver(p as never);
    case 'browserReleaseLease':
      return browser.browserReleaseLease(p as never);
    case 'browserSnapshot':
      return browser.browserSnapshot(p as never);
    case 'browserScreenshot':
      return browser.browserScreenshot(p as never);
    case 'browserProfilesList':
      return browser.browserProfilesList();
    case 'browserProfileClear':
      return browser.browserProfileClear(p as never);
    case 'browserHistoryList':
      return browser.browserHistoryList(p as never);
    case 'browserWorkflowStart':
      return browser.browserWorkflowStart(p as never);
    case 'browserWorkflowStop':
      return browser.browserWorkflowStop(p as never);
    case 'browserDownloadPath':
      return { path: path.join(orch.appDataDir, 'downloads') };

    // Terminal
    case 'terminalList':
      return orch.terminalList(p as never);
    case 'terminalCreate':
      return orch.terminalCreate(p as never);
    case 'terminalWrite':
      return orch.terminalWrite(p as never);
    case 'terminalResize':
      return orch.terminalResize(p as never);
    case 'terminalKill':
      return orch.terminalKill(p as never);

    // Files & artifacts
    case 'attachmentsPick': {
      const r = await dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
      if (r.canceled || r.filePaths.length === 0) return [];
      return orch.importAttachments({ projectId: String(p.projectId), conversationId: p.conversationId as string | undefined, paths: r.filePaths });
    }
    case 'artifactList':
      return orch.artifactList(p as never);
    case 'artifactPreview':
      return orch.artifactPreview(p as never);
    case 'artifactExport': {
      // Validate ownership & source existence BEFORE showing save dialog; native save dialog provides explicit overwrite consent.
      const art = orch.validateArtifactForAction(String(p.artifactId), 'export', p.projectId as string | undefined);
      const r = await dialog.showSaveDialog(win, { title: 'Export artifact', defaultPath: art.name || 'export' });
      if (r.canceled || !r.filePath) return null;
      return orch.artifactExport({ artifactId: art.id, destPath: r.filePath, overwriteConfirmed: true, projectId: p.projectId as string | undefined });
    }
    case 'artifactDelete':
      return orch.artifactDelete(p as never);
    case 'workspaceFilesList':
      return orch.workspaceFilesList(p as never);
    case 'workspaceFileRead':
      return orch.workspaceFileRead(p as never);

    // Computer Use
    case 'cuStatus':
      return orch.cuStatus();
    case 'cuRequestAccess':
      return orch.cuRequestAccess(p as never);
    case 'cuOpenPrivacySettings': {
      const pane = p.kind === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility';
      await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
      return orch.cuStatus();
    }
    case 'cuStartLease':
      return orch.cuStartLease(p as never);
    case 'cuStopLease':
      return orch.cuStopLease();
    case 'cuStep':
      return orch.cuStep(p as never);

    // Lifecycle, backup, diagnostics
    case 'appGetState':
      return orch.appGetState();
    case 'appRequestQuit': {
      const mode = p.mode as 'background' | 'quit_stop' | 'cancel';
      ctx.onRequestQuitMode(mode);
      return { mode };
    }
    case 'appExportDiagnostics': {
      const res = await orch.appExportDiagnostics(p as never);
      void shell.openPath(res.path);
      return res;
    }
    case 'appCreateBackup': {
      if (p.useDefaultLocation === true) return orch.appCreateBackup({ useDefaultLocation: true });
      const dirRes = await dialog.showOpenDialog(win, { title: 'Choose backup folder', properties: ['openDirectory', 'createDirectory'] });
      if (dirRes.canceled || !dirRes.filePaths[0]) return orch.appCreateBackup({ canceled: true });
      return orch.appCreateBackup({ customDir: dirRes.filePaths[0] });
    }
    case 'appListBackups':
      return orch.appListBackups();
    case 'appDryRunRestore':
      return orch.appDryRunRestore(p as never);
    case 'appRestoreBackup': {
      const scheduleRelaunch = () => {
        setTimeout(() => {
          app.relaunch();
          app.exit(0);
        }, 800);
      };
      try {
        const res = await orch.appRestoreBackup(p as never);
        if (res && res.restored) scheduleRelaunch();
        return res;
      } catch (err) {
        if ((err as { details?: { relaunchRequired?: boolean } })?.details?.relaunchRequired === true) scheduleRelaunch();
        throw err;
      }
    }
    case 'attachmentsImportData':
      return orch.importAttachmentData(p as never);
    case 'attachmentsImportPaths': {
      return orch.importAttachments({ projectId: String(p.projectId), conversationId: p.conversationId as string | undefined, paths: p.paths as string[] });
    }
    case 'openExternalUrl': {
      const u = new URL(String(p.url));
      if (!['https:', 'http:'].includes(u.protocol)) throw new AppError('BLOCKED_SCHEME', 'Only http/https external URLs allowed');
      await shell.openExternal(u.toString());
      return { ok: true };
    }
    case 'appRevealPath': {
      const canonical = canonicalExisting(String(p.path));
      const allowedRoots = [orch.appDataDir, ...orch.projectsList({ includeArchived: true }).flatMap((pr) => pr.repos.map((r) => r.canonicalPath))];
      let ok = false;
      for (const root of allowedRoots) {
        const rel = path.relative(canonicalExisting(root), canonical);
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) ok = true;
      }
      if (!ok || !fs.existsSync(canonical)) throw new AppError('SCOPE_VIOLATION', 'Path is outside authorized locations');
      shell.showItemInFolder(canonical);
      return { ok: true };
    }

    // AI Insights & Model Intelligence (v0.6.0)
    case 'insightsOverview':
      return orch.insights.getOverview(orch.providers.listConnections());
    case 'insightsUsageAnalytics':
      return orch.insights.getUsageAnalytics((p ?? { preset: 'last_30_days' }) as never);
    case 'insightsUsageAttempts':
      return orch.insights.listUsageAttempts((p ?? { preset: 'last_30_days' }) as never, (p?.limit as number | undefined) ?? 200);
    case 'insightsExportUsage': {
      activeUsageExportController?.abort();
      const ac = new AbortController();
      activeUsageExportController = ac;
      const format = p.format as 'csv' | 'json';
      const defaultPath = `kimia-usage-${new Date().toISOString().slice(0, 10)}.${format}`;
      const filter: AnalyticsFilter = {
        preset: (p.preset as AnalyticsFilter['preset']) ?? 'last_30_days',
        ...(p.providerId ? { providerId: String(p.providerId) } : {}),
        ...(p.agentId ? { agentId: String(p.agentId) } : {}),
        ...(p.projectId ? { projectId: String(p.projectId) } : {}),
      };
      try {
        const res = await runUsageExportWithDialog(orch.insights, {
          filter,
          format,
          defaultPath,
          signal: ac.signal,
          showSaveDialog: (title, dest) => dialog.showSaveDialog(win, { title, defaultPath: dest }),
        });
        return {
          exported: res.exported,
          count: res.count,
          ...(res.path ? { path: res.path } : {}),
          ...(res.cancelled ? { cancelled: true } : {}),
        };
      } finally {
        if (activeUsageExportController === ac) activeUsageExportController = null;
      }
    }
    case 'insightsCancelUsageExport': {
      activeUsageExportController?.abort();
      return { cancelled: true };
    }
    case 'insightsDeleteUsage':
      return orch.insights.deleteUsageData({ beforeIso: p.beforeIso as string | undefined });
    case 'insightsCapabilityMatrix':
      return orch.insights.getCapabilityMatrix();
    case 'insightsAccountsAndLimits':
      return orch.insights.getAccountsAndLimits(orch.providers.listConnections());
    case 'insightsModelCatalog':
      return orch.insights.getModelCatalog(orch.providers.listConnections());
    case 'insightsPricingList':
      return orch.insights.listPricingRules(p?.providerId as string | undefined);
    case 'insightsSyncOpenRouterPricing':
      return orch.insights.syncOpenRouterPricing();
    case 'insightsBudgetsList':
      return orch.insights.evaluateBudgets();
    case 'insightsBudgetUpsert':
      return orch.insights.upsertBudget(p as never);
    case 'insightsBudgetDelete':
      return { deleted: orch.insights.deleteBudget(String(p.id)) };
    case 'insightsExternalBenchmarks':
      return { sources: orch.insights.getExternalSources(), results: orch.insights.listExternalBenchmarkResults() };
    case 'insightsBenchmarkLabCases':
      return { suiteVersion: orch.insights.getBenchmarkSuiteVersion(), cases: orch.insights.getBenchmarkLabCases() };
    case 'insightsBenchmarkRunsList':
      return orch.insights.listBenchmarkRuns();
    case 'insightsBenchmarkEstimate':
      return orch.insights.estimateBenchmarkRun(p as never);
    case 'insightsRecommendModels':
      return orch.insights.getRecommendations(p as never, orch.providers.listConnections());
    case 'insightsRefreshAccountQuota': {
      const connId = String(p.connectionId);
      const stored = orch.providers.getStoredInternal(connId);
      if (!stored) {
        const pub = orch.providers.listConnections().find((c) => c.id === connId);
        if (pub && pub.isBuiltin) {
          return {
            supported: false,
            providerId: pub.providerId,
            balanceNusd: null,
            remainingCredits: null,
            currency: 'USD',
            subscriptionPlan: null,
            windows: [],
            dashboardUrl: pub.providerId === 'moonshot' ? 'https://platform.kimi.ai' : null,
            syncMethod: 'unavailable',
            note: 'Kimi Code CLI runs /usage only in its fullscreen TUI; no non-interactive quota API.',
            error: null,
          };
        }
        throw new AppError('NOT_FOUND', 'Provider connection not found');
      }
      let expectedSecretRef = stored.secretRef;
      const expectedBaseUrl = stored.baseUrl;
      let extraEnv: Record<string, string> | undefined;
      if (stored.cliKind === 'gapcode') {
        try {
          const gp = await orch.providers.prepareGapCodeRuntime(stored);
          extraEnv = gp.extraEnv;
        } catch {
          extraEnv = undefined;
        }
      }
      // Re-read after async runtime prep in case connection was edited or deleted meanwhile.
      const freshStored = orch.providers.getStoredInternal(connId);
      if (!freshStored) throw new AppError('NOT_FOUND', 'Provider connection not found');
      expectedSecretRef = freshStored.secretRef;
      const key = orch.providers.getDecryptedKeyForExecution(freshStored.secretRef);
      return orch.insights.refreshAccountQuota({
        connectionId: freshStored.id,
        providerId: freshStored.providerId,
        apiKey: key,
        baseUrl: freshStored.baseUrl,
        binaryPath: freshStored.binaryPath,
        cliKind: freshStored.cliKind ?? null,
        extraEnv,
        isCurrent: () => {
          const cur = orch.providers.getStoredInternal(connId);
          return Boolean(cur && cur.secretRef === expectedSecretRef && cur.baseUrl === expectedBaseUrl && cur.providerId === freshStored.providerId);
        },
        expectedAccountId: typeof p.expectedAccountId === 'string' && p.expectedAccountId ? p.expectedAccountId : null,
      });
    }
    case 'insightsImportExternalBenchmarks':
      return orch.insights.importExternalBenchmarkResults(p.results as never);
    case 'insightsDeleteExternalBenchmark':
      return { deleted: orch.insights.deleteExternalBenchmarkResult(String(p.id)) };
    case 'insightsBenchmarkRunCancel':
      return { cancelled: orch.insights.cancelBenchmarkRun(String(p.runId)) };
    case 'insightsBenchmarkRunDetails':
      return orch.insights.getBenchmarkRunDetails(String(p.runId));
    case 'insightsBenchmarkHumanReview':
      return { updated: orch.insights.reviewBenchmarkCase(String(p.caseResultId), { passed: Boolean(p.passed), score: Number(p.score), note: p.note as string | undefined }) };
    case 'insightsBenchmarkStart': {
      const cfg = p as never;
      return orch.insights.startBenchmarkRunAsync(cfg, async (target, prompt, signal, maxOutputTokens) => {
        const stored = orch.providers.getStoredInternal(target.connectionId);
        if (!stored) throw new Error('Connection not found');
        if (stored.providerId !== target.providerId) throw new Error(`Connection provider mismatch: expected ${stored.providerId}, got ${target.providerId}`);
        if (stored.transportKind !== 'api' && stored.transportKind !== 'local') {
          throw new Error('Automated Benchmark Lab execution currently supports API and Local connections.');
        }
        const { streamOpenAiChat, streamAnthropicChat, streamGeminiChat, streamOllamaChat } = await import('@kimi-bot/core');
        const key = orch.providers.getDecryptedKeyForExecution(stored.secretRef);
        const t0 = Date.now();
        let text = '';
        let usage: Record<string, unknown> | null = null;
        const onText = (c: string) => { text += c; };
        const msgs = [{ role: 'user' as const, content: prompt }];
        if (stored.apiStyle === 'ollama') {
          const sr = await streamOllamaChat({ baseUrl: stored.baseUrl!, model: target.modelId, messages: msgs, signal, maxTokens: maxOutputTokens, onText });
          usage = sr.usage ?? null;
        } else if (stored.apiStyle === 'anthropic') {
          if (!key) throw new Error('Anthropic API key missing');
          const sr = await streamAnthropicChat({ baseUrl: stored.baseUrl!, apiKey: key, model: target.modelId, messages: msgs, signal, maxTokens: maxOutputTokens, onText });
          usage = sr.usage ?? null;
        } else if (stored.apiStyle === 'gemini') {
          if (!key) throw new Error('Gemini API key missing');
          const sr = await streamGeminiChat({ baseUrl: stored.baseUrl!, apiKey: key, model: target.modelId, messages: msgs, signal, maxTokens: maxOutputTokens, onText });
          usage = sr.usage ?? null;
        } else {
          const sr = await streamOpenAiChat({ baseUrl: stored.baseUrl!, apiKey: key, model: target.modelId, messages: msgs, signal, maxTokens: maxOutputTokens, onText });
          usage = sr.usage ?? null;
        }
        return { text, usage, durationMs: Date.now() - t0 };
      });
    }

    // Kimia v0.7.0 Universal Plugins (independent of Kimi Code CLI)
    case 'universalPluginsCatalog':
      return orch.universalPlugins.listCatalog(p as { query?: string; category?: string });
    case 'universalPluginsInstalled':
      return orch.universalPlugins.listInstalled();
    case 'universalPluginGet':
      return orch.universalPlugins.getPlugin(String(p.id));
    case 'universalPluginInstall':
      return orch.universalPlugins.install({
        id: String(p.id),
        config: p.config as Record<string, unknown> | undefined,
        secrets: p.secrets as Record<string, string> | undefined,
      });
    case 'universalPluginConfigure':
      return orch.universalPlugins.configure({
        id: String(p.id),
        config: (p.config ?? {}) as Record<string, unknown>,
        secrets: p.secrets as Record<string, string> | undefined,
        allowedAgentIds: p.allowedAgentIds as string[] | null | undefined,
        allowedProjectIds: p.allowedProjectIds as string[] | null | undefined,
      });
    case 'universalPluginSetEnabled':
      return orch.universalPlugins.setEnabled(String(p.id), Boolean(p.enabled));
    case 'universalPluginTestConnection':
      return orch.universalPlugins.testConnection(String(p.id));
    case 'universalPluginDisconnect':
      return orch.universalPlugins.disconnect(String(p.id));
    case 'universalPluginUpdate': {
      const existing = orch.universalPlugins.getPlugin(String(p.id));
      if (!existing) throw new AppError('NOT_FOUND', 'Plugin not installed');
      return orch.universalPlugins.configure({ id: existing.id, config: existing.config });
    }
    case 'universalPluginUninstall':
      return orch.universalPlugins.uninstall(String(p.id));
    case 'universalPluginImportLocal':
      return orch.universalPlugins.importLocal(String(p.manifestPath));
  }
}
