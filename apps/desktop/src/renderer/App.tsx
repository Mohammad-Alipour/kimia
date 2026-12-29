import React, { useEffect } from 'react';
import { X, PanelLeft } from 'lucide-react';
import { AppProvider, useApp, type ViewKey } from './store.js';
import type { StringKey } from './i18n.js';
import { MessengerSidebar } from './components/MessengerSidebar.js';
import { ChatView } from './components/ChatView.js';
import { BotDetailPanel } from './components/BotDetailPanel.js';
import { TasksView } from './views/TasksView.js';
import { ApprovalsView } from './views/ApprovalsView.js';
import { RoutinesView } from './views/RoutinesView.js';
import { MemoryView } from './views/MemoryView.js';
import { BrowserView } from './views/BrowserView.js';
import { TerminalView } from './views/TerminalView.js';
import { PluginsView } from './views/PluginsView.js';
import { CuView } from './views/CuView.js';
import { SettingsView } from './views/SettingsView.js';
import { AgentModal } from './components/AgentModal.js';
import { LoginModal } from './components/LoginModal.js';
import { QuickSwitch } from './components/QuickSwitch.js';

const OVERLAY_KEYS: Record<Exclude<ViewKey, 'chat'>, StringKey> = {
  tasks: 'viewTasks',
  approvals: 'viewApprovals',
  routines: 'viewRoutines',
  memory: 'viewMemory',
  browser: 'viewBrowser',
  terminal: 'viewTerminal',
  tools: 'viewTools',
  plugins: 'pluginsLabel',
  cu: 'viewCu',
  settings: 'settings',
};

function Shell(): React.ReactElement {
  const { booted, activeView, agentModal, loginModalOpen, toast, panel, navigate, securityState, t, sidebarCollapsed, toggleSidebar } = useApp();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeView !== 'chat') {
        if (!document.querySelector('.modal-backdrop')) navigate('chat');
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        navigate(activeView === 'browser' ? 'chat' : 'browser');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeView, navigate]);

  if (!booted) {
    return (
      <div className="kb-boot-screen" role="status">
        {t('openingApp')}
      </div>
    );
  }

  return (
    <div className={`kb-app ${panel && activeView === 'chat' ? 'with-panel' : ''} ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`} data-testid="app-shell">
      <MessengerSidebar />
      <main className="kb-main">
        {activeView !== 'chat' && sidebarCollapsed && (
          <div className="kb-floating-side-toggle">
            <button className="kb-icon-btn" onClick={toggleSidebar} aria-label={t('sidebarCollapsedLabel')} title={t('toggleSidebarAction')} data-testid="sidebar-toggle-floating-btn">
              <PanelLeft size={16} />
            </button>
          </div>
        )}
        <ChatView />
        {activeView !== 'chat' && (
          <section className="kb-workspace-overlay" aria-label={t(OVERLAY_KEYS[activeView])} data-testid={`overlay-${activeView}`}>
            <div className="kb-overlay-head">
              {sidebarCollapsed && (
                <button className="kb-icon-btn" onClick={toggleSidebar} aria-label={t('sidebarCollapsedLabel')} title={t('toggleSidebarAction')}>
                  <PanelLeft size={16} />
                </button>
              )}
              <span className="kb-overlay-title">{t(OVERLAY_KEYS[activeView])}</span>
              {securityState?.emergencyStopped && <span className="kb-overlay-alert">{t('emergencyStopActiveBanner')}</span>}
              <span className="fill" />
              <button className="btn btn-sm" onClick={() => navigate('chat')} data-testid="close-workspace-overlay-btn"><PanelLeft size={14} /> {t('backToChat')}</button>
              <button className="kb-icon-btn" onClick={() => navigate('chat')} aria-label={t('closeWorkspaceView')} data-testid="close-workspace-overlay-icon"><X size={17} /></button>
            </div>
            <div className="kb-overlay-body">
              {activeView === 'tasks' && <TasksView />}
              {activeView === 'approvals' && <ApprovalsView />}
              {activeView === 'routines' && <RoutinesView />}
              {activeView === 'memory' && <MemoryView />}
              {activeView === 'browser' && <BrowserView />}
              {activeView === 'terminal' && <TerminalView />}
              {activeView === 'plugins' && <PluginsView />}
              {activeView === 'cu' && <CuView />}
              {activeView === 'settings' && <SettingsView />}
            </div>
          </section>
        )}
      </main>
      {panel && activeView === 'chat' && <BotDetailPanel />}

      {agentModal && <AgentModal />}
      {loginModalOpen && <LoginModal />}
      <QuickSwitch />
      {toast && <div className="toast" role="status" data-testid="app-toast">{toast}</div>}
    </div>
  );
}

export function App(): React.ReactElement {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
