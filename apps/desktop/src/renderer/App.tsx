import React, { useEffect } from 'react';
import { AppProvider, useApp } from './store.js';
import { Sidebar } from './components/Sidebar.js';
import { ChatView } from './components/ChatView.js';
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

function Shell(): React.ReactElement {
  const { booted, activeView, agentModal, loginModalOpen, toast, menuAction, project, navigate } = useApp();

  // Handle menu actions that require project context
  useEffect(() => {
    if (!menuAction) return;
    if (menuAction.action === 'new-chat' && project) {
      // ChatView handles Cmd+N listener, also handle native menu item via creating via store
      navigate('chat');
    }
  }, [menuAction, project, navigate]);

  if (!booted) {
    return (
      <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }} role="status">
        Loading Kimi Bot workspace…
      </div>
    );
  }

  return (
    <div className="app-shell">
      <Sidebar />
      <main className="main-area">
        {activeView === 'chat' && <ChatView />}
        {activeView === 'tasks' && <TasksView />}
        {activeView === 'approvals' && <ApprovalsView />}
        {activeView === 'routines' && <RoutinesView />}
        {activeView === 'memory' && <MemoryView />}
        {/* Keep browser component mounted to preserve tabs state; hide with CSS only via bounds */}
        <div style={{ display: activeView === 'browser' ? 'contents' : 'none', flex: 1, minHeight: 0 }}>
          {activeView === 'browser' ? <BrowserView /> : null}
        </div>
        {activeView === 'terminal' && <TerminalView />}
        {activeView === 'tools' && <SkillsMcpView />}
        {activeView === 'cu' && <CuView />}
        {activeView === 'settings' && <SettingsView />}
      </main>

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
