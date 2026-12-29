import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, ArrowUp, Square, Paperclip, AtSign, Monitor, MoreHorizontal, ChevronRight, ChevronDown,
  ListChecks, Wrench, FolderPlus, ShieldAlert, Pin, Pencil, Users, GitBranch, Download, Archive, Trash2, PanelRightClose, PanelLeft, Copy, Mic,
} from 'lucide-react';
import type { Activity, Agent, Artifact, Message, SessionConfigOption, VoiceSnapshot } from '@kimi-bot/protocol';
import { api, fmtTime } from '../api.js';
import { Markdown, Modal, StatusBadge, ConfirmModal } from './common.js';
import { ApprovalCard } from './ApprovalCard.js';
import { BotAvatar } from './BotAvatar.js';
import { userBubbleColorsForAgent } from '../avatar.js';
import { GitWorktreePanel } from './Inspector.js';
import { useApp } from '../store.js';
import type { TranslateFn } from '../i18n.js';

type BaseItem =
  | { type: 'msg'; m: Message; ts: number; seq: number }
  | { type: 'act'; a: Activity; ts: number; seq: number }
  | { type: 'handoffs'; items: Message[]; ts: number; seq: number };

export function ChatView(): React.ReactElement {
  const {
    project, projectId, agents, conversations, activeConversationId, messages, activities, pendingApprovals,
    engineStatus, activeJobs, sessionConfigRevision, setAgentModal, setLoginModalOpen, openConversation,
    openDirectWithAgent, refreshProjects, refreshProjectData, refreshEngine, selectProject, showToast,
    panel, togglePanel, setPanel, setProfileTab, navigate, setSelectedTaskId, refreshAppState, securityState, artifacts, refreshArtifacts, t, lang, sidebarCollapsed, toggleSidebar,
  } = useApp();

  const conversation = conversations.find((c) => c.id === activeConversationId) ?? null;
  const isGroup = conversation?.kind === 'group';
  const primaryBot: Agent | null = useMemo(() => {
    if (!conversation) return null;
    const id = isGroup ? conversation.primaryAgentId : (conversation.primaryAgentId ?? conversation.agentIds[0]);
    return (id ? agents.find((a) => a.id === id) : null) ?? (conversation.agentIds[0] ? agents.find((a) => a.id === conversation.agentIds[0]) ?? null : null);
  }, [conversation, agents, isGroup]);

  const titleText = isGroup ? conversation?.title ?? t('groupFallbackTitle') : primaryBot?.name ?? conversation?.title ?? t('chatFallbackTitle');
  const chatBubbleVars = useMemo(() => {
    if (isGroup) return undefined;
    const c = userBubbleColorsForAgent(primaryBot);
    if (!c) return undefined;
    return { '--bubble-user': c.bg, '--bubble-user-fg': c.fg } as React.CSSProperties;
  }, [isGroup, primaryBot?.id, primaryBot?.avatarSeed, primaryBot?.role]);

  const [text, setText] = useState(() => loadDraft(activeConversationId));
  const [attachments, setAttachments] = useState<Artifact[]>([]);
  const attByConvRef = useRef(new Map<string, Artifact[]>());
  const [selectedMentions, setSelectedMentions] = useState<string[]>([]);
  const [mentionFilter, setMentionFilter] = useState<string | null>(null);
  const [sendAsTask, setSendAsTask] = useState(false);
  const [snapshot, setSnapshot] = useState<{ configOptions: SessionConfigOption[]; currentModeId: string | null } | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameVal, setRenameVal] = useState('');
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [deleteConvOpen, setDeleteConvOpen] = useState(false);
  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const [previewArtifact, setPreviewArtifact] = useState<{ name: string; content?: string; dataUrl?: string; sizeBytes?: number; type: string } | null>(null);
  const [stickToBottom, setStickToBottom] = useState(true);

  const composingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [voiceSnap, setVoiceSnap] = useState<VoiceSnapshot>({ phase: 'idle', mode: 'dictate', sessionText: '', level: 0, error: null, cancelled: false });
  const voiceSessionRef = useRef<{ active: boolean; baseText: string }>({ active: false, baseText: '' });
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const mergeVoiceText = (base: string, addition: string): string => {
    if (!addition.trim()) return base;
    return base.trim() ? `${base.trimEnd()} ${addition}` : addition;
  };

  useEffect(() => {
    const off = window.kimiBot.onVoice((snap) => {
      setVoiceSnap(snap);
      const sess = voiceSessionRef.current;
      if (snap.phase === 'starting' || snap.phase === 'listening' || snap.phase === 'stopping') {
        if (sess.active && snap.sessionText.trim()) setText(mergeVoiceText(sess.baseText, snap.sessionText));
      } else if (snap.phase === 'idle') {
        if (sess.active) {
          if (snap.cancelled) setText(sess.baseText);
          else setText(mergeVoiceText(sess.baseText, snap.sessionText));
          voiceSessionRef.current = { active: false, baseText: '' };
        }
      } else if (snap.phase === 'error') {
        if (sess.active) {
          setText(sess.baseText);
          voiceSessionRef.current = { active: false, baseText: '' };
        }
        if (snap.error) showToastRef.current(snap.error);
      }
    });
    return () => off();
  }, []);

  const voiceActive = voiceSnap.phase === 'starting' || voiceSnap.phase === 'listening' || voiceSnap.phase === 'stopping';
  const voiceActiveRef = useRef(voiceActive);
  voiceActiveRef.current = voiceActive;

  useEffect(() => () => {
    if (voiceSessionRef.current.active) {
      voiceSessionRef.current.active = false;
      void api('voiceCancel').catch(() => undefined);
    }
  }, []);
  const scrollPosByConv = useRef(new Map<string, number>());
  const prevConvIdRef = useRef<string | null>(null);
  const orderMapRef = useRef(new Map<string, number>());
  const orderCounterRef = useRef(0);

  const convJobs = useMemo(() => activeJobs.filter((j) => j.conversationId === activeConversationId), [activeJobs, activeConversationId]);
  const isBusy = convJobs.length > 0;
  const convApprovals = useMemo(() => pendingApprovals.filter((a) => a.conversationId === activeConversationId), [pendingApprovals, activeConversationId]);

  useEffect(() => {
    if (activeConversationId) {
      void api('sessionConfigSnapshot', { conversationId: activeConversationId }).then(setSnapshot).catch(() => undefined);
    } else {
      setSnapshot(null);
    }
  }, [activeConversationId, sessionConfigRevision]);

  // Switch conversation: save outgoing draft/attachments/scroll and restore incoming ones.
  useEffect(() => {
    if (voiceSessionRef.current.active) {
      voiceSessionRef.current.active = false;
      void api('voiceCancel').catch(() => undefined);
    }
    const prevId = prevConvIdRef.current;
    if (prevId && prevId !== activeConversationId) {
      saveDraft(prevId, text);
      attByConvRef.current.set(prevId, attachments);
      if (scrollRef.current) scrollPosByConv.current.set(prevId, scrollRef.current.scrollTop);
    }
    prevConvIdRef.current = activeConversationId;
    setText(activeConversationId ? loadDraft(activeConversationId) : '');
    setAttachments(activeConversationId ? (attByConvRef.current.get(activeConversationId) ?? []) : []);
    setSelectedMentions([]);
    setMentionFilter(null);
    setPlusMenuOpen(false);
    setMoreMenuOpen(false);
    setStickToBottom(true);
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (!el) return;
      const savedScroll = activeConversationId ? scrollPosByConv.current.get(activeConversationId) : undefined;
      el.scrollTop = savedScroll !== undefined ? savedScroll : el.scrollHeight;
    });
  }, [activeConversationId]);

  useEffect(() => {
    if (activeConversationId) saveDraft(activeConversationId, text);
  }, [text, activeConversationId]);

  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(132, Math.max(28, ta.scrollHeight))}px`;
  }, [text]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stickToBottom) el.scrollTop = el.scrollHeight;
  }, [messages, activities, convApprovals.length, stickToBottom, isBusy]);

  useEffect(() => {
    if (!projectId) return;
    void refreshArtifacts();
  }, [projectId, refreshArtifacts]);

  const orderSeq = (key: string): number => {
    const m = orderMapRef.current;
    let n = m.get(key);
    if (n === undefined) { n = ++orderCounterRef.current; m.set(key, n); }
    return n;
  };

  const timeline: Array<BaseItem> = useMemo(() => {
    const base: Array<BaseItem> = [
      ...messages.map((m) => ({ type: 'msg' as const, m, ts: Date.parse(m.createdAt) || 0, seq: orderSeq(`m:${m.id}`) })),
      ...activities.map((a) => ({ type: 'act' as const, a, ts: Date.parse(a.createdAt) || 0, seq: orderSeq(`a:${a.id}`) })),
    ];
    base.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    const out: BaseItem[] = [];
    for (const item of base) {
      if (item.type === 'msg' && item.m.kind === 'handoff') {
        const last = out[out.length - 1];
        if (last && last.type === 'handoffs') { last.items.push(item.m); continue; }
        out.push({ type: 'handoffs', items: [item.m], ts: item.ts, seq: item.seq });
      } else {
        out.push(item);
      }
    }
    return out;
  }, [messages, activities]);

  const engineReady = Boolean(engineStatus?.detected && engineStatus.authState === 'authenticated');
  const engineProbePending = !engineStatus?.checkedAt || engineStatus.authState === 'checking';
  const emergencyStopped = Boolean(securityState?.emergencyStopped);

  const send = useCallback(async () => {
    if (voiceSessionRef.current.active || voiceActiveRef.current) {
      voiceSessionRef.current.active = false;
      void api('voiceCancel').catch(() => undefined);
    }
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || !activeConversationId || !project) return;
    const clientRequestId = `req-${crypto.randomUUID()}`;
    const sentText = text;
    const attIds = attachments.map((a) => a.id);
    const prevText = text;
    const prevAtt = attachments;
    setText('');
    setAttachments([]);
    saveDraft(activeConversationId, '');
    setMentionFilter(null);
    setPlusMenuOpen(false);
    setStickToBottom(true);
    try {
      await api('conversationSend', {
        conversationId: activeConversationId,
        text: sentText.trim(),
        mentions: selectedMentions,
        clientRequestId,
        attachmentIds: attIds,
        asTask: sendAsTask,
      });
      setSelectedMentions([]);
    } catch (err) {
      setText(prevText);
      setAttachments(prevAtt);
      showToast(`Send failed: ${(err as Error).message}`);
    }
  }, [activeConversationId, attachments, project, selectedMentions, sendAsTask, showToast, text]);

  const startVoice = async (mode: 'dictate' | 'voice') => {
    if (voiceActive) {
      if (mode === 'dictate' || voiceSnap.mode === mode) {
        try { await api('voiceStop'); } catch (err) { showToast((err as Error).message); }
        return;
      }
      voiceSessionRef.current.active = false;
      await api('voiceCancel').catch(() => undefined);
    }
    voiceSessionRef.current = { active: true, baseText: text };
    try {
      await api('voiceStart', { mode, locale: 'en-US' });
    } catch (err) {
      voiceSessionRef.current = { active: false, baseText: '' };
      showToast((err as Error).message);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionFilter !== null && e.key === 'Escape') { setMentionFilter(null); return; }
    if (e.key === 'Enter' && !e.shiftKey) {
      if (composingRef.current || e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
      e.preventDefault();
      void send();
    }
  };

  const onTextChange = (val: string, selectionStart: number) => {
    setText(val);
    const before = val.slice(0, selectionStart);
    const m = before.match(/(?:^|\s)@([\p{L}\p{N}_-]*)$/u);
    if (m) setMentionFilter(m[1].toLowerCase());
    else setMentionFilter(null);
  };

  const insertMention = (a: Agent) => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const replaced = before.match(/@([\p{L}\p{N}_-]*)$/u)
      ? before.replace(/@([\p{L}\p{N}_-]*)$/u, `@${a.name.replace(/\s+/g, '')} `)
      : `${before}@${a.name.replace(/\s+/g, '')} `;
    setText(replaced + text.slice(pos));
    if (!selectedMentions.includes(a.id)) setSelectedMentions((prev) => [...prev, a.id]);
    setMentionFilter(null);
    setPlusMenuOpen(false);
    setTimeout(() => el?.focus(), 10);
  };

  const pickAttachments = async () => {
    if (!projectId) return;
    setPlusMenuOpen(false);
    try {
      const res = await api('attachmentsPick', { projectId, conversationId: activeConversationId });
      if (Array.isArray(res) && res.length) { setAttachments((prev) => [...prev, ...res]); void refreshArtifacts(); }
    } catch (err) {
      showToast(t('attachFailedToast', { msg: (err as Error).message }));
    }
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    if (!projectId || e.dataTransfer.files.length === 0) return;
    try {
      const paths = Array.from(e.dataTransfer.files).map((f) => window.kimiBot.getPathForFile(f)).filter(Boolean);
      if (paths.length) {
        const added = await api('attachmentsImportPaths', { projectId, conversationId: activeConversationId, paths });
        setAttachments((prev) => [...prev, ...added]); void refreshArtifacts();
      }
    } catch (err) {
      showToast(t('dropAttachFailedToast', { msg: (err as Error).message }));
    }
  };

  const mentionCandidates = mentionFilter !== null && conversation
    ? (isGroup ? agents.filter((a) => conversation.agentIds.includes(a.id)) : agents.filter((a) => !a.archivedAt)).filter(
        (a) => !mentionFilter || a.name.toLowerCase().replace(/\s+/g, '').includes(mentionFilter) || a.name.toLowerCase().includes(mentionFilter),
      )
    : [];

  const headerRight = conversation && (
    <div className="kb-head-right">
      {!isGroup && (
        <button className={`computer-btn ${panel === 'computer' ? 'active' : ''}`} onClick={() => togglePanel('computer')} aria-label={t('viewComputerAria')} title={t('agentComputerTitle')} data-testid="computer-btn">
          <Monitor size={17} />
        </button>
      )}
      <div style={{ position: 'relative' }}>
        <button className={`kb-icon-btn ${moreMenuOpen ? 'active' : ''}`} onClick={() => setMoreMenuOpen((v) => !v)} aria-label={t('conversationActions')} data-testid="chat-more-btn">
          <MoreHorizontal size={18} />
        </button>
        {moreMenuOpen && (
          <>
            <div className="kb-pop-backdrop" onClick={() => setMoreMenuOpen(false)} />
            <div className="kb-menu-pop right" role="menu">
              <button role="menuitem" onClick={() => { setPanel('profile'); setProfileTab('Overview'); setMoreMenuOpen(false); }}><PanelRightClose size={14} /> {isGroup ? t('groupDetailsItem') : t('botProfileItem')}</button>
              <button role="menuitem" onClick={async () => { await api('conversationUpdate', { conversationId: conversation.id, patch: { pinned: !conversation.pinned } }); await refreshProjectData(); setMoreMenuOpen(false); }}>
                <Pin size={14} /> {conversation.pinned ? t('unpinConversation') : t('pinConversation')}
              </button>
              <button role="menuitem" onClick={() => { setRenameVal(conversation.title); setRenameOpen(true); setMoreMenuOpen(false); }}><Pencil size={14} /> {t('renameAction')}</button>
              {isGroup && <button role="menuitem" onClick={() => { setDelegateOpen(true); setMoreMenuOpen(false); }} data-testid="group-delegate-btn"><Users size={14} /> {t('delegateCoordinatorItem')}</button>}
              {project?.repos.some((r) => r.isGit) && <button role="menuitem" onClick={() => { setGitOpen(true); setMoreMenuOpen(false); }} data-testid="git-worktrees-btn"><GitBranch size={14} /> {t('gitWorktreesItem')}</button>}
              <button role="menuitem" onClick={() => { navigate('browser'); setMoreMenuOpen(false); }}>{t('openBrowserWorkspace')}</button>
              <button role="menuitem" onClick={async () => {
                const r = await api('conversationExportMarkdown', { conversationId: conversation.id });
                if (r) showToast(t('exportSuccessToast', { path: r.exportedTo }));
                setMoreMenuOpen(false);
              }}><Download size={14} /> {t('exportMarkdownItem')}</button>
              <div className="kb-menu-sep" />
              <button role="menuitem" onClick={() => { setArchiveConfirm(true); setMoreMenuOpen(false); }}><Archive size={14} /> {t('archiveConversationItem')}</button>
              {isGroup && <button role="menuitem" className="danger" onClick={() => { setDeleteConvOpen(true); setMoreMenuOpen(false); }}><Trash2 size={14} /> {t('deleteGroupConvItem')}</button>}
            </div>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div className="kb-chat-column" data-testid="chat-view" style={chatBubbleVars}>
      <header className="kb-chat-head">
        <button className={`kb-icon-btn kb-side-toggle-in-head ${sidebarCollapsed ? 'active' : ''}`} onClick={toggleSidebar} aria-label={sidebarCollapsed ? t('sidebarCollapsedLabel') : t('sidebarExpandedLabel')} aria-expanded={!sidebarCollapsed} title={`${t('toggleSidebarAction')} (⌘B)`} data-testid="sidebar-toggle-btn">
          <PanelLeft size={17} />
        </button>
        <button className="kb-bot-title" onClick={() => { setProfileTab('Overview'); togglePanel('profile'); }} aria-label={t('openBotProfile')} data-testid="bot-title-btn">
          <BotAvatar agent={primaryBot} seed={isGroup ? conversation?.id : undefined} group={isGroup} size={20} showPresence={false} />
          <h1 className="ellipsis">{titleText}</h1>
        </button>
        <span className="fill" />
        <div className="kb-head-right">
          {conversation && (
            <div style={{ position: 'relative' }}>
              <button className={`kb-icon-btn ${modelMenuOpen ? 'active' : ''}`} onClick={() => setModelMenuOpen((v) => !v)} aria-label={t('modelAndModeAria')} title={t('modelAndModeTitle')} data-testid="model-menu-btn" style={{ fontSize: 11 }}>
                <ModeGlyph />
              </button>
              {modelMenuOpen && (
                <>
                  <div className="kb-pop-backdrop" onClick={() => setModelMenuOpen(false)} />
                  <div className="kb-model-pop" role="dialog" aria-label={t('modelAndModeDialog')}>
                    <ModelSelect cfgId="model" label={t('labelModel')} snapshot={snapshot} engineModels={engineStatus?.availableModels ?? []} conversationId={conversation.id} onUpdated={async () => setSnapshot(await api('sessionConfigSnapshot', { conversationId: conversation.id }))} />
                    <ModelSelect cfgId="thinking" label={t('labelThinking')} snapshot={snapshot} engineThinking={engineStatus?.availableThinking ?? []} conversationId={conversation.id} onUpdated={async () => setSnapshot(await api('sessionConfigSnapshot', { conversationId: conversation.id }))} />
                    <div className="kb-model-row">
                      <span>{t('labelMode')}</span>
                      <select className="select" value={snapshot?.currentModeId === 'plan' ? 'plan' : 'default'} onChange={async (e) => { await api('conversationSetMode', { conversationId: conversation.id, modeId: e.target.value }); setSnapshot(await api('sessionConfigSnapshot', { conversationId: conversation.id })); }} data-testid="mode-select">
                        <option value="default">{t('alwaysAskDefaultOpt')}</option>
                        <option value="plan">{t('planModeOpt')}</option>
                      </select>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        {headerRight}
      </header>

      {emergencyStopped && (
        <div className="kb-banner danger" role="alert" data-testid="emergency-banner">
          <ShieldAlert size={15} /> <span className="fill">{t('emergencyStopActiveMsg')}</span>
          <button className="btn btn-sm btn-primary" onClick={async () => { await api('securityResumeAfterStop'); await refreshAppState(); }} data-testid="resume-stop-btn">{t('resumeWorkspace')}</button>
        </div>
      )}
      {!engineReady && !emergencyStopped && (
        <div className={`kb-banner ${engineProbePending ? '' : 'warn'}`} data-testid="engine-setup-banner">
          {engineProbePending ? (
            <span className="small muted">{t('checkingEngine')}</span>
          ) : engineStatus?.authState === 'auth_required' ? (
            <>
              <span className="fill small">{t('kimiSignInRequired')}</span>
              <button className="btn btn-sm btn-primary" onClick={() => setLoginModalOpen(true)} data-testid="open-login-btn">{t('signInWithKimiBtn')}</button>
              <button className="btn btn-sm" onClick={() => void refreshEngine()}>{t('retryAction')}</button>
            </>
          ) : (
            <>
              <span className="fill small">{t('cliNotFoundBanner')}</span>
              <button className="btn btn-sm btn-primary" onClick={() => void api('engineSelectBinary')}>{t('locateCliBtn')}</button>
              <button className="btn btn-sm" onClick={() => void api('engineOpenInstallGuide')}>{t('installGuideBtn')}</button>
              <button className="btn btn-sm" onClick={() => void api('engineProbe', { force: true }).then(() => refreshEngine())}>Retry</button>
            </>
          )}
        </div>
      )}

      {!project ? (
        <div className="kb-empty-hero">
          <div className="kb-hero-mark"><BotAvatar seed="kb-lead" size={56} showPresence={false} /></div>
          <h2>{t('onboardTitle')}</h2>
          <p>{t('onboardBody')}</p>
          <button className="btn btn-primary" onClick={async () => {
            const created = await api('projectCreate', {});
            if (created) { await refreshProjects(); selectProject(created.id); }
          }} data-testid="onboarding-choose-folder"><FolderPlus size={15} /> {t('chooseWorkspaceFolderBtn')}</button>
        </div>
      ) : agents.filter((a) => !a.archivedAt).length === 0 && !conversation ? (
        <div className="kb-empty-hero">
          <h2>{t('meetFirstBotTitle')}</h2>
          <p>{t('meetFirstBotBody')}</p>
          <button className="btn btn-primary" onClick={() => setAgentModal({ open: true, agent: null })} data-testid="create-first-agent-btn"><Plus size={15} /> {t('createBotBtn')}</button>
        </div>
      ) : !conversation ? (
        <div className="kb-empty-hero">
          <p>{t('selectBotPrompt')}</p>
          {agents[0] && <button className="btn btn-primary" onClick={() => void openDirectWithAgent(agents[0].id)}>Open {agents[0].name}</button>}
        </div>
      ) : (
        <>
          <div
            className="kb-chat-area"
            ref={scrollRef}
            data-testid="chat-timeline"
            onScroll={(e) => {
              const el = e.currentTarget;
              const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
              setStickToBottom(nearBottom);
            }}
          >
            <div className="kb-transcript">
              <div className="kb-date">{timelineDateLabel(messages, lang, t)}</div>
              {messages.length === 0 && (
                <div className="kb-day-intro">
                  <BotAvatar agent={primaryBot} seed={isGroup ? conversation.id : undefined} group={isGroup} size={40} />
                  <div className="mt-4">{isGroup ? t('emptyGroupIntro', { count: conversation.agentIds.length }) : t('sayHelloTo', { name: titleText })}</div>
                </div>
              )}
              {timeline.map((item) => {
                if (item.type === 'msg') return <MessageBubble key={`m-${item.m.id}`} m={item.m} isGroup={Boolean(isGroup)} agents={agents} artifacts={artifacts} onOpenArtifact={async (id) => {
                  try { setPreviewArtifact(await api('artifactPreview', { artifactId: id })); } catch (e) { showToast((e as Error).message); }
                }} onOpenTask={(taskId) => { setSelectedTaskId(taskId); navigate('tasks'); }} />;
                if (item.type === 'act') return <ActivityInline key={`a-${item.a.id}`} a={item.a} />;
                return <HandoffLine key={`h-${item.items[0].id}`} items={item.items} agents={agents} />;
              })}

              {convApprovals.length > 0 && (
                <div className="kb-inline-approvals" data-testid="inline-approvals">
                  {convApprovals.map((a) => <ApprovalCard key={a.id} approval={a} />)}
                </div>
              )}
              {(isBusy || convApprovals.length > 0) && (
                <div className="kb-running-note" role="status" aria-live="polite" data-testid="running-status-note">
                  <span className="typing"><i /><i /><i /></span>
                  <span>{convApprovals.length > 0 ? t('waitingForApproval') : t('workingStatus')}</span>
                </div>
              )}
            </div>
          </div>

          <footer className="kb-compose-wrap" onDragOver={(e) => e.preventDefault()} onDrop={(e) => void onDrop(e)}>
            <div className="kb-compose-inner">
              {mentionCandidates.length > 0 && (
                <div className="mention-pop" role="listbox" aria-label={t('mentionTeammateAria')}>
                  {mentionCandidates.slice(0, 6).map((a) => (
                    <button key={a.id} type="button" className="nav-item" onMouseDown={(e) => { e.preventDefault(); insertMention(a); }}>
                      <BotAvatar agent={a} size={22} showPresence={false} /> <span>{a.name}</span> <span className="small muted">{a.role}</span>
                    </button>
                  ))}
                </div>
              )}
              {attachments.length > 0 && (
                <div className="kb-attachment-list" data-testid="attachment-list">
                  {attachments.map((a) => (
                    <span key={a.id} className="kb-attachment-chip">
                      <Paperclip size={12} /> <span className="ellipsis">{a.name}</span>
                      <button className="kb-chip-x" onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))} aria-label={t('removeAttachmentAria', { name: a.name })}><Square size={8} /></button>
                    </span>
                  ))}
                </div>
              )}
              {voiceSnap.phase !== 'idle' && (
                <div className={`kb-voice-bar ${voiceSnap.phase === 'error' ? 'error' : ''}`} role="status" data-testid="voice-live-bar">
                  <span className={`kb-voice-dot ${voiceSnap.phase === 'listening' ? 'live' : ''}`} />
                  <span className="kb-voice-status-label">
                    {voiceSnap.phase === 'starting' ? t('voiceStartingLabel') : voiceSnap.phase === 'stopping' ? t('voiceStoppingLabel') : voiceSnap.phase === 'error' ? t('voiceStartingLabel') : t('voiceListeningLabel')}
                  </span>
                  <span className="kb-voice-meter" aria-hidden="true">
                    {Array.from({ length: 10 }).map((_, idx) => <i key={idx} className={voiceSnap.level * 10 > idx ? 'on' : ''} />)}
                  </span>
                  <span className="kb-voice-preview ellipsis" dir="auto">{voiceSnap.sessionText || (voiceSnap.phase === 'error' ? (voiceSnap.error || '') : t('voiceEmptyHint'))}</span>
                  {voiceSnap.phase === 'error' ? (
                    <button type="button" className="kb-voice-bar-btn" onClick={() => setVoiceSnap((prev) => ({ ...prev, phase: 'idle', error: null }))} data-testid="voice-dismiss-error-btn">{t('voiceDoneBtn')}</button>
                  ) : (
                    <>
                      <button type="button" className="kb-voice-bar-btn" onClick={() => void api('voiceCancel').catch(() => undefined)} data-testid="voice-cancel-btn">{t('voiceCancelBtn')}</button>
                      <button type="button" className="btn btn-primary kb-voice-bar-done" onClick={() => void api('voiceStop').catch(() => undefined)} disabled={voiceSnap.phase === 'stopping'} data-testid="voice-stop-btn">{t('voiceDoneBtn')}</button>
                    </>
                  )}
                </div>
              )}
              <div className={`kb-composer ${(text.includes('\n') || text.length > 58) ? 'multiline' : ''}`}>
                <div style={{ position: 'relative', flexShrink: 0 }}>
                  <button className="kb-plus-circle" onClick={() => setPlusMenuOpen((v) => !v)} aria-label={t('attachFileItem')} data-testid="composer-plus-btn">
                    <Plus size={17} />
                  </button>
                  {plusMenuOpen && (
                    <>
                      <div className="kb-pop-backdrop" onClick={() => setPlusMenuOpen(false)} />
                      <div className="kb-plus-menu" role="menu" data-testid="composer-plus-menu">
                        <button role="menuitem" onClick={() => void pickAttachments()} data-testid="attach-btn"><Paperclip size={15} /> {t('attachFileItem')}</button>
                        <div className="kb-menu-sub-label"><AtSign size={13} /> {t('mentionBotLabel')}</div>
                        <div className="kb-mention-grid">
                          {(isGroup ? agents.filter((a) => conversation.agentIds.includes(a.id)) : agents.filter((a) => !a.archivedAt)).slice(0, 8).map((a) => (
                            <button key={a.id} role="menuitem" onClick={() => insertMention(a)}>{a.name}</button>
                          ))}
                        </div>
                        <div className="kb-menu-sep" />
                        <label className="kb-menu-toggle">
                          <input type="checkbox" checked={sendAsTask} onChange={(e) => setSendAsTask(e.target.checked)} />
                          <span className="fill">{t('sendAsTrackedTask')}</span>
                        </label>
                      </div>
                    </>
                  )}
                </div>
                <textarea
                  ref={textareaRef}
                  value={text}
                  onChange={(e) => onTextChange(e.target.value, e.target.selectionStart)}
                  onKeyDown={handleKeyDown}
                  onCompositionStart={() => { composingRef.current = true; }}
                  onCompositionEnd={() => { composingRef.current = false; }}
                  placeholder={t('messagePlaceholder', { name: titleText })}
                  aria-label={t('writeMessageAria')}
                  rows={1}
                  dir="auto"
                  data-testid="composer-input"
                />
                {voiceActive ? (
                  <button className="kb-voice-recording-btn" onClick={() => void api('voiceStop').catch((err) => showToast((err as Error).message))} aria-label={t('voiceStoppingLabel')} title={t('voiceStoppingLabel')} disabled={voiceSnap.phase === 'stopping'} data-testid="composer-voice-stop-circle">
                    <Square size={10} fill="currentColor" />
                  </button>
                ) : isBusy && (text.trim() || attachments.length > 0) ? (
                  <>
                    <button className="kb-composer-icon-btn kb-busy-stop-btn" onClick={() => void api('conversationCancel', { conversationId: conversation.id, agentId: isGroup ? undefined : primaryBot?.id })} aria-label={t('stopTurnAria')} title={t('stopTurnAria')} data-testid="stop-turn-btn">
                      <Square size={11} fill="currentColor" />
                    </button>
                    <button className="kb-send" disabled={!engineReady} onClick={() => void send()} aria-label={t('sendMessageAria')} data-testid="send-btn"><ArrowUp size={16} /></button>
                  </>
                ) : isBusy ? (
                  <button className="kb-send stop" onClick={() => void api('conversationCancel', { conversationId: conversation.id, agentId: isGroup ? undefined : primaryBot?.id })} aria-label={t('stopAgentAria')} title={t('stopAgentTitle')} data-testid="stop-turn-btn"><Square size={11} fill="currentColor" /></button>
                ) : (text.trim() || attachments.length > 0) ? (
                  <button className="kb-send" disabled={!engineReady} onClick={() => void send()} aria-label="Send message" data-testid="send-btn"><ArrowUp size={16} /></button>
                ) : (
                  <div className="kb-composer-right-idle">
                    <button className="kb-composer-icon-btn" onClick={() => void startVoice('dictate')} aria-label={t('voiceInputAction')} title={t('voiceInputAction')} data-testid="composer-mic-btn">
                      <Mic size={15} />
                    </button>
                    <button className="kb-voice-btn" onClick={() => void startVoice('voice')} aria-label={t('voiceModeAction')} title={t('voiceModeAction')} data-testid="composer-voice-mode-btn">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                        <path d="M4 10v4M8 6.5v11M12 3v18M16 7v10M20 10v4" />
                      </svg>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </footer>
        </>
      )}

      {renameOpen && conversation && (
        <Modal title={t('renameConversationTitle')} onClose={() => setRenameOpen(false)} footer={<><button className="btn" onClick={() => setRenameOpen(false)}>{t('cancelAction')}</button><button className="btn btn-primary" onClick={async () => { await api('conversationUpdate', { conversationId: conversation.id, patch: { title: renameVal.trim() || conversation.title } }); await refreshProjectData(); setRenameOpen(false); }}>{t('saveAction')}</button></>}>
          <input className="input" value={renameVal} onChange={(e) => setRenameVal(e.target.value)} maxLength={200} autoFocus />
        </Modal>
      )}
      {delegateOpen && conversation && isGroup && <DelegateModal conversation={conversation} agents={agents} onClose={() => setDelegateOpen(false)} />}
      {gitOpen && (
        <Modal title="Git & isolated worktrees" onClose={() => setGitOpen(false)} wide testId="git-modal">
          <GitWorktreePanel />
        </Modal>
      )}
      {archiveConfirm && conversation && (
        <ConfirmModal
          title={t('archiveConvConfirmTitle')}
          body={t('archiveConvConfirmBody')}
          confirmLabel={t('archiveBtnLabel')}
          onCancel={() => setArchiveConfirm(false)}
          onConfirm={async () => {
            await api('conversationUpdate', { conversationId: conversation.id, patch: { archived: true } });
            setArchiveConfirm(false);
            await refreshProjectData();
            const remaining = conversations.filter((c) => c.id !== conversation.id);
            if (remaining[0]) openConversation(remaining[0].id);
            else if (agents[0]) await openDirectWithAgent(agents[0].id);
          }}
        />
      )}
      {deleteConvOpen && conversation && (
        <ConfirmModal
          title={t('deleteGroupConfirmTitle')}
          body={t('deleteGroupConfirmBody')}
          confirmLabel={t('deleteAction')}
          danger
          onCancel={() => setDeleteConvOpen(false)}
          onConfirm={async () => {
            await api('conversationDelete', { conversationId: conversation.id, deleteProviderSession: false });
            setDeleteConvOpen(false);
            await refreshProjectData();
            if (agents[0]) await openDirectWithAgent(agents[0].id);
          }}
        />
      )}
      {previewArtifact && (
        <Modal title={previewArtifact.name} onClose={() => setPreviewArtifact(null)} wide>
          {previewArtifact.type === 'image' && previewArtifact.dataUrl ? <img src={previewArtifact.dataUrl} alt={previewArtifact.name} style={{ maxWidth: '100%', borderRadius: 10 }} /> : <pre className="pre-box" style={{ maxHeight: 460 }} dir="auto">{previewArtifact.content ?? t('binaryOrLargeFileLabel')}</pre>}
        </Modal>
      )}
    </div>
  );
}

function ModeGlyph(): React.ReactElement {
  return <ListChecks size={17} />;
}

function loadDraft(convId: string | null): string {
  if (!convId) return '';
  try {
    const all = JSON.parse(localStorage.getItem('kb.drafts.v1') || '{}') as Record<string, string>;
    return all[convId] ?? '';
  } catch { return ''; }
}

function saveDraft(convId: string, value: string): void {
  try {
    const all = JSON.parse(localStorage.getItem('kb.drafts.v1') || '{}') as Record<string, string>;
    if (value) all[convId] = value;
    else delete all[convId];
    localStorage.setItem('kb.drafts.v1', JSON.stringify(all));
  } catch { /* ignore */ }
}

function timelineDateLabel(messages: Message[], lang: string, t: TranslateFn): string {
  const iso = messages[0]?.createdAt;
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return t('todayLabel');
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${t('todayLabel')} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return d.toLocaleDateString(lang === 'fa' ? 'fa-IR' : undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

function ModelSelect({ cfgId, label, snapshot, engineModels, engineThinking, conversationId, onUpdated }: {
  cfgId: 'model' | 'thinking';
  label: string;
  snapshot: { configOptions: SessionConfigOption[] } | null;
  engineModels?: Array<{ value: string; name: string }>;
  engineThinking?: Array<{ value: string; name: string }>;
  conversationId: string;
  onUpdated: () => Promise<void>;
}): React.ReactElement | null {
  const { showToast, t } = useApp();
  const opt = (snapshot?.configOptions ?? []).find((o) => o.id === cfgId);
  const fallback = cfgId === 'model' ? engineModels ?? [] : engineThinking ?? [];
  const choices = opt?.options
    ? opt.options.flatMap((o) => ('options' in o && Array.isArray(o.options) ? o.options : 'value' in o ? [o] : [])).map((o) => ({ value: o.value, name: o.name }))
    : fallback;
  if (!choices.length) return null;
  const current = String(opt?.currentValue ?? '');
  return (
    <label className="kb-model-row">
      <span>{label}</span>
      <select className="select" value={current} onChange={async (e) => {
        try { await api('conversationSetOption', { conversationId, configId: cfgId, value: e.target.value }); await onUpdated(); } catch (err) { showToast((err as Error).message); }
      }}>
        {current === '' && <option value="">{t('defaultOptionLabel')}</option>}
        {choices.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
      </select>
    </label>
  );
}

function MessageBubble({ m, isGroup, agents, artifacts, onOpenArtifact, onOpenTask }: {
  m: Message; isGroup: boolean; agents: Agent[]; artifacts: Artifact[];
  onOpenArtifact: (id: string) => Promise<void>;
  onOpenTask: (taskId: string) => void;
}): React.ReactElement {
  const { t, showToast } = useApp();
  if (m.kind === 'notice') {
    return <div className="kb-notice-line" data-testid="message-notice" dir="auto">{m.content}</div>;
  }
  if (m.kind === 'task_receipt') {
    const st = String(m.metadata?.status ?? '');
    return (
      <div className="kb-inline-card kb-receipt-card" data-testid="task-receipt-card">
        <div className="kb-card-head">
          <span className="kb-card-icon"><ListChecks size={15} /></span>
          <span className="fill">
            <span className="kb-card-title">{String(m.content).split(':')[0]}</span>
            <span className="kb-card-sub">{fmtTime(m.createdAt)}</span>
          </span>
          {st && <StatusBadge status={st} />}
        </div>
        <div className="kb-report-line"><span className="fill" dir="auto">{String(m.content).slice(0, 400)}</span></div>
        {m.metadata?.taskId ? (
          <div className="kb-card-foot">
            <span className="fill" />
            <button className="btn btn-soft btn-sm" onClick={() => onOpenTask(String(m.metadata?.taskId))} data-testid="open-receipt-task-btn">{t('reviewTaskBtn')} <ChevronRight size={13} /></button>
          </div>
        ) : null}
      </div>
    );
  }

  const senderAgent = m.senderId ? agents.find((a) => a.id === m.senderId) ?? null : null;
  const senderName = m.agentName ?? senderAgent?.name ?? 'Bot';
  const attIds = Array.isArray(m.metadata?.attachmentIds) ? (m.metadata.attachmentIds as string[]) : [];

  if (m.senderType === 'user') {
    return (
      <article className="kb-msg user" data-testid="user-message">
        <div className="kb-message-body">
          {attIds.length > 0 && (
            <div className="kb-msg-atts">
              {attIds.map((id) => {
                const art = artifacts.find((a) => a.id === id);
                return <button key={id} className="kb-file-pill" onClick={() => void onOpenArtifact(id)}><Paperclip size={12} /> {art?.name ?? 'Attachment'}</button>;
              })}
            </div>
          )}
          <div className={`kb-bubble user ${!m.content.trim() ? 'empty' : ''}`} dir="auto">{m.content}</div>
        </div>
      </article>
    );
  }

  return (
    <article className={`kb-msg bot ${isGroup ? 'group-message' : ''}`} data-testid="agent-message">
      {isGroup && <BotAvatar agent={senderAgent} seed={senderAgent?.avatarSeed ?? m.senderId ?? senderName} size={23} showPresence={false} />}
      <div className="kb-message-body">
        {isGroup && <div className="kb-sender"><strong>{senderName}</strong><time className="mono" dir="ltr">{fmtTime(m.createdAt)}</time></div>}
        <div className="kb-bubble">
          <Markdown content={String(m.content)} />
        </div>
        <div className="kb-msg-actions">
          <button type="button" className="kb-msg-copy-btn" aria-label={t('copyAction')} title={t('copyAction')} data-testid="copy-message-btn" onClick={() => { void navigator.clipboard.writeText(String(m.content)).then(() => showToast(t('copiedAction'))).catch(() => undefined); }}>
            <Copy size={12} /> <span>{t('copyAction')}</span>
          </button>
        </div>
      </div>
    </article>
  );
}

function ActivityInline({ a }: { a: Activity }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const { t } = useApp();
  if (a.kind === 'plan') {
    const entries = (a.payload.entries ?? []) as Array<{ content: string; status: string }>;
    const done = entries.filter((e) => e.status === 'completed').length;
    const allDone = entries.length > 0 && done === entries.length;
    return (
      <div className="kb-inline-card" data-testid="plan-activity">
        <div className="kb-card-head" onClick={() => setOpen((v) => !v)} style={{ cursor: 'pointer' }}>
          <span className="kb-card-icon"><ListChecks size={15} /></span>
          <span className="fill"><span className="kb-card-title">{t('planTitle')}</span><span className="kb-card-sub">{t('stepsCompleteSub', { done, total: entries.length })}</span></span>
          <span className={`kb-state-pill ${allDone ? 'ok' : ''}`}>{allDone && <span className="kb-dot live" />}{allDone ? t('doneLabel') : <span dir="ltr" className="mono">{done}/{entries.length}</span>}</span>
        </div>
        <div className="kb-report-list">
          {(open ? entries : entries.slice(0, 5)).map((e, i) => (
            <div key={i} className="kb-report-line">
              <span className={e.status === 'completed' ? 'green' : 'dim'}>{e.status === 'completed' ? '✓' : e.status === 'in_progress' ? '▸' : '○'}</span>
              <span className="fill" dir="auto">{String(e.content)}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (a.kind === 'thought') {
    return (
      <details className="kb-thought-line">
        <summary>{t('thinkingSummary')}</summary>
        <div className="pre-box" dir="auto">{String(a.payload.text ?? '')}</div>
      </details>
    );
  }
  if (a.kind !== 'tool') return <></>;
  const outText = String(a.payload.outputText ?? '');
  const rawInput = a.payload.rawInput;
  const command = rawInput && typeof rawInput === 'object' && typeof (rawInput as Record<string, unknown>).command === 'string' ? String((rawInput as Record<string, unknown>).command) : null;
  return (
    <div className="kb-tool-line" data-testid="tool-activity">
      <button className="kb-tool-head" onClick={() => setOpen((v) => !v)}>
        <Wrench size={13} />
        <span className="fill ellipsis" dir={command ? 'ltr' : 'auto'}>{command ? `$ ${command}` : a.title}</span>
        <StatusBadge status={a.status} />
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <div className="kb-tool-body">
          {!command && rawInput != null && <pre className="pre-box" dir="ltr">{typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput, null, 2)}</pre>}
          {outText && <pre className="pre-box" dir="ltr">{outText}</pre>}
        </div>
      )}
    </div>
  );
}

function HandoffLine({ items, agents }: { items: Message[]; agents: Agent[] }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const { t } = useApp();
  const [detail, setDetail] = useState<{ title: string; taskId: string; messages: Message[]; status: string } | null>(null);

  const botIds: string[] = [];
  for (const m of items) {
    const from = String(m.metadata?.fromAgentId ?? m.senderId ?? '');
    const to = String(m.metadata?.targetAgentId ?? '');
    for (const id of [from, to]) if (id && agents.some((a) => a.id === id) && !botIds.includes(id)) botIds.push(id);
  }
  const shownBots = botIds.slice(0, 3).map((id) => agents.find((a) => a.id === id)).filter((a): a is Agent => Boolean(a));

  return (
    <>
      <div className="kb-event-line">
        <button onClick={() => setOpen(true)} data-testid="handoff-event-btn">
          <span className="mini-avatars">
            {shownBots.map((b) => <BotAvatar key={b.id} agent={b} size={15} showPresence={false} />)}
          </span>
          <span>{t('handoffMessagesCount', { count: items.length, bots: Math.max(1, botIds.length) })}</span>
          <ChevronRight size={13} />
        </button>
      </div>
      {open && (
        <Modal title={t('teammateExchangeTitle', { count: items.length })} onClose={() => { setOpen(false); setDetail(null); }} wide>
          <div className="form-grid-1">
            <p className="small muted">{t('teammateExchangeBody')}</p>
            {items.map((m) => (
              <div key={m.id} className="kb-line-item">
                <div className="fill">
                  <b>{m.content}</b>
                  <small>{fmtTime(m.createdAt)}</small>
                </div>
                {m.metadata?.taskId ? (
                  <button className="btn btn-sm" onClick={async () => {
                    const d = await api('taskDetail', { taskId: String(m.metadata?.taskId) });
                    setDetail({ title: d.task.brief.slice(0, 100), taskId: d.task.id, messages: d.messages ?? [], status: d.task.status });
                  }}>{t('viewAgentExchange')}</button>
                ) : null}
              </div>
            ))}
            {detail && (
              <div className="kb-subexchange">
                <div className="row space-between">
                  <b>{detail.title}</b>
                  <StatusBadge status={detail.status} />
                </div>
                {detail.messages.map((mm) => (
                  <div key={mm.id} className="kb-sub-msg" dir="auto">
                    <small className="dim">{mm.senderType === 'user' ? t('delegatorBriefLabel') : mm.senderType === 'system' ? t('systemLabel') : mm.agentName ?? t('botFallbackName')} · {fmtTime(mm.createdAt)}</small>
                    <div>{mm.content}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

function DelegateModal({ conversation, agents, onClose }: { conversation: { id: string; agentIds: string[] }; agents: Agent[]; onClose: () => void }): React.ReactElement {
  const { showToast, refreshProjectData, t } = useApp();
  const members = agents.filter((a) => conversation.agentIds.includes(a.id));
  const defaultCoord = members.find((m) => m.role === 'tech-lead') ?? members[0];
  const [coordId, setCoordId] = useState(defaultCoord?.id ?? '');
  const [brief, setBrief] = useState('');
  const [specialists, setSpecialists] = useState<string[]>(members.filter((m) => m.id !== defaultCoord?.id).map((m) => m.id));
  const [parallel, setParallel] = useState(true);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      await api('groupDelegationRun', { conversationId: conversation.id, coordinatorAgentId: coordId, brief, specialistAgentIds: specialists, parallel });
      await refreshProjectData();
      showToast(t('delegationSentToast'));
      onClose();
    } catch (err) {
      showToast(t('delegationFailedToast', { msg: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t('delegateModalTitle')} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('cancelAction')}</button><button className="btn btn-primary" disabled={busy || !brief.trim() || specialists.length === 0} onClick={() => void run()} data-testid="run-delegation-btn">{t('startDelegationBtn')}</button></>}>
      <div className="form-grid-1">
        <label className="field-label">{t('goalBriefLabel')}<textarea className="textarea" rows={4} value={brief} onChange={(e) => setBrief(e.target.value)} /></label>
        <label className="field-label">{t('coordinatorLabel')}<select className="select" value={coordId} onChange={(e) => setCoordId(e.target.value)}>{members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <div className="field-label">{t('specialistsLabel')}</div>
        {members.filter((m) => m.id !== coordId).map((m) => (
          <label key={m.id} className="check-row"><input type="checkbox" checked={specialists.includes(m.id)} onChange={(e) => setSpecialists((prev) => e.target.checked ? [...prev, m.id] : prev.filter((x) => x !== m.id))} />{m.name}</label>
        ))}
        <label className="check-row"><input type="checkbox" checked={parallel} onChange={(e) => setParallel(e.target.checked)} />{t('delegateParallelLabel')}</label>
      </div>
    </Modal>
  );
}
