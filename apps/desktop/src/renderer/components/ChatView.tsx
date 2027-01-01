import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, ArrowUp, Square, Paperclip, AtSign, Monitor, MoreHorizontal, ChevronRight,
  ListChecks, FolderPlus, ShieldAlert, Pin, Pencil, Users, GitBranch, Download, Archive, Trash2, PanelRightClose, PanelLeft, Copy, Mic, ArrowDown, FileText,
} from 'lucide-react';
import type { Activity, Agent, Artifact, Message, SessionConfigOption, VoiceSnapshot, SkillInfo } from '@kimi-bot/protocol';
import { api, fmtTime } from '../api.js';
import { Markdown, Modal, StatusBadge, ConfirmModal } from './common.js';
import { ApprovalCard } from './ApprovalCard.js';
import { RunErrorBanner } from './RunErrorBanner.js';
import { FloatingMenu } from './MenuOverlay.js';
import { FileCard } from './FileCard.js';
import { FilePreviewView } from './FilePreviewView.js';
import { ToolRunCard, RunStatusChip } from './ToolRunCard.js';
import { isStructuredContent } from '../code-highlight.js';
import { presentRunError } from '../run-error-presentation.js';
import { BotAvatar } from './BotAvatar.js';
import { GitWorktreePanel } from './Inspector.js';
import { useApp } from '../store.js';
import type { TranslateFn } from '../i18n.js';
import { AppSelect } from './app-select.js';

type BaseItem =
  | { type: 'msg'; m: Message; ts: number; seq: number }
  | { type: 'act'; a: Activity; ts: number; seq: number }
  | { type: 'handoffs'; items: Message[]; ts: number; seq: number };

