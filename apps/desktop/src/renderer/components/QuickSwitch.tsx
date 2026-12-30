import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './common.js';
import { api } from '../api.js';
import { useApp } from '../store.js';
import { te } from '../locales-extra.js';
import { localizeRole, localizeStatus } from '../i18n.js';

interface Item {
  group: string;
  id: string;
  label: string;
  sub: string;
  run: () => void;
}

export function QuickSwitch(): React.ReactElement {
  const {
    quickSwitchOpen,
    setQuickSwitchOpen,
    projects,
    projectId,
    agents,
    conversations,
    tasks,
    navigate, setAgentModal, openPlugins, openSettings,
    selectProject,
    openConversation,
    openDirectWithAgent,
    setSelectedTaskId,
    t: tr,
  } = useApp();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (quickSwitchOpen) {
      setQuery('');
      setIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [quickSwitchOpen]);

  const items: Item[] = useMemo(() => {
    if (!quickSwitchOpen) return [];
    const viewSub = te('viewCategoryLabel');
    const actionsG = 'Actions';
    const settingsG = 'Settings';
    const botsG = 'Bots';
    const list: Item[] = [
      { group: botsG, id: 'new-bot-action', label: tr('newBot'), sub: actionsG, run: () => setAgentModal({ open: true, agent: null }) },
      { group: actionsG, id: 'v-tasks', label: te('goToTasksItem'), sub: viewSub, run: () => navigate('tasks') },
      { group: actionsG, id: 'v-approvals', label: te('goToApprovalsItem'), sub: viewSub, run: () => navigate('approvals') },
      { group: actionsG, id: 'v-plugins', label: tr('pluginsLabel'), sub: viewSub, run: () => openPlugins('discover') },
      { group: actionsG, id: 'v-routines', label: te('goToRoutinesItem'), sub: viewSub, run: () => navigate('routines') },
      { group: actionsG, id: 'v-memory', label: te('goToMemoryItem'), sub: viewSub, run: () => navigate('memory') },
      { group: actionsG, id: 'v-browser', label: te('goToBrowserItem'), sub: viewSub, run: () => navigate('browser') },
      { group: actionsG, id: 'v-terminal', label: te('goToTerminalItem'), sub: viewSub, run: () => navigate('terminal') },
      { group: actionsG, id: 'upd-check', label: 'Check for updates', sub: actionsG, run: () => { void api('updatesCheck', { manual: true }); openSettings('updates'); } },
      { group: settingsG, id: 'v-settings', label: te('goToSettingsItem'), sub: viewSub, run: () => navigate('settings') },
      { group: settingsG, id: 'v-shortcuts', label: 'Keyboard shortcuts', sub: settingsG, run: () => openSettings('about') },
    ];
    for (const a of agents) list.push({ group: botsG, id: `a-${a.id}`, label: a.name, sub: `${te('teammateCategoryLabel')} · ${localizeRole(a.role)}`, run: () => void openDirectWithAgent(a.id) });
    for (const c of conversations) if (c.kind !== 'task') list.push({ group: botsG, id: `c-${c.id}`, label: c.title, sub: `${te('conversationCategoryLabel')}`, run: () => openConversation(c.id) });
    for (const taskItem of tasks.slice(0, 30)) list.push({ group: actionsG, id: `t-${taskItem.id}`, label: taskItem.brief.slice(0, 80), sub: `${te('taskCategoryLabel')} · ${localizeStatus(taskItem.status)}`, run: () => { setSelectedTaskId(taskItem.id); navigate('tasks'); } });
    for (const p of projects) list.push({ group: settingsG, id: `p-${p.id}`, label: te('switchProjectItem', { name: p.name }), sub: te('workspaceCategoryLabel'), run: () => selectProject(p.id) });
    void projectId;
    const q = query.trim().toLowerCase();
    return (q ? list.filter((i) => i.label.toLowerCase().includes(q) || i.sub.toLowerCase().includes(q)) : list).slice(0, 40);
  }, [agents, conversations, navigate, openConversation, openDirectWithAgent, projectId, projects, quickSwitchOpen, query, selectProject, setSelectedTaskId, tasks, setAgentModal, openPlugins, openSettings]);

  if (!quickSwitchOpen) return <></>;

  const exec = (i: Item) => {
    setQuickSwitchOpen(false);
    i.run();
  };

  return (
    <Modal title={te('quickSwitchTitle')} onClose={() => setQuickSwitchOpen(false)} testId="quick-switch-modal">
      <input
        ref={inputRef}
        className="input"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setIndex((i) => Math.min(items.length - 1, i + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex((i) => Math.max(0, i - 1));
          } else if (e.key === 'Enter' && items[index]) {
            e.preventDefault();
            exec(items[index]);
          }
        }}
        placeholder={te('quickSwitchPh')}
        data-testid="quick-switch-input"
      />
      <div className="quick-switch-list">
        {items.map((it, i) => (
          <React.Fragment key={it.id}>
          {(i === 0 || items[i - 1].group !== it.group) && <div className="kb-mention-group">{it.group}</div>}
          <button type="button" key={it.id} className={`nav-item ${i === index ? 'active' : ''}`} style={{ width: '100%', margin: '1px 0' }} onClick={() => exec(it)} onMouseEnter={() => setIndex(i)}>
            <span className="nav-item-label" dir="auto">{it.label}</span>
            <span className="small muted" dir="auto">{it.sub}</span>
          </button>
          </React.Fragment>
        ))}
        {items.length === 0 && <div className="small muted quick-switch-empty">{te('noMatchesText')}</div>}
      </div>
    </Modal>
  );
}
