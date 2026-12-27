import React, { useEffect } from 'react';
import { X, PanelLeft } from 'lucide-react';
import { AppProvider, useApp, type ViewKey } from './store.js';
import { MessengerSidebar } from './components/MessengerSidebar.js';
import { ChatView } from './components/ChatView.js';
import { BotDetailPanel } from './components/BotDetailPanel.js';
import { TasksView } from './views/TasksView.js';
import { ApprovalsView } from './views/ApprovalsView.js';
import { RoutinesView } from './views/RoutinesView.js';
import { MemoryView } from './views/MemoryView.js';
import { BrowserView } from './views/BrowserView.js';
import { TerminalView } from './views/TerminalView.js';
import { SkillsMcpView } from './views/SkillsMcpView.js';
import { CuView } from './views/CuView.js';
import { SettingsView } from './views/SettingsView.js';
import { AgentModal } from './components/AgentModal.js';
import { LoginModal } from './components/LoginModal.js';
import { QuickSwitch } from './components/QuickSwitch.js';

const OVERLAY_TITLES: Record<Exclude<ViewKey, 'chat'>, string> = {
  tasks: 'Tasks & delegation',
  approvals: 'Approvals',
  routines: 'All routines',
  memory: 'Memory',
  browser: 'Browser workspace',
  terminal: 'Terminal',
  tools: 'Skills & MCP manager',
  cu: 'Native Computer Use',
  settings: 'Settings',
};

function Shell(): React.ReactElement {
  const { booted, activeView, agentModal, loginModalOpen, toast, panel, navigate, securityState } = useApp();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && activeView !== 'chat') {
        // Let inner modals handle Escape first if any open.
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
      <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#000', color: '#b1b1b1' }} role="status">
        Opening Kimi Bot…
      </div>
    );
  }

  return (
    <div className={`kb-app ${panel && activeView === 'chat' ? 'with-panel' : ''}`} data-testid="app-shell">
      <MessengerSidebar />
      <main className="kb-main">
        <ChatView />
        {activeView !== 'chat' && (
          <section className="kb-workspace-overlay" aria-label={OVERLAY_TITLES[activeView]} data-testid={`overlay-${activeView}`}>
            <div className="kb-overlay-head">
              <span className="kb-overlay-title">{OVERLAY_TITLES[activeView]}</span>
              {securityState?.emergencyStopped && <span className="kb-overlay-alert">Emergency Stop active</span>}
              <span className="fill" />
              <button className="btn btn-sm" onClick={() => navigate('chat')} data-testid="close-workspace-overlay-btn"><PanelLeft size={13} /> Back to chat</button>
              <button className="kb-icon-btn" onClick={() => navigate('chat')} aria-label="Close workspace view" data-testid="close-workspace-overlay-icon"><X size={17} /></button>
            </div>
            <div className="kb-overlay-body">
              {activeView === 'tasks' && <TasksView />}
              {activeView === 'approvals' && <ApprovalsView />}
              {activeView === 'routines' && <RoutinesView />}
              {activeView === 'memory' && <MemoryView />}
              {activeView === 'browser' && <BrowserView />}
              {activeView === 'terminal' && <TerminalView />}
              {activeView === 'tools' && <SkillsMcpView />}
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