export function ChatView(): React.ReactElement {
  const {
    project, projectId, agents, conversations, activeConversationId, messages, activities, hasOlderMessages, loadingOlderMessages, loadOlderMessages, pendingApprovals,
    engineStatus, settings, activeJobs, sessionConfigRevision, setAgentModal, setLoginModalOpen, openConversation,
    openDirectWithAgent, refreshProjects, refreshProjectData, refreshEngine, selectProject, showToast,
    panel, togglePanel, setPanel, setProfileTab, navigate, setSelectedTaskId, refreshAppState, securityState, artifacts, refreshArtifacts, t, sidebarCollapsed, toggleSidebar,
  } = useApp();

  const conversation = conversations.find((c) => c.id === activeConversationId) ?? null;
  const isGroup = conversation?.kind === 'group';
  const primaryBot: Agent | null = useMemo(() => {
    if (!conversation) return null;
    const id = isGroup ? conversation.primaryAgentId : (conversation.primaryAgentId ?? conversation.agentIds[0]);
    return (id ? agents.find((a) => a.id === id) : null) ?? (conversation.agentIds[0] ? agents.find((a) => a.id === conversation.agentIds[0]) ?? null : null);
  }, [conversation, agents, isGroup]);

  const titleText = isGroup ? conversation?.title ?? t('groupFallbackTitle') : primaryBot?.name ?? conversation?.title ?? t('chatFallbackTitle');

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
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [contextFile, setContextFile] = useState<{ id: string; name: string } | null>(null);
  const [composerErr, setComposerErr] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<'raw' | 'preview'>('raw');
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionSkills, setMentionSkills] = useState<SkillInfo[]>([]);
  const [mentionPlugins, setMentionPlugins] = useState<Array<{ id: string; displayName: string; enabled: boolean }>>([]);
  const [stickToBottom, setStickToBottom] = useState(true);
  const prependAnchorRef = useRef<{ height: number; top: number } | null>(null);
  const handleOpenArtifact = useCallback((id: string) => { setPreviewId(id); }, []);
  const handleOpenTask = useCallback((taskId: string) => { setSelectedTaskId(taskId); navigate('tasks'); }, [setSelectedTaskId, navigate]);
  const handleLoadOlderClick = useCallback(() => {
    const el = scrollRef.current;
    if (el) prependAnchorRef.current = { height: el.scrollHeight, top: el.scrollTop };
    void loadOlderMessages();
  }, [loadOlderMessages]);

  const composingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const plusBtnRef = useRef<HTMLButtonElement>(null);
  const modelBtnRef = useRef<HTMLButtonElement>(null);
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
    setContextFile(null);
    setComposerErr(null);
    setPreviewMode('raw');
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
    let raf = 0;
    raf = requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.style.height = 'auto';
      const h = Math.min(132, Math.max(28, ta.scrollHeight));
      ta.style.height = `${h}px`;
      ta.style.overflowY = ta.scrollHeight > 132 ? 'auto' : 'hidden';
    });
    return () => cancelAnimationFrame(raf);
  }, [text, attachments.length, contextFile, previewMode]);

  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    if (!anchor) return;
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight - anchor.height + anchor.top;
    prependAnchorRef.current = null;
  }, [messages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prependAnchorRef.current) return;
    if (stickToBottom) el.scrollTop = el.scrollHeight;
  }, [messages, activities, convApprovals.length, stickToBottom, isBusy]);

  useEffect(() => {
    if (!projectId) { setMentionSkills([]); return; }
    void refreshArtifacts();
    void api('skillsList', { projectId }).then((list: SkillInfo[]) => setMentionSkills(Array.isArray(list) ? list.filter((sk) => sk.reviewState !== 'staged') : [])).catch(() => setMentionSkills([]));
  }, [projectId, refreshArtifacts]);

  useEffect(() => {
    void api('pluginsInstalled', {}).then((list: Array<{ id: string; displayName: string; enabled: boolean }>) => setMentionPlugins(Array.isArray(list) ? list : [])).catch(() => setMentionPlugins([]));
  }, []);

  useEffect(() => { setMentionIndex(0); }, [mentionFilter]);

  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPlusMenuOpen(false);
        setModelMenuOpen(false);
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, []);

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
    if ((!trimmed && attachments.length === 0 && !contextFile) || !activeConversationId || !project) return;
    const clientRequestId = `req-${crypto.randomUUID()}`;
    const sentText = text;
    const attIds = Array.from(new Set([...attachments.map((a) => a.id), ...(contextFile ? [contextFile.id] : [])]));
    const prevText = text;
    const prevAtt = attachments;
    setText('');
    setAttachments([]);
    setContextFile(null);
    setPreviewMode('raw');
    setComposerErr(null);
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
      const msg = (err as Error).message || ('Send failed');
      setComposerErr(msg.replace(/sessionId[:=]\s*\S+/gi, '').replace(/fake-sess-[a-z0-9-]+/gi, '').slice(0, 300));
      showToast(msg.replace(/sessionId[:=]\s*\S+/gi, '[session]').slice(0, 160));
    }
  }, [activeConversationId, attachments, contextFile, project, selectedMentions, sendAsTask, showToast, text]);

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
    if (e.key === 'Escape' && mentionFilter !== null) { e.preventDefault(); setMentionFilter(null); return; }
    if (mentionFilter !== null && mentionItems.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((i) => (i + 1) % mentionItems.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex((i) => (i - 1 + mentionItems.length) % mentionItems.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); chooseMentionItem(mentionItems[Math.min(mentionIndex, mentionItems.length - 1)]!); return; }
    }
    if (e.key === 'Enter') {
      if (composingRef.current || e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
      const cmd = e.metaKey || e.ctrlKey;
      const shouldSend = settings.sendWithCmdEnter ? cmd : (!e.shiftKey || cmd);
      if (shouldSend) { e.preventDefault(); void send(); }
    }
  };

  const importClipboardFiles = async (files: FileList | File[]) => {
    if (!projectId) return;
    const arr = Array.from(files).slice(0, 10);
    if (!arr.length) return;
    const paths: string[] = [];
    const blobs: File[] = [];
    for (const f of arr) {
      const p = window.kimiBot.getPathForFile(f);
      if (p) paths.push(p);
      else blobs.push(f);
    }
    try {
      const added: Artifact[] = [];
      if (paths.length) added.push(...(await api('attachmentsImportPaths', { projectId, conversationId: activeConversationId, paths })));
      for (const b of blobs) {
        const buf = new Uint8Array(await b.arrayBuffer());
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        const ext = (b.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        const name = b.name && b.name.includes('.') ? b.name : `clipboard-${Date.now()}.${ext}`;
        const one = await api('attachmentsImportData', { projectId, conversationId: activeConversationId, name, dataBase64: btoa(bin) });
        added.push(one);
      }
      if (added.length) { setAttachments((prev) => [...prev, ...added]); void refreshArtifacts(); }
    } catch (err) {
      showToast(t('attachFailedToast', { msg: (err as Error).message }));
    }
  };

  const onPasteComposer = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (e.clipboardData.files && e.clipboardData.files.length > 0) {
      e.preventDefault();
      void importClipboardFiles(e.clipboardData.files);
    }
  };

  const onTextChange = (val: string, selectionStart: number) => {
    setText(val);
    const before = val.slice(0, selectionStart);
    const m = before.match(/(?:^|\s)@([\p{L}\p{N}_-]*)$/u);
    if (m) setMentionFilter(m[1].toLowerCase());
    else setMentionFilter(null);
  };

  const mentionItems = useMemo(() => {
    if (mentionFilter === null || !conversation) return [] as Array<{ key: string; kind: 'agent' | 'plugin' | 'skill'; label: string; value: string; statusText?: string; kindLabel: string; agent?: Agent }>;
    const q = mentionFilter.trim().toLowerCase();
    const out: Array<{ key: string; kind: 'agent' | 'plugin' | 'skill'; label: string; value: string; statusText?: string; kindLabel: string; agent?: Agent }> = [];
    for (const a of agents) {
      if (a.archivedAt) continue;
      if (isGroup && !conversation.agentIds.includes(a.id)) continue;
      if (q && !a.name.toLowerCase().includes(q)) continue;
      out.push({ key: `a:${a.id}`, kind: 'agent', label: a.name, value: `@${a.name.replace(/\s+/g, '')}`, kindLabel: 'Bot', agent: a });
    }
    for (const plg of mentionPlugins) {
      if (q && !plg.displayName.toLowerCase().includes(q)) continue;
      out.push({ key: `p:${plg.id}`, kind: 'plugin', label: plg.displayName, value: plg.displayName, statusText: plg.enabled ? t('pluginStatusEnabled') : t('pluginStatusDisabled'), kindLabel: 'Plugin' });
    }
    for (const sk of mentionSkills) {
      if (q && !sk.name.toLowerCase().includes(q)) continue;
      const enabled = Array.isArray(sk.enabledScopes) && sk.enabledScopes.length > 0;
      out.push({ key: `s:${sk.id}`, kind: 'skill', label: sk.name, value: sk.name, statusText: enabled ? t('pluginStatusEnabled') : t('pluginStatusDisabled'), kindLabel: 'Skill' });
    }
    return out.slice(0, 10);
  }, [mentionFilter, conversation, agents, mentionPlugins, mentionSkills, isGroup, t]);

  const insertTextToken = (token: string) => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const replaced = before.match(/@([\p{L}\p{N}_-]*)$/u)
      ? before.replace(/@([\p{L}\p{N}_-]*)$/u, token)
      : `${before}${token}`;
    setText(replaced + text.slice(pos));
    setMentionFilter(null);
    setPlusMenuOpen(false);
    setTimeout(() => el?.focus(), 10);
  };

  const insertMention = (a: Agent) => {
    insertTextToken(`@${a.name.replace(/\s+/g, '')} `);
    if (!selectedMentions.includes(a.id)) setSelectedMentions((prev) => [...prev, a.id]);
    setPlusMenuOpen(false);
  };

  const chooseMentionItem = (it: { kind: 'agent' | 'plugin' | 'skill'; value: string; agent?: Agent }) => {
    if (it.kind === 'agent' && it.agent) insertMention(it.agent);
    else insertTextToken(it.value + ' ');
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

  const headerRight = conversation && (
    <div className="kb-head-right">
      {!isGroup && (
        <button className={`computer-btn ${panel === 'computer' ? 'active' : ''}`} onClick={() => togglePanel('computer')} aria-label={t('viewComputerAria')} title={t('agentComputerTitle')} data-testid="computer-btn">
          <Monitor size={17} />
        </button>
      )}
      <div style={{ position: 'relative' }}>
        <button ref={moreBtnRef} className={`kb-icon-btn ${moreMenuOpen ? 'active' : ''}`} onClick={() => setMoreMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={moreMenuOpen} aria-label={t('conversationActions')} data-testid="chat-more-btn">
          <MoreHorizontal size={18} />
        </button>
        {moreMenuOpen && (
          <FloatingMenu anchorRef={moreBtnRef} placement="bottom" align="end" className="kb-menu-pop" onClose={() => setMoreMenuOpen(false)} style={{ minWidth: 240 }}>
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
          </FloatingMenu>
        )}
      </div>
    </div>
  );

  const isComposerExpanded: boolean = text.includes('\n') || text.length > 90 || attachments.length > 0 || contextFile != null;
  const hasContentToSend: boolean = Boolean(text.trim() || attachments.length > 0 || contextFile);

  const plusControl = (
    <div style={{ position: 'relative', flexShrink: 0 }}>
      <button ref={plusBtnRef} type="button" className="kb-plus-circle" onClick={() => setPlusMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={plusMenuOpen} aria-label={t('attachFileItem')} data-testid="composer-plus-btn">
        <Plus size={17} />
      </button>
      {plusMenuOpen && (
        <FloatingMenu anchorRef={plusBtnRef} placement="top" className="kb-plus-menu" onClose={() => setPlusMenuOpen(false)} testId="composer-plus-menu" autoFocus={false} style={{ width: 272, maxWidth: 'calc(100vw - 16px)' }}>
            <button role="menuitem" onClick={() => void pickAttachments()} data-testid="attach-btn"><Paperclip size={15} /> {t('attachFileItem')}</button>
            <div className="kb-menu-sub-label"><AtSign size={13} /> {t('mentionBotLabel')}</div>
            <div className="kb-mention-grid">
              {(isGroup ? agents.filter((a) => conversation && conversation.agentIds.includes(a.id)) : agents.filter((a) => !a.archivedAt)).slice(0, 8).map((a) => (
                <button key={a.id} role="menuitem" onClick={() => insertMention(a)}>{a.name}</button>
              ))}
            </div>
            <div className="kb-menu-sep" />
            <label className="kb-menu-toggle">
              <input type="checkbox" checked={sendAsTask} onChange={(e) => setSendAsTask(e.target.checked)} />
              <span className="fill">{t('sendAsTrackedTask')}</span>
            </label>
        </FloatingMenu>
      )}
    </div>
  );

  const rightControls = voiceActive ? (
    <button type="button" className="kb-voice-recording-btn" onClick={() => void api('voiceStop').catch((err) => showToast((err as Error).message))} aria-label={t('voiceStoppingLabel')} title={t('voiceStoppingLabel')} disabled={voiceSnap.phase === 'stopping'} data-testid="composer-voice-stop-circle">
      <Square size={10} fill="currentColor" />
    </button>
  ) : isBusy && hasContentToSend ? (
    <>
      <button type="button" className="kb-composer-icon-btn kb-busy-stop-btn" onClick={() => conversation && void api('conversationCancel', { conversationId: conversation.id, agentId: isGroup ? undefined : primaryBot?.id })} aria-label={t('stopTurnAria')} title={t('stopTurnAria')} data-testid="stop-turn-btn">
        <Square size={11} fill="currentColor" />
      </button>
      <button type="button" className="kb-send" disabled={!engineReady} onClick={() => void send()} aria-label={t('sendMessageAria')} data-testid="send-btn"><ArrowUp size={16} /></button>
    </>
  ) : isBusy ? (
    <button type="button" className="kb-send stop" onClick={() => conversation && void api('conversationCancel', { conversationId: conversation.id, agentId: isGroup ? undefined : primaryBot?.id })} aria-label={t('stopAgentAria')} title={t('stopAgentTitle')} data-testid="stop-turn-btn"><Square size={11} fill="currentColor" /></button>
  ) : hasContentToSend ? (
    <button type="button" className="kb-send" disabled={!engineReady} onClick={() => void send()} aria-label={t('sendMessageAria')} data-testid="send-btn"><ArrowUp size={16} /></button>
  ) : (
    <div className="kb-composer-right-idle">
      <button type="button" className="kb-composer-icon-btn" onClick={() => void startVoice('dictate')} aria-label={t('voiceInputAction')} title={t('voiceInputAction')} data-testid="composer-mic-btn">
        <Mic size={15} />
      </button>
      <button type="button" className="kb-voice-btn" onClick={() => void startVoice('voice')} aria-label={t('voiceModeAction')} title={t('voiceModeAction')} data-testid="composer-voice-mode-btn">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
          <path d="M4 10v4M8 6.5v11M12 3v18M16 7v10M20 10v4" />
        </svg>
      </button>
    </div>
  );

  return (
    <div className="kb-chat-column" data-testid="chat-view">
      <header className="kb-chat-head">
        <button className="kb-icon-btn kb-side-toggle-in-head" onClick={toggleSidebar} aria-label={sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'} aria-expanded={!sidebarCollapsed} title={sidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'} data-testid="sidebar-toggle-btn">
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
              <button ref={modelBtnRef} className={`kb-icon-btn ${modelMenuOpen ? 'active' : ''}`} onClick={() => setModelMenuOpen((v) => !v)} aria-haspopup="dialog" aria-expanded={modelMenuOpen} aria-label={t('modelAndModeAria')} title={t('modelAndModeTitle')} data-testid="model-menu-btn" style={{ fontSize: 11 }}>
                <ModeGlyph />
              </button>
              {modelMenuOpen && (
                <FloatingMenu anchorRef={modelBtnRef} placement="bottom" align="end" role="dialog" autoFocus={false} className="kb-model-pop" label={t('modelAndModeDialog')} onClose={() => setModelMenuOpen(false)}>
                    <ModelSelect cfgId="model" label={t('labelModel')} snapshot={snapshot} engineModels={engineStatus?.availableModels ?? []} conversationId={conversation.id} onUpdated={async () => setSnapshot(await api('sessionConfigSnapshot', { conversationId: conversation.id }))} />
                    <ModelSelect cfgId="thinking" label={t('labelThinking')} snapshot={snapshot} engineThinking={engineStatus?.availableThinking ?? []} conversationId={conversation.id} onUpdated={async () => setSnapshot(await api('sessionConfigSnapshot', { conversationId: conversation.id }))} />
                    <div className="kb-model-row">
                      <span>{t('labelMode')}</span>
                      <AppSelect
                        testId="mode-select"
                        size="sm"
                        style={{ width: 'auto', minWidth: 180 }}
                        value={snapshot?.currentModeId === 'plan' ? 'plan' : 'default'}
                        onChange={async (v) => { await api('conversationSetMode', { conversationId: conversation.id, modeId: v }); setSnapshot(await api('sessionConfigSnapshot', { conversationId: conversation.id })); }}
                        options={[{ value: 'default', label: t('alwaysAskDefaultOpt') }, { value: 'plan', label: t('planModeOpt') }]}
                      />
                    </div>
                </FloatingMenu>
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
              <button className="btn btn-sm" onClick={() => void api('engineProbe', { force: true }).then(() => refreshEngine())}>{t('retryAction')}</button>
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
          <div className="kb-chat-scroll-wrap">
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
              <div className="kb-date">{timelineDateLabel(messages, t)}</div>
              {hasOlderMessages && (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '4px 0 8px' }}>
                  <button type="button" className="btn btn-soft btn-sm" disabled={loadingOlderMessages} onClick={handleLoadOlderClick} data-testid="load-older-messages-btn">
                    {loadingOlderMessages ? 'Loading…' : t('loadOlderMessages')}
                  </button>
                </div>
              )}
              {messages.length === 0 && (
                <div className="kb-day-intro">
                  <BotAvatar agent={primaryBot} seed={isGroup ? conversation.id : undefined} group={isGroup} size={40} />
                  <div className="mt-4">{isGroup ? t('emptyGroupIntro', { count: conversation.agentIds.length }) : t('sayHelloTo', { name: titleText })}</div>
                </div>
              )}
              {timeline.map((item) => {
                if (item.type === 'msg') return <MessageBubble key={`m-${item.m.id}`} m={item.m} isGroup={Boolean(isGroup)} agents={agents} artifacts={artifacts} onOpenArtifact={handleOpenArtifact} onOpenTask={handleOpenTask} t={t} showToast={showToast} />;
                if (item.type === 'act') return <ActivityInline key={`a-${item.a.id}`} a={item.a} t={t} />;
                return <HandoffLine key={`h-${item.items[0].id}`} items={item.items} agents={agents} t={t} />;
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
          {!stickToBottom && (
            <button type="button" className="kb-scroll-bottom-btn" onClick={() => { const el = scrollRef.current; if (el) { el.scrollTop = el.scrollHeight; setStickToBottom(true); } }} aria-label={t('scrollToBottomLabel')} title={t('scrollToBottomLabel')} data-testid="scroll-to-bottom-btn">
              <ArrowDown size={16} />
            </button>
          )}
          </div>

          {contextFile && (
            <div className="kb-compose-wrap" style={{ paddingBottom: 0 }}>
              <div className="kb-compose-inner">
                <div className="kb-composer-context-bar" data-testid="composer-context-file-bar">
                  <FileText size={13} /> <span className="ellipsis" dir="ltr">{contextFile.name}</span>
                  <span className="fill" />
                  <button type="button" className="kb-chip-x" onClick={() => setContextFile(null)} aria-label={t('closeAction')} data-testid="remove-context-file-btn">×</button>
                </div>
              </div>
            </div>
          )}
          {previewMode === 'preview' ? (
            <footer className="kb-compose-wrap" onDragOver={(e) => e.preventDefault()} onDrop={(e) => void onDrop(e)}>
              <div className="kb-compose-inner">
                <div className="kb-composer expanded-mode multiline" data-testid="composer-preview-mode">
                  <div className="kb-composer-top-row">
                    <div className="md composer-preview-box">{text.trim() ? <Markdown content={text} /> : <span className="muted">{t('composerPreviewLabel')}</span>}</div>
                  </div>
                  <div className="kb-composer-bottom-row">
                    {plusControl}
                    <span className="fill" />
                    {settings.renderMarkdownInComposer && (
                      <button type="button" className="kb-md-toggle-pill active" onClick={() => setPreviewMode('raw')} data-testid="composer-md-toggle">{t('composerRawLabel')}</button>
                    )}
                    {rightControls}
                  </div>
                </div>
              </div>
            </footer>
          ) : (
          <footer className="kb-compose-wrap" onDragOver={(e) => e.preventDefault()} onDrop={(e) => void onDrop(e)}>
            <div className="kb-compose-inner">
              {mentionFilter !== null && mentionItems.length > 0 && (
                <div className="kb-mention-menu" role="listbox" aria-label={t('mentionTeammateAria')} data-testid="mention-menu">
                  {mentionItems.map((it, idx) => {
                    const prevKind = idx > 0 ? mentionItems[idx - 1]!.kind : null;
                    return (
                      <React.Fragment key={it.key}>
                        {prevKind !== it.kind && <div className="kb-mention-group">{it.kind === 'agent' ? t('mentionAgentGroup') : it.kind === 'plugin' ? t('mentionPluginGroup') : t('mentionSkillsGroup')}</div>}
                        <button type="button" role="option" aria-selected={idx === mentionIndex} className={`kb-mention-item ${idx === mentionIndex ? 'active' : ''}`} onMouseDown={(e) => { e.preventDefault(); chooseMentionItem(it); }} onMouseEnter={() => setMentionIndex(idx)} data-testid="mention-item">
                          {it.agent ? <BotAvatar agent={it.agent} size={20} showPresence={false} /> : <FileText size={15} className="dim" />}
                          <span className="ellipsis" dir="auto">{it.label}</span>
                          {it.statusText && <span className="m-status">{it.statusText}</span>}
                          <span className="m-kind">{it.kindLabel}</span>
                        </button>
                      </React.Fragment>
                    );
                  })}
                </div>
              )}
              {voiceSnap.phase !== 'idle' && (
                <div className={`kb-voice-bar ${voiceSnap.phase === 'error' ? 'error' : ''}`} role="status" data-testid="voice-live-bar">
                  <span className={`kb-voice-dot ${voiceSnap.phase === 'listening' ? 'live' : ''}`} />
                  <span className="kb-voice-status-label">
                    {voiceSnap.phase === 'starting' ? t('voiceStartingLabel') : voiceSnap.phase === 'stopping' ? t('voiceStoppingLabel') : t('voiceListeningLabel')}
                  </span>
                  <span className="kb-voice-meter" aria-hidden="true">
                    {Array.from({ length: 10 }).map((_, idx) => <i key={idx} className={voiceSnap.level * 10 > idx ? 'on' : ''} />)}
                  </span>
                  <span className="kb-voice-preview ellipsis" dir="auto">{voiceSnap.sessionText || t('voiceEmptyHint')}</span>
                  {voiceSnap.phase === 'error' ? (
                    <button type="button" className="kb-voice-bar-btn" onClick={() => setVoiceSnap((prev) => ({ ...prev, phase: 'idle', error: null }))}>{t('voiceDoneBtn')}</button>
                  ) : (
                    <>
                      <button type="button" className="kb-voice-bar-btn" onClick={() => void api('voiceCancel').catch(() => undefined)} data-testid="voice-cancel-btn">{t('voiceCancelBtn')}</button>
                      <button type="button" className="btn btn-primary kb-voice-bar-done" onClick={() => void api('voiceStop').catch(() => undefined)} disabled={voiceSnap.phase === 'stopping'} data-testid="voice-stop-btn">{t('voiceDoneBtn')}</button>
                    </>
                  )}
                </div>
              )}
              {composerErr && (
                <div className="kb-composer-context-bar kb-composer-error" role="alert" data-testid="composer-error">
                  <span className="fill" dir="auto">{composerErr.replace(/sessionId[:=]\s*\S+/gi, '').slice(0, 240)}</span>
                  <button type="button" className="kb-md-toggle-pill" onClick={() => void send()}>{t('runErrRetry')}</button>
                  <button type="button" className="kb-chip-x" onClick={() => setComposerErr(null)} aria-label={t('closeAction')}>×</button>
                </div>
              )}
              <div className={`kb-composer ${isComposerExpanded ? 'expanded-mode multiline' : ''}`}>
                {isComposerExpanded ? (
                  <>
                    <div className="kb-composer-top-row">
                      {attachments.length > 0 && (
                        <div className="kb-composer-attachments-row" data-testid="attachment-list">
                          {attachments.map((a) => (
                            <FileCard key={a.id} name={a.name} sizeBytes={a.sizeBytes} contentType={a.contentType} onRemove={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))} removeLabel={t('removeAttachmentAria', { name: a.name })} />
                          ))}
                        </div>
                      )}
                      <textarea
                        ref={textareaRef}
                        value={text}
                        onChange={(e) => onTextChange(e.target.value, e.target.selectionStart)}
                        onKeyDown={handleKeyDown}
                        onPaste={onPasteComposer}
                        onCompositionStart={() => { composingRef.current = true; }}
                        onCompositionEnd={() => { composingRef.current = false; }}
                        placeholder={contextFile ? t('messageAboutFile', { name: contextFile.name }) : attachments.length > 0 ? t('composerAddMessageOrSend') : t('messagePlaceholder', { name: titleText })}
                        aria-label={t('writeMessageAria')}
                        rows={2}
                        dir="auto"
                        data-testid="composer-input"
                      />
                    </div>
                    <div className="kb-composer-bottom-row">
                      {plusControl}
                      <span className="fill" />
                      {settings.renderMarkdownInComposer && text.trim().length > 0 && (
                        <button type="button" className="kb-md-toggle-pill" onClick={() => setPreviewMode('preview')} title={t('composerPreviewLabel')} data-testid="composer-md-toggle">M↓</button>
                      )}
                      {rightControls}
                    </div>
                  </>
                ) : (
                  <>
                    {plusControl}
                    <textarea
                      ref={textareaRef}
                      value={text}
                      onChange={(e) => onTextChange(e.target.value, e.target.selectionStart)}
                      onKeyDown={handleKeyDown}
                      onPaste={onPasteComposer}
                      onCompositionStart={() => { composingRef.current = true; }}
                      onCompositionEnd={() => { composingRef.current = false; }}
                      placeholder={contextFile ? t('messageAboutFile', { name: contextFile.name }) : t('messagePlaceholder', { name: titleText })}
                      aria-label={t('writeMessageAria')}
                      rows={1}
                      dir="auto"
                      data-testid="composer-input"
                    />
                    {rightControls}
                  </>
                )}
              </div>
            </div>
          </footer>
          )}
        </>
      )}

      {renameOpen && conversation && (
        <Modal title={t('renameConversationTitle')} onClose={() => setRenameOpen(false)} footer={<><button className="btn" onClick={() => setRenameOpen(false)}>{t('cancelAction')}</button><button className="btn btn-primary" onClick={async () => { await api('conversationUpdate', { conversationId: conversation.id, patch: { title: renameVal.trim() || conversation.title } }); await refreshProjectData(); setRenameOpen(false); }}>{t('saveAction')}</button></>}>
          <input className="input" value={renameVal} onChange={(e) => setRenameVal(e.target.value)} maxLength={200} autoFocus />
        </Modal>
      )}
      {delegateOpen && conversation && isGroup && <DelegateModal conversation={conversation} agents={agents} onClose={() => setDelegateOpen(false)} />}
      {gitOpen && (
        <Modal title={'Git & isolated worktrees'} onClose={() => setGitOpen(false)} wide testId="git-modal">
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
      {previewId && (
        <div className="kb-file-preview-overlay">
        <FilePreviewView
          artifactId={previewId}
          knownArtifact={artifacts.find((a) => a.id === previewId) ?? null}
          onClose={() => setPreviewId(null)}
          onReplyInMainChat={(id, name) => { setContextFile({ id, name }); setPreviewId(null); setTimeout(() => textareaRef.current?.focus(), 50); }}
          onAskInChat={async (artifactId, _name, text) => {
            if (!activeConversationId) return;
            await api('conversationSend', { conversationId: activeConversationId, text, mentions: [], clientRequestId: `req-${crypto.randomUUID()}`, attachmentIds: [artifactId], asTask: false });
            setPreviewId(null);
            setStickToBottom(true);
          }}
        />
        </div>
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

function timelineDateLabel(messages: Message[], t: TranslateFn): string {
  const iso = messages[0]?.createdAt;
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return t('todayLabel');
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `${t('todayLabel')} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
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
      <AppSelect
        size="sm"
        style={{ width: 'auto', minWidth: 150 }}
        value={current}
        onChange={async (v) => {
          try { await api('conversationSetOption', { conversationId, configId: cfgId, value: v }); await onUpdated(); } catch (err) { showToast((err as Error).message); }
        }}
        options={[...(current === '' ? [{ value: '', label: t('defaultOptionLabel') }] : []), ...choices.map((c) => ({ value: c.value, label: c.name }))]}
      />
    </label>
  );
}

const MessageBubble = memo(function MessageBubble({ m, isGroup, agents, artifacts, onOpenArtifact, onOpenTask, t, showToast }: {
  m: Message; isGroup: boolean; agents: Agent[]; artifacts: Artifact[];
  onOpenArtifact: (id: string) => void | Promise<void>;
  onOpenTask: (taskId: string) => void;
  t: TranslateFn;
  showToast: (msg: string) => void;
}): React.ReactElement {
  const prof = (globalThis as unknown as { __chatProfiler?: { msgRow: number } }).__chatProfiler;
  if (prof) prof.msgRow += 1;
  if (m.kind === 'notice') {
    const runErr = presentRunError(m.content, m.metadata);
    if (runErr) return <RunErrorBanner err={runErr} conversationId={m.conversationId} />;
    if (m.metadata?.type === 'session_recovery') {
      const txt = m.metadata.mode === 'new' ? t('sessionRecoveryNewNotice') : m.metadata.mode === 'resume' ? t('sessionRecoveryResumeNotice') : t('sessionRecoveryNoIdNotice');
      return <div className="kb-notice-line" data-testid="message-notice" dir="auto">{txt}</div>;
    }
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
                return <FileCard key={id} name={art?.name ?? 'File'} sizeBytes={art?.sizeBytes} contentType={art?.contentType} onOpen={() => onOpenArtifact(id)} testId={`sent-file-card-${id}`} />;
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
        <div className={`kb-bubble ${isStructuredContent(String(m.content)) ? 'structured' : ''}`}>
          <Markdown content={String(m.content)} />
        </div>
        <div className="kb-msg-actions">
          <time className="kb-msg-time" dateTime={m.createdAt}>{fmtTime(m.createdAt)}</time>
          <button type="button" className="kb-msg-copy-btn" aria-label={t('copyAction')} title={t('copyAction')} data-testid="copy-message-btn" onClick={() => { void navigator.clipboard.writeText(String(m.content)).then(() => showToast(t('copiedAction'))).catch(() => undefined); }}>
            <Copy size={12} /> <span>{t('copyAction')}</span>
          </button>
        </div>
      </div>
    </article>
  );
});

const ActivityInline = memo(function ActivityInline({ a, t }: { a: Activity; t: TranslateFn }): React.ReactElement {
  const prof = (globalThis as unknown as { __chatProfiler?: { actRow: number } }).__chatProfiler;
  if (prof) prof.actRow += 1;
  const [open, setOpen] = useState(false);
  if (a.kind === 'plan') {
    const entries = (a.payload.entries ?? []) as Array<{ content: string; status: string }>;
    const done = entries.filter((e) => e.status === 'completed').length;
    const allDone = entries.length > 0 && done === entries.length;
    return (
      <div className="kb-inline-card" data-testid="plan-activity">
        <div className="kb-card-head" onClick={() => setOpen((v) => !v)} style={{ cursor: 'pointer' }}>
          <span className="kb-card-icon"><ListChecks size={15} /></span>
          <span className="fill"><span className="kb-card-title">{t('planTitle')}</span><span className="kb-card-sub">{t('stepsCompleteSub', { done, total: entries.length })}</span></span>
          <span className="small dim mono" dir="ltr">{done}/{entries.length}</span>
          <RunStatusChip kind={allDone ? 'completed' : 'running'} />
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
  return <ToolRunCard a={a} />;
});

const HandoffLine = memo(function HandoffLine({ items, agents, t }: { items: Message[]; agents: Agent[]; t: TranslateFn }): React.ReactElement {
  const [open, setOpen] = useState(false);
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
});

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
        <label className="field-label">{t('coordinatorLabel')}<AppSelect value={coordId} onChange={setCoordId} options={members.map((m) => ({ value: m.id, label: m.name }))} /></label>
        <div className="field-label">{t('specialistsLabel')}</div>
        {members.filter((m) => m.id !== coordId).map((m) => (
          <label key={m.id} className="check-row"><input type="checkbox" checked={specialists.includes(m.id)} onChange={(e) => setSpecialists((prev) => e.target.checked ? [...prev, m.id] : prev.filter((x) => x !== m.id))} />{m.name}</label>
        ))}
        <label className="check-row"><input type="checkbox" checked={parallel} onChange={(e) => setParallel(e.target.checked)} />{t('delegateParallelLabel')}</label>
      </div>
    </Modal>
  );
}
