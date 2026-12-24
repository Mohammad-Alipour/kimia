import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Send, Square, Paperclip, PanelRightOpen, Wrench, ListChecks, ChevronDown, ChevronRight, MoreHorizontal, FolderPlus, ShieldAlert, Sparkles } from 'lucide-react';
import { AGENT_ROLE_TEMPLATES } from '@kimi-bot/protocol';
import type { Activity, Agent, AgentRole, Artifact, Message, SessionConfigOption } from '@kimi-bot/protocol';
import { api, fmtTime } from '../api.js';
import { Badge, EmptyState, GeometricAvatar, Markdown, Modal, StatusBadge, StatusDot } from './common.js';
import { ApprovalCard } from './ApprovalCard.js';
import { Inspector, type InspectorTab } from './Inspector.js';
import { useApp } from '../store.js';
import { t } from '../i18n.js';

type TimelineItem = { kind: 'msg'; createdAt: string; item: Message } | { kind: 'act'; createdAt: string; item: Activity };

export function ChatView(): React.ReactElement {
  const {
    project,
    projectId,
    agents,
    conversations,
    activeConversationId,
    messages,
    activities,
    pendingApprovals,
    engineStatus,
    activeJobs,
    sessionConfigRevision,
    inspectorOpen,
    setInspectorOpen,
    setAgentModal,
    setLoginModalOpen,
    openConversation,
    openDirectWithAgent,
    refreshProjects,
    refreshProjectData,
    refreshEngine,
    selectProject,
    showToast,
  } = useApp();

  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<Artifact[]>([]);
  const [selectedMentions, setSelectedMentions] = useState<string[]>([]);
  const [mentionFilter, setMentionFilter] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<{ configOptions: SessionConfigOption[]; currentModeId: string | null } | null>(null);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('changes');
  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameVal, setRenameVal] = useState('');
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [stickToBottom, setStickToBottom] = useState(true);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const composingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const conversation = conversations.find((c) => c.id === activeConversationId) ?? null;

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

  useEffect(() => {
    setAttachments([]);
    setSelectedMentions([]);
    setText('');
    setStickToBottom(true);
  }, [activeConversationId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stickToBottom) {
      el.scrollTop = el.scrollHeight;
      setHasNewBelow(false);
    } else {
      setHasNewBelow(true);
    }
  }, [messages, activities, stickToBottom]);

  // Keyboard menu actions (Cmd+N opens new chat modal)
  useEffect(() => {
    const onMenuKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n' && !e.shiftKey) {
        e.preventDefault();
        if (project) setNewThreadOpen(true);
      }
    };
    window.addEventListener('keydown', onMenuKey);
    return () => window.removeEventListener('keydown', onMenuKey);
  }, [project]);

  const orderMapRef = useRef(new Map<string, number>());
  const orderCounterRef = useRef(0);
  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [
      ...messages.map((m) => ({ kind: 'msg' as const, createdAt: m.createdAt, item: m })),
      ...activities.map((a) => ({ kind: 'act' as const, createdAt: a.createdAt, item: a })),
    ];
    const ord = (it: TimelineItem) => {
      const key = `${it.kind}:${it.item.id}`;
      const map = orderMapRef.current;
      let n = map.get(key);
      if (n === undefined) {
        n = ++orderCounterRef.current;
        map.set(key, n);
      }
      return n;
    };
    items.sort((a, b) => ord(a) - ord(b));
    return items;
  }, [messages, activities]);

  const engineReady = Boolean(engineStatus?.detected && engineStatus.authState === 'authenticated');
  const engineProbePending = !engineStatus?.checkedAt || engineStatus.authState === 'checking';

  const send = useCallback(async () => {
    const trimmed = text.trim();
    if ((!trimmed && attachments.length === 0) || !activeConversationId || !project) return;
    const clientRequestId = `req-${crypto.randomUUID()}`;
    const sentText = trimmed || '(see attached file)';
    setText('');
    setMentionFilter(null);
    const attIds = attachments.map((a) => a.id);
    setAttachments([]);
    setStickToBottom(true);
    try {
      await api('conversationSend', {
        conversationId: activeConversationId,
        text: sentText,
        mentions: selectedMentions,
        clientRequestId,
        attachmentIds: attIds,
        asTask: false,
      });
    } catch (err) {
      setText(sentText);
      showToast(`Send failed: ${(err as Error).message}`);
    }
  }, [activeConversationId, attachments, project, selectedMentions, showToast, text]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionFilter !== null && e.key === 'Escape') {
      setMentionFilter(null);
      return;
    }
    if (e.key === 'Enter') {
      if (composingRef.current || (e.nativeEvent as KeyboardEvent).isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
      if (e.metaKey || e.ctrlKey || !e.shiftKey) {
        e.preventDefault();
        void send();
      }
    }
  };

  const onTextChange = (val: string, selectionStart: number) => {
    setText(val);
    // Detect active @token immediately before cursor
    const before = val.slice(0, selectionStart);
    const m = before.match(/(?:^|\s)@([\p{L}\p{N}_-]*)$/u);
    if (m) setMentionFilter(m[1].toLowerCase());
    else setMentionFilter(null);
  };

  const insertMention = (a: Agent) => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const replaced = before.replace(/@([\p{L}\p{N}_-]*)$/u, `@${a.name.replace(/\s+/g, '')} `);
    setText(replaced + text.slice(pos));
    if (!selectedMentions.includes(a.id)) setSelectedMentions((prev) => [...prev, a.id]);
    setMentionFilter(null);
    setTimeout(() => el?.focus(), 10);
  };

  const pickAttachments = async () => {
    if (!projectId) return;
    try {
      const res = await api('attachmentsPick', { projectId, conversationId: activeConversationId });
      if (Array.isArray(res) && res.length) setAttachments((prev) => [...prev, ...res]);
    } catch (err) {
      showToast(`Attach failed: ${(err as Error).message}`);
    }
  };

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    if (!projectId || e.dataTransfer.files.length === 0) return;
    try {
      const paths = Array.from(e.dataTransfer.files).map((f) => window.kimiBot.getPathForFile(f)).filter(Boolean);
      if (paths.length) {
        const added = await api('attachmentsImportPaths', { projectId, conversationId: activeConversationId, paths });
        setAttachments((prev) => [...prev, ...added]);
      }
    } catch (err) {
      showToast(`Drop attach failed: ${(err as Error).message}`);
    }
  };

  const pickModelOrThinking = (opt: SessionConfigOption): string => String(opt.currentValue ?? '');

  const renderPickerSelect = (cfgId: string, label: string) => {
    const opt = (snapshot?.configOptions ?? []).find((o) => o.id === cfgId);
    const fallbackOptions =
      cfgId === 'model'
        ? (engineStatus?.availableModels ?? []).map((m) => ({ value: m.value, name: m.name }))
        : cfgId === 'thinking'
          ? (engineStatus?.availableThinking ?? []).map((t) => ({ value: t.value, name: t.name }))
          : [];
    const choices: Array<{ value: string; name: string }> =
      opt && opt.options
        ? opt.options.flatMap((o) => ('options' in o && Array.isArray(o.options) ? o.options : 'value' in o ? [o] : [])).map((o) => ({ value: o.value, name: o.name }))
        : fallbackOptions;
    if (choices.length === 0) return null;
    const current = opt ? pickModelOrThinking(opt) : cfgId === 'model' ? conversationAgentModel(conversations, activeConversationId, agents) ?? '' : '';

    return (
      <select
        className="select"
        style={{ width: 'auto', maxWidth: 190, fontSize: 11.5, minHeight: 28, padding: '3px 6px' }}
        value={current}
        title={label}
        aria-label={label}
        onChange={async (e) => {
          if (!activeConversationId) return;
          try {
            await api('conversationSetOption', { conversationId: activeConversationId, configId: cfgId, value: e.target.value });
            setSnapshot(await api('sessionConfigSnapshot', { conversationId: activeConversationId }));
          } catch (err) {
            showToast((err as Error).message);
          }
        }}
      >
        {current === '' && <option value="">Model default</option>}
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.name}
          </option>
        ))}
      </select>
    );
  };

  const mentionCandidates =
    mentionFilter !== null && conversation
      ? (conversation.kind === 'group' ? agents.filter((a) => conversation.agentIds.includes(a.id)) : agents).filter(
          (a) => !mentionFilter || a.name.toLowerCase().replace(/\s+/g, '').includes(mentionFilter) || a.name.toLowerCase().includes(mentionFilter),
        )
      : [];

  return (
    <div className="chat-column" data-testid="chat-view">
      <div className="header-bar">
        {conversation ? (
          <>
            {conversation.kind === 'direct' ? (
              (() => {
                const ag = agents.find((a) => a.id === conversation.primaryAgentId);
                return ag ? <GeometricAvatar seed={ag.avatarSeed} size={30} /> : null;
              })()
            ) : (
              <Badge tone="info">#{conversation.agentIds.length}</Badge>
            )}
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row" style={{ gap: 8 }}>
                <strong className="truncate" style={{ fontSize: 14 }}>
                  {conversation.title}
                </strong>
                {conversation.kind === 'group' && <Badge>Group</Badge>}
                {isBusy && <StatusBadge status="RUNNING" />}
                {convApprovals.length > 0 && <Badge tone="warn">{convApprovals.length} needs you</Badge>}
              </div>
              <div className="small muted truncate">
                {conversation.kind === 'direct'
                  ? (() => {
                      const ag = agents.find((a) => a.id === conversation.primaryAgentId);
                      return ag ? `${AGENT_ROLE_TEMPLATES[ag.role].name} · ${ag.modelPref ?? 'project model'}` : 'Teammate chat';
                    })()
                  : conversation.agentIds
                      .map((id) => agents.find((a) => a.id === id)?.name)
                      .filter(Boolean)
                      .join(', ')}
              </div>
            </div>

            {renderPickerSelect('model', 'Model')}

            <div className="row" style={{ gap: 4 }}>
              <select
                className="select"
                style={{ width: 'auto', fontSize: 11.5, minHeight: 28, padding: '3px 6px' }}
                value={snapshot?.currentModeId === 'plan' ? 'plan' : 'default'}
                aria-label="Permission mode"
                title="Only Default (Always Ask) and Plan modes are permitted by Kimi Bot policy"
                onChange={async (e) => {
                  try {
                    await api('conversationSetMode', { conversationId: conversation.id, modeId: e.target.value });
                    setSnapshot(await api('sessionConfigSnapshot', { conversationId: conversation.id }));
                  } catch (err) {
                    showToast((err as Error).message);
                  }
                }}
              >
                <option value="default">Ask (Always Ask)</option>
                <option value="plan">Plan (read-only)</option>
                <option value="auto" disabled title="Blocked by Kimi Bot Always-Ask policy">
                  Auto — blocked by policy
                </option>
                <option value="yolo" disabled title="Blocked by Kimi Bot Always-Ask policy">
                  YOLO — blocked by policy
                </option>
              </select>
            </div>

            {conversation.kind === 'group' && (
              <button className="btn btn-sm" onClick={() => setDelegateOpen(true)} data-testid="group-delegate-btn">
                Delegate
              </button>
            )}
            <button className="icon-btn" title="New thread with same participants" onClick={() => setNewThreadOpen(true)}>
              ＋
            </button>
            <button className="icon-btn" title="Toggle context inspector" onClick={() => setInspectorOpen(!inspectorOpen)} aria-label="Toggle inspector" data-testid="toggle-inspector-btn">
              <PanelRightOpen size={16} />
            </button>
            <div style={{ position: 'relative' }}>
              <button className="icon-btn" aria-label="Conversation actions" onClick={() => setMenuOpen((v) => !v)}>
                <MoreHorizontal size={16} />
              </button>
              {menuOpen && (
                <div className="card" style={{ position: 'absolute', right: 0, top: 34, width: 230, zIndex: 80, padding: 6, boxShadow: 'var(--shadow)' }} onMouseLeave={() => setMenuOpen(false)}>
                  <button
                    className="nav-item"
                    style={{ width: '100%', margin: 0 }}
                    onClick={() => {
                      setRenameVal(conversation.title);
                      setRenameOpen(true);
                      setMenuOpen(false);
                    }}
                  >
                    Rename conversation
                  </button>
                  <button
                    className="nav-item"
                    style={{ width: '100%', margin: 0 }}
                    onClick={async () => {
                      await api('conversationUpdate', { conversationId: conversation.id, patch: { pinned: !conversation.pinned } });
                      await refreshProjectData();
                      setMenuOpen(false);
                    }}
                  >
                    {conversation.pinned ? 'Unpin' : 'Pin'}
                  </button>
                  <button
                    className="nav-item"
                    style={{ width: '100%', margin: 0 }}
                    onClick={async () => {
                      await api('conversationRecoverSession', { conversationId: conversation.id, mode: 'resume' });
                      showToast('Next message will resume engine session');
                      setMenuOpen(false);
                    }}
                  >
                    Resume provider session
                  </button>
                  <button
                    className="nav-item"
                    style={{ width: '100%', margin: 0 }}
                    onClick={async () => {
                      await api('conversationRecoverSession', { conversationId: conversation.id, mode: 'new' });
                      showToast('Will start a fresh engine session next message (local history kept)');
                      setMenuOpen(false);
                    }}
                  >
                    New engine session (keep chat history)
                  </button>
                  <button
                    className="nav-item"
                    style={{ width: '100%', margin: 0 }}
                    onClick={async () => {
                      await api('conversationUpdate', { conversationId: conversation.id, patch: { archived: true } });
                      await refreshProjectData();
                      openConversation('');
                      setMenuOpen(false);
                    }}
                  >
                    Archive conversation
                  </button>
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            <strong>Kimi Bot</strong>
            <span className="small muted">Select a teammate or create a workspace to begin</span>
          </>
        )}
      </div>

      {!engineReady && !engineProbePending && (
        <div style={{ padding: '10px 20px 0' }}>
          <div className="banner warn" style={{ marginBottom: 0 }} data-testid="engine-setup-banner">
            <div className="row space-between row-wrap">
              <div>
                <div className="row" style={{ fontWeight: 600 }}>
                  <ShieldAlert size={15} />
                  {!engineStatus?.detected ? t('engineMissing') : t('authRequired')}
                </div>
                <div className="small muted mt-4">
                  {!engineStatus?.detected
                    ? 'Kimi Bot drives your official Kimi Code CLI over ACP. Point it to your installed kimi binary or install via official guide.'
                    : 'Your Kimi OAuth session needs login. Complete official device-code sign-in without leaving the app.'}
                </div>
              </div>
              <div className="row-wrap">
                {!engineStatus?.detected ? (
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      await api('engineSelectBinary', {});
                      await refreshEngine();
                    }}
                  >
                    {t('chooseBinary')}
                  </button>
                ) : (
                  <button className="btn btn-sm btn-primary" onClick={() => setLoginModalOpen(true)} data-testid="open-login-btn">
                    {t('signInWithKimi')}
                  </button>
                )}
                <button className="btn btn-sm" onClick={() => void refreshEngine()}>
                  <RefreshButtonIcon /> {t('checkAgain')}
                </button>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={async () => {
                    await refreshEngine();
                    const st = await api('engineGetStatus');
                    showToast(st.detected && st.authState === 'authenticated' ? 'Engine connected and authenticated' : `Engine state: ${st.error ?? st.authState}`);
                  }}
                >
                  Re-probe engine
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {!project ? (
        <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <EmptyState
            title="Add a local workspace to meet your teammates"
            body="Pick a project folder or git repository. Conversations, tasks and memories stay on this Mac in SQLite. Built-in Kimi tools run in Always Ask mode."
            action={
              <button
                className="btn btn-primary"
                data-testid="onboarding-choose-folder"
                onClick={async () => {
                  const p = await api('projectCreate', {});
                  if (p) {
                    await refreshProjects();
                    selectProject(p.id);
                    await refreshProjectData(p.id);
                  }
                }}
              >
                <FolderPlus size={15} /> Choose workspace folder…
              </button>
            }
          />
        </div>
      ) : !conversation ? (
        agents.length === 0 ? (
          <div className="grow" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
            <EmptyState
              title={`Create your first teammate in ${project.name}`}
              body="Choose a role template or describe a custom role — nothing runs until you send a message, and you approve file/shell actions."
              action={
                <div className="row-wrap" style={{ justifyContent: 'center', maxWidth: 560 }}>
                  {(['tech-lead', 'backend', 'frontend', 'qa', 'devops', 'general'] as AgentRole[]).map((r) => (
                    <button
                      key={r}
                      className="btn btn-sm"
                      onClick={async () => {
                        const a = await api('agentCreate', {
                          projectId: project.id,
                          name: AGENT_ROLE_TEMPLATES[r].name,
                          role: r,
                          instructions: AGENT_ROLE_TEMPLATES[r].instructions,
                          scope: { allowDelegation: r === 'tech-lead' },
                        });
                        await refreshProjectData();
                        await openDirectWithAgent(a.id);
                      }}
                    >
                      <Sparkles size={12} /> {AGENT_ROLE_TEMPLATES[r].name}
                    </button>
                  ))}
                  <button className="btn btn-sm btn-primary" onClick={() => setAgentModal({ open: true, agent: null })} data-testid="create-first-agent-btn">
                    Custom teammate…
                  </button>
                </div>
              }
            />
          </div>
        ) : (
          <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <EmptyState
              title="Select a teammate or conversation"
              body="Choose an agent in the sidebar to open its persistent direct chat, or start a new thread."
              action={
                <div className="row-wrap" style={{ justifyContent: 'center' }}>
                  {agents.slice(0, 4).map((a) => (
                    <button key={a.id} className="btn" onClick={() => void openDirectWithAgent(a.id)}>
                      {a.name}
                    </button>
                  ))}
                  <button className="btn btn-primary" onClick={() => setNewThreadOpen(true)}>
                    New chat…
                  </button>
                </div>
              }
            />
          </div>
        )
      ) : (
        <div className="split-row">
          <div className="chat-column">
            <div
              ref={scrollRef}
              className="timeline"
              data-testid="chat-timeline"
              onScroll={(e) => {
                const el = e.currentTarget;
                const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                setStickToBottom(near);
              }}
            >
              <div className="timeline-inner">
                {timeline.length === 0 && (
                  <div className="empty-state" style={{ paddingTop: 50 }}>
                    <StatusDot status="idle" />
                    <div className="small muted">
                      {conversation.kind === 'group'
                        ? 'Group channel is quiet until you @mention a member or use Delegate.'
                        : `Send a message to ${conversation.title}. Writes and shell commands ask permission first.`}
                    </div>
                  </div>
                )}
                {timeline.map((it) =>
                  it.kind === 'msg' ? <MessageRow key={`m-${it.item.id}`} m={it.item} agents={agents} /> : <ActivityRow key={`a-${it.item.id}`} a={it.item} />,
                )}
                {isBusy && (
                  <div className="row small muted" role="status" aria-live="polite" style={{ padding: '4px 0' }}>
                    <StatusDot status="working" /> Teammate is working… <ElapsedBadge startedAt={convJobs[0].startedAt} />
                  </div>
                )}
              </div>
            </div>

            {hasNewBelow && !stickToBottom && (
              <div style={{ position: 'relative' }}>
                <button
                  className="btn btn-sm"
                  style={{ position: 'absolute', bottom: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 20 }}
                  onClick={() => {
                    setStickToBottom(true);
                    const el = scrollRef.current;
                    if (el) el.scrollTop = el.scrollHeight;
                  }}
                >
                  New messages <ChevronDown size={12} />
                </button>
              </div>
            )}

            {convApprovals.length > 0 && (
              <div style={{ padding: '0 24px', maxWidth: 868, width: '100%', margin: '0 auto' }} data-testid="inline-approvals">
                {convApprovals.map((a) => (
                  <ApprovalCard key={a.id} approval={a} />
                ))}
              </div>
            )}

            <div className="composer-wrap" onDragOver={(e) => e.preventDefault()} onDrop={(e) => void onDrop(e)}>
              <div className="composer-inner" style={{ position: 'relative' }}>
                {mentionFilter !== null && mentionCandidates.length > 0 && (
                  <div className="mention-pop" role="listbox" aria-label="Mention teammate">
                    {mentionCandidates.map((a) => (
                      <button key={a.id} className="nav-item" style={{ width: '100%', margin: 0 }} onMouseDown={(e) => { e.preventDefault(); insertMention(a); }}>
                        <GeometricAvatar seed={a.avatarSeed} size={22} />
                        <span>{a.name}</span>
                        <span className="small muted">{a.role}</span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="composer-box">
                  {attachments.length > 0 && (
                    <div className="row-wrap mb-8">
                      {attachments.map((a) => (
                        <span key={a.id} className="chip">
                          <span className="truncate">{a.name}</span>
                          <button className="icon-btn" style={{ width: 16, height: 16 }} onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))} aria-label="Remove attachment">
                            ✕
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <textarea
                    ref={textareaRef}
                    className="composer-textarea"
                    value={text}
                    placeholder={conversation.kind === 'group' ? 'Address someone with @Name… (Enter to send, Shift+Enter for newline)' : t('composerPlaceholder')}
                    rows={2}
                    onChange={(e) => onTextChange(e.target.value, e.target.selectionStart)}
                    onKeyDown={handleKeyDown}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                    }}
                    data-testid="composer-input"
                    aria-label="Message composer"
                  />

                  <div className="row space-between mt-4">
                    <div className="row">
                      <button className="icon-btn" title="Attach files" onClick={() => void pickAttachments()} aria-label="Attach files" data-testid="attach-btn">
                        <Paperclip size={15} />
                      </button>
                      <span className="small dim" title={t('alwaysAskNote')}>
                        {conversation.kind === 'group' ? 'Silent unless @mentioned' : 'Always Ask'}
                      </span>
                    </div>
                    <div className="row">
                      {isBusy && (
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => void api('conversationCancel', { conversationId: conversation.id })}
                          data-testid="stop-turn-btn"
                          title="Send session/cancel to Kimi and await actual stop"
                        >
                          <Square size={12} /> Stop
                        </button>
                      )}
                      <button className="btn btn-sm btn-primary" disabled={!text.trim() && attachments.length === 0} onClick={() => void send()} data-testid="send-btn">
                        <Send size={12} /> {isBusy ? 'Queue' : t('send')}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {inspectorOpen && <Inspector tab={inspectorTab} setTab={setInspectorTab} />}
        </div>
      )}

      {renameOpen && conversation && (
        <Modal
          title="Rename conversation"
          onClose={() => setRenameOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setRenameOpen(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  await api('conversationUpdate', { conversationId: conversation.id, patch: { title: renameVal.trim() || conversation.title } });
                  await refreshProjectData();
                  setRenameOpen(false);
                }}
              >
                Save
              </button>
            </>
          }
        >
          <input className="input" value={renameVal} onChange={(e) => setRenameVal(e.target.value)} />
        </Modal>
      )}

      {delegateOpen && conversation && <DelegateModal conversation={conversation} agents={agents} onClose={() => setDelegateOpen(false)} />}

      {newThreadOpen && project && (
        <NewThreadModal
          projectId={project.id}
          agents={agents}
          initialAgentIds={conversation?.agentIds ?? (agents[0] ? [agents[0].id] : [])}
          onClose={() => setNewThreadOpen(false)}
          onCreated={async (conv) => {
            await refreshProjectData();
            setNewThreadOpen(false);
            openConversation(conv.id);
          }}
        />
      )}
    </div>
  );
}

function conversationAgentModel(convs: any[], convId: string | null, agents: Agent[]): string | null {
  const c = convs.find((x) => x.id === convId);
  const a = agents.find((x) => x.id === (c?.primaryAgentId ?? c?.agentIds?.[0]));
  return a?.modelPref ?? null;
}

function RefreshButtonIcon(): React.ReactElement {
  return <span style={{ fontSize: 12 }}>↻</span>;
}

function ElapsedBadge({ startedAt }: { startedAt: string }): React.ReactElement {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    const update = () => setSec(Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000)));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [startedAt]);
  return <span className="mono">{sec}s elapsed</span>;
}

function MessageRow({ m, agents }: { m: Message; agents: Agent[] }): React.ReactElement {
  const { project, setSelectedTaskId, navigate } = useApp();
  if (m.kind === 'notice') {
    return (
      <div className="msg-notice" data-testid="message-notice">
        {String(m.content)}
      </div>
    );
  }
  if (m.kind === 'handoff') {
    return (
      <div className="msg-notice" style={{ textAlign: 'left' }}>
        <div className="tool-row row space-between">
          <span className="small">{String(m.content)}</span>
          {m.metadata?.taskId ? (
            <button className="btn btn-sm btn-ghost" onClick={() => { setSelectedTaskId(String(m.metadata?.taskId)); navigate('tasks'); }}>
              Open task
            </button>
          ) : null}
        </div>
      </div>
    );
  }
  if (m.kind === 'task_receipt') {
    return (
      <div className="tool-row">
        <div className="row space-between">
          <div className="row">
            <ListChecks size={14} />
            <strong className="small">{String(m.content).split(':')[0]}</strong>
          </div>
          {m.metadata?.taskId ? (
            <button className="btn btn-sm" onClick={() => { setSelectedTaskId(String(m.metadata?.taskId)); navigate('tasks'); }} data-testid="open-receipt-task-btn">
              Review task
            </button>
          ) : null}
        </div>
        <div className="small muted mt-4" dir="auto">
          {String(m.content).slice(0, 600)}
        </div>
      </div>
    );
  }

  const agent = m.senderId ? agents.find((a) => a.id === m.senderId) : null;
  const seed = agent?.avatarSeed ?? m.senderId ?? 'user';
  const senderLabel = m.senderType === 'user' ? 'You' : m.agentName ?? agent?.name ?? 'Teammate';

  return (
    <div className={`msg-row ${m.senderType === 'user' ? 'msg-user' : ''}`} data-testid={m.senderType === 'user' ? 'user-message' : 'agent-message'}>
      {m.senderType !== 'user' && <GeometricAvatar seed={seed} size={28} />}
      <div className="msg-body">
        <div className="msg-meta">
          <strong style={{ color: 'var(--text)' }}>{senderLabel}</strong>
          <span>{fmtTime(m.createdAt)}</span>
        </div>
        {m.senderType === 'user' ? (
          <div className="msg-bubble" dir="auto">
            {String(m.content)}
          </div>
        ) : (
          <Markdown content={String(m.content)} />
        )}
        {Array.isArray(m.metadata?.attachmentIds) && (m.metadata.attachmentIds as string[]).length > 0 ? (
          <div className="small dim mt-4">{(m.metadata.attachmentIds as string[]).length} attachment(s)</div>
        ) : null}
        {project && m.senderType === 'agent' && null}
      </div>
    </div>
  );
}

function ActivityRow({ a }: { a: Activity }): React.ReactElement {
  const [open, setOpen] = useState(a.status === 'in_progress' || a.status === 'running' || a.status === 'pending');

  if (a.kind === 'plan') {
    const entries = (a.payload.entries ?? []) as Array<{ content: string; status: string }>;
    return (
      <div className="tool-row" data-testid="plan-activity">
        <div className="tool-head" onClick={() => setOpen((v) => !v)}>
          <ListChecks size={14} />
          <span className="grow" style={{ fontWeight: 600 }}>
            Plan ({entries.filter((e) => e.status === 'completed').length}/{entries.length} done)
          </span>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </div>
        <div className="mt-4">
          {(open ? entries : entries.slice(0, 4)).map((e, i) => (
            <div key={i} className="small row" style={{ padding: '2px 0', opacity: e.status === 'completed' ? 0.75 : 1 }}>
              <span>{e.status === 'completed' ? '☑' : e.status === 'in_progress' ? '▶' : '☐'}</span>
              <span>{String(e.content)}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (a.kind === 'thought') {
    return (
      <details className="tool-row" style={{ opacity: 0.85 }}>
        <summary className="small muted" style={{ cursor: 'pointer' }}>
          Thinking summary ({String(a.payload.text ?? '').length} chars)
        </summary>
        <div className="pre-box mt-4" style={{ maxHeight: 200 }} dir="auto">
          {String(a.payload.text ?? '')}
        </div>
      </details>
    );
  }

  if (a.kind === 'notice') {
    return (
      <div className="msg-notice">
        {a.title} {a.payload.description ? `— ${String(a.payload.description)}` : ''}
      </div>
    );
  }

  const outText = String(a.payload.outputText ?? '');
  const rawInput = a.payload.rawInput;
  const command = rawInput && typeof rawInput === 'object' && typeof (rawInput as Record<string, unknown>).command === 'string' ? String((rawInput as Record<string, unknown>).command) : null;

  return (
    <div className="tool-row" data-testid="tool-activity">
      <div className="tool-head" onClick={() => setOpen((v) => !v)}>
        <Wrench size={13} className="muted" />
        <span className="grow truncate" style={{ fontWeight: 500 }} title={a.title}>
          {command ? `$ ${command}` : String(a.title)}
        </span>
        <StatusBadge status={a.status} />
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </div>
      {open && (
        <div className="tool-detail">
          {command && (
            <pre className="pre-box" dir="ltr">
              {command}
            </pre>
          )}
          {!command && rawInput != null && (
            <pre className="pre-box" dir="ltr">
              {typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput, null, 2)}
            </pre>
          )}
          {outText && (
            <pre className="pre-box" dir="auto">
              {outText}
            </pre>
          )}
          {Array.isArray(a.payload.locations) && (a.payload.locations as string[]).length > 0 && (
            <div className="small mono muted">{(a.payload.locations as string[]).join('\n')}</div>
          )}
        </div>
      )}
    </div>
  );
}

function DelegateModal({ conversation, agents, onClose }: { conversation: { id: string; agentIds: string[] }; agents: Agent[]; onClose: () => void }): React.ReactElement {
  const { showToast, refreshProjectData } = useApp();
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
      showToast('Delegation request sent to coordinator; real subtasks will appear in Tasks.');
      onClose();
    } catch (err) {
      showToast(`Delegation failed: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Delegate a team task"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || !brief.trim() || specialists.length === 0} onClick={() => void run()} data-testid="run-delegation-btn">
            {busy ? 'Starting…' : 'Start real delegation'}
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div>
          <label className="field-label">Goal / task brief</label>
          <textarea className="textarea" rows={4} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="Inspect backend and write tests for module X…" />
        </div>
        <div>
          <label className="field-label">Coordinator</label>
          <select className="select" value={coordId} onChange={(e) => setCoordId(e.target.value)}>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.role})
              </option>
            ))}
          </select>
        </div>
        <div>
          <div className="field-label">Specialists to delegate to</div>
          {members
            .filter((m) => m.id !== coordId)
            .map((m) => (
              <label key={m.id} className="check-row">
                <input type="checkbox" checked={specialists.includes(m.id)} onChange={(e) => setSpecialists((prev) => (e.target.checked ? [...prev, m.id] : prev.filter((x) => x !== m.id)))} />
                {m.name} <span className="muted small">({m.role})</span>
              </label>
            ))}
        </div>
        <label className="check-row">
          <input type="checkbox" checked={parallel} onChange={(e) => setParallel(e.target.checked)} />
          Delegate in parallel (bounded by concurrency limit and isolated worktrees when requested)
        </label>
      </div>
    </Modal>
  );
}

function NewThreadModal({
  projectId,
  agents,
  initialAgentIds,
  onClose,
  onCreated,
}: {
  projectId: string;
  agents: Agent[];
  initialAgentIds: string[];
  onClose: () => void;
  onCreated: (c: any) => void;
}): React.ReactElement {
  const [kind, setKind] = useState<'direct' | 'group'>(initialAgentIds.length > 1 ? 'group' : 'direct');
  const [selected, setSelected] = useState<string[]>(initialAgentIds.length ? [initialAgentIds[0]] : agents[0] ? [agents[0].id] : []);
  const [title, setTitle] = useState('');

  const create = async () => {
    if (selected.length === 0) return;
    const ids = kind === 'direct' ? [selected[0]] : selected;
    const conv = await api('conversationCreate', { projectId, kind, agentIds: ids, title: title.trim() || undefined });
    onCreated(conv);
  };

  return (
    <Modal
      title="New conversation"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={selected.length === 0 || (kind === 'group' && selected.length < 2)} onClick={() => void create()}>
            Create
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div className="row">
          <button className={`btn btn-sm ${kind === 'direct' ? 'btn-primary' : ''}`} onClick={() => setKind('direct')}>
            Direct chat
          </button>
          <button className={`btn btn-sm ${kind === 'group' ? 'btn-primary' : ''}`} onClick={() => setKind('group')}>
            Group chat
          </button>
        </div>
        <div>
          <label className="field-label">Title (optional)</label>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <div className="field-label">{kind === 'group' ? 'Select members (2+)' : 'Select agent'}</div>
          {agents.map((a) => (
            <label key={a.id} className="check-row">
              <input
                type={kind === 'direct' ? 'radio' : 'checkbox'}
                name="thread-agent"
                checked={selected.includes(a.id)}
                onChange={(e) => {
                  if (kind === 'direct') setSelected([a.id]);
                  else setSelected((prev) => (e.target.checked ? [...prev, a.id] : prev.filter((x) => x !== a.id)));
                }}
              />
              {a.name}
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}
