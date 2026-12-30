import React, { useEffect, useState } from 'react';
import { Upload, Plus, CheckCircle2, PlugZap, ShieldCheck, Play } from 'lucide-react';
import { MCP_SECRET_MASK, type McpServerDef, type McpTransport, type SkillInfo } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { Badge, ConfirmModal, EmptyState, Modal, StatusBadge } from '../components/common.js';
import { useApp } from '../store.js';

export function SkillsMcpView(): React.ReactElement {
  const { t: tr } = useApp();
  const [tab, setTab] = useState<'skills' | 'mcp'>('skills');
  return (
    <div className="center-pane">
      <div className="tabs-bar kb-sub-tabs-bar">
        <button className={`tab-btn ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>{tr('skillsTabLabel')}</button>
        <button className={`tab-btn ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>{tr('mcpServersTabLabel')}</button>
      </div>
      {tab === 'skills' ? <SkillsPane /> : <McpPane />}
    </div>
  );
}

export function SkillsPane(): React.ReactElement {
  const { projectId, browserTabs, showToast, t: tr } = useApp();
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [query, setQuery] = useState('');
  const [authorOpen, setAuthorOpen] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [body, setBody] = useState('');
  const [approveNow, setApproveNow] = useState(false);
  const [fileView, setFileView] = useState<{ skillId: string; skillName: string; path: string; content: string } | null>(null);
  const [replaySkill, setReplaySkill] = useState<SkillInfo | null>(null);
  const [replayTabId, setReplayTabId] = useState('');

  const load = async () => {
    setSkills(await api('skillsList', { projectId: projectId ?? undefined }));
  };

  useEffect(() => {
    void load().catch(() => undefined);
  }, [projectId]);

  const filtered = skills.filter((s) => !query || s.name.toLowerCase().includes(query.toLowerCase()) || s.description.toLowerCase().includes(query.toLowerCase()));

  const enableForScope = async (s: SkillInfo, scope: 'project' | 'user', enabled: boolean) => {
    try {
      if (scope === 'project' && !projectId) {
        showToast(tr('selectActiveProjectFirst'));
        return;
      }
      const res = await api('skillSetEnabled', { skillId: s.id, scope, projectId: scope === 'project' ? projectId : undefined, enabled });
      showToast(enabled ? tr('enabledInPathToast', { path: res.targetPath }) : tr('disabledInPathToast', { path: res.targetPath }));
      await load();
    } catch (err) {
      showToast(tr('skillToggleFailedToast', { action: enabled ? tr('enableInProjectBtn') : tr('disableInProjectBtn'), msg: (err as Error).message }));
    }
  };

  const projectEnabled = (s: SkillInfo) => projectId && s.enabledScopes.includes(`project:${projectId}`);

  return (
    <div className="view-body">
      <div className="content-wrap">
        <div className="small muted skills-sub-note">{tr('reviewSkillHashesNote')}</div>
        <div className="row-wrap space-between mb-12">
          <input dir="auto" className="input" style={{ maxWidth: 320 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr('filterSkillsPh')} />
          <div className="row">
            <button className="btn btn-sm" onClick={() => { setAuthorOpen(true); }}>
              <Plus size={13} />{tr('authorSkillBtn')}</button>
            <button className="btn btn-primary btn-sm" onClick={async () => { const r = await api('skillImport'); if (r) { showToast(tr('importedStagingToast', { name: r.name })); await load(); } }} data-testid="skill-import-btn">
              <Upload size={13} />{tr('importSkillBtn')}</button>
          </div>
        </div>

        {filtered.length === 0 && <EmptyState title={tr('noSkillsFoundTitle')} body={tr('noSkillsFoundBody')} />}

        {filtered.map((s) => (
          <div key={`${s.scope}-${s.id}`} className="card kb-skill-card" data-testid={`skill-card-${s.name}`}>
            <div className="row space-between row-wrap">
              <div className="card-title">
                {s.name}
                <Badge>{s.scope}</Badge>
                <Badge tone={s.reviewState === 'approved' || s.reviewState === 'installed' ? 'ok' : 'warn'}>{s.reviewState}</Badge>
                {s.managedByApp && projectEnabled(s) && <Badge tone="info">{tr('enabledInProjectBadge')}</Badge>}
                {!s.managedByApp && s.enabledScopes.includes('user-native') && <Badge tone="ok">{tr('activeUserDirBadge')}</Badge>}
              </div>
              <span className="small mono dim" dir="ltr">sha256 {s.sha256.slice(0, 12)}…</span>
            </div>
            <div dir="auto" className="small muted mt-4 skill-desc-text" title={s.description || undefined}>{s.description || tr('noDescriptionText')}</div>
            <div className="small dim mono mt-4 truncate" dir="ltr">{s.sourcePath}</div>

            <details className="mt-8">
              <summary className="small" style={{ cursor: 'pointer' }}>
                {tr('filesCountLabel', { count: s.files.length })}
              </summary>
              <div className="mt-4">
                {s.files.map((f) => (
                  <div key={f.path} className="row space-between small" style={{ padding: '3px 0' }}>
                    <span className="mono">{f.path}</span>
                    <div className="row">
                      <span className="dim mono" style={{ fontSize: 10.5 }}>
                        {f.sha256.slice(0, 8)} · {f.size}B
                      </span>
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={async () => {
                          try {
                            const content = await api('skillReadFile', { skillId: s.id, relativePath: f.path, projectId: projectId ?? undefined });
                            setFileView({ skillId: s.id, skillName: s.name, path: f.path, content });
                          } catch (err) {
                            showToast((err as Error).message);
                          }
                        }}
                      >{tr('viewFileBtn')}</button>
                    </div>
                  </div>
                ))}
              </div>
            </details>

            <div className="row-wrap mt-8">
              {s.managedByApp && s.reviewState === 'staged' && (
                <button className="btn btn-sm btn-primary" onClick={async () => { await api('skillApprove', { skillId: s.id }); showToast(tr('skillMarkedApprovedToast')); await load(); }}>
                  <CheckCircle2 size={12} />{tr('approveReviewBtn')}</button>
              )}

              {s.managedByApp && s.reviewState === 'approved' && (
                <>
                  <button className="btn btn-sm" onClick={() => void enableForScope(s, 'project', !projectEnabled(s))}>
                    {projectEnabled(s) ? tr('disableInProjectBtn') : tr('enableInProjectBtn')}
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => void enableForScope(s, 'user', !s.enabledScopes.includes('user'))}>
                    {s.enabledScopes.includes('user') ? tr('disableForUsersBtn') : tr('enableForUserBtn')}
                  </button>
                </>
              )}

              {s.managedByApp && (
                <button
                  className="btn btn-sm btn-danger"
                  onClick={async () => {
                    if (!window.confirm(tr('confirmRemoveSkill', { name: s.name }))) return;
                    await api('skillDeleteStaged', { skillId: s.id });
                    await load();
                  }}
                >{tr('removeSkillBtn')}</button>
              )}

              {s.hasWorkflow && (
                <button
                  className="btn btn-sm"
                  onClick={async () => {
                    // Check if skill contains workflow JSON block
                    const content = await api('skillReadFile', { skillId: s.id, relativePath: 'SKILL.md', projectId: projectId ?? undefined });
                    if (!content.includes('```json')) {
                      showToast(tr('promptNotWorkflowToast'));
                      return;
                    }
                    setReplaySkill(s);
                    setReplayTabId(browserTabs[0]?.id ?? '');
                  }}
                >
                  <Play size={12} />{tr('replayWorkflowBtn')}</button>
              )}
            </div>
          </div>
        ))}
      </div>

      {authorOpen && (
        <Modal
          title={tr('authorSkillModalTitle')}
          onClose={() => setAuthorOpen(false)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setAuthorOpen(false)}>{tr('cancelAction')}</button>
              <button
                className="btn btn-primary"
                disabled={!name.trim() || !desc.trim() || !body.trim()}
                onClick={async () => {
                  await api('skillWriteCustom', { name, description: desc, body, approve: approveNow });
                  setAuthorOpen(false);
                  setName('');
                  setDesc('');
                  setBody('');
                  showToast(tr('skillWrittenToast'));
                  await load();
                }}
              >{tr('writeSkillBtn')}</button>
            </>
          }
        >
          <div className="form-grid-1">
            <input dir="auto" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('skillSlugPh')} />
            <input dir="auto" className="input" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={tr('skillDescPh')} />
            <textarea className="textarea mono" rows={10} value={body} onChange={(e) => setBody(e.target.value)} placeholder={tr('skillBodyPh')} />
            <label className="check-row">
              <input dir="auto" type="checkbox" checked={approveNow} onChange={(e) => setApproveNow(e.target.checked)} />
              {tr('markApprovedNowLabel')}
            </label>
          </div>
        </Modal>
      )}

      {fileView && (
        <Modal title={`${fileView.skillName} / ${fileView.path}`} onClose={() => setFileView(null)} wide>
          <pre className="pre-box" style={{ maxHeight: '62vh' }}>
            {fileView.content}
          </pre>
        </Modal>
      )}

      {replaySkill && (
        <Modal
          title={tr('replayModalTitle', { name: replaySkill.name })}
          onClose={() => setReplaySkill(null)}
          footer={
            <>
              <button className="btn" onClick={() => setReplaySkill(null)}>{tr('cancelAction')}</button>
              <button
                className="btn btn-primary"
                disabled={!replayTabId}
                onClick={async () => {
                  try {
                    const res = await api('skillReplayWorkflow', { skillId: replaySkill.id, tabId: replayTabId, confirmed: true });
                    setReplaySkill(null);
                    showToast(tr('replayResultToast', { state: res.ok ? tr('replayStateCompleted') : tr('replayStateStopped'), log: res.log.join(' | ').slice(0, 200) }));
                  } catch (err) {
                    showToast(tr('replayFailedToast', { msg: (err as Error).message }));
                  }
                }}
              >{tr('confirmRunStepsBtn')}</button>
            </>
          }
        >
          {browserTabs.length === 0 ? (
            <div className="small">{tr('replayOpenBrowserFirst')}</div>
          ) : (
            <div className="form-grid-1">
              <div className="small muted">{tr('replayStepsNote')}</div>
              <select className="select" value={replayTabId} onChange={(e) => setReplayTabId(e.target.value)}>
                <option value="">{tr('selectTargetTabPh')}</option>
                {browserTabs.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} ({t.url})
                  </option>
                ))}
              </select>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

export function McpPane(): React.ReactElement {
  const { projectId, showToast, t: tr } = useApp();
  const [servers, setServers] = useState<McpServerDef[]>([]);
  const [editOpen, setEditOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<McpServerDef | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<McpServerDef | null>(null);
  const [trustServer, setTrustServer] = useState<McpServerDef | null>(null);
  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({});

  const load = async () => setServers(await api('mcpList', { projectId: projectId ?? undefined }));

  useEffect(() => {
    void load().catch(() => undefined);
  }, [projectId]);

  useEffect(() => {
    const unsub = window.kimiBot.onStream((ev) => {
      if (ev.kind === 'mcp_upsert') void load().catch(() => undefined);
    });
    return unsub;
  }, [projectId]);

  const test = async (s: McpServerDef) => {
    setTestingIds((p) => ({ ...p, [s.id]: true }));
    try {
      const r = await api('mcpTest', { mcpId: s.id });
      showToast(r.result.ok ? tr('mcpConnectedToast', { name: s.name, count: r.result.tools.length, ms: r.result.durationMs }) : tr('mcpTestFailedToast', { name: s.name, error: String(r.result.error ?? '') }));
      await load();
    } catch (err) {
      showToast(tr('testFailedToast', { msg: (err as Error).message }));
    } finally {
      setTestingIds((p) => ({ ...p, [s.id]: false }));
    }
  };

  return (
    <div className="view-body">
      <div className="content-wrap">
        <div className="row space-between mb-12">
          <div className="small muted">{tr('mcpTrustNote')}</div>
          <button className="btn btn-primary btn-sm" onClick={() => { setEditTarget(null); setEditOpen(true); }}>
            <Plus size={13} />{tr('addMcpServerBtn')}</button>
        </div>

        {servers.length === 0 && <EmptyState title={tr('noMcpConfiguredTitle')} body={tr('noMcpConfiguredBody')} />}

        {servers.map((s) => (
          <div key={s.id} className="card kb-mcp-card" data-testid={`mcp-card-${s.name}`}>
            <div className="row space-between row-wrap">
              <div className="card-title">
                <PlugZap size={15} />
                {s.name}
                <Badge>{s.scope === 'global' ? tr('globalScopeBadge') : tr('projectScopeBadge')}</Badge>
                <Badge tone={s.trusted ? 'ok' : 'warn'}>{s.trusted ? tr('trustedLabelBadge') : tr('untrustedLabelBadge')}</Badge>
                <StatusBadge status={s.enabled ? 'ok' : 'idle'} />
              </div>
              <Badge tone={s.lastStatus === 'ok' ? 'ok' : s.lastStatus === 'failed' ? 'danger' : 'muted'}>{s.lastStatus === 'ok' ? tr('readyLabel') : s.lastStatus === 'failed' ? tr('failedLabel') : tr('neverTested')}</Badge>
            </div>

            <div className="small mono muted mt-4" dir="ltr">
              {s.transport.type === 'stdio' ? `stdio: ${s.transport.command} ${s.transport.args.join(' ')}` : `http: ${s.transport.url}`}
            </div>
            {s.lastError && <div className="small mt-4" style={{ color: 'var(--danger)' }}>{s.lastError}</div>}

            {s.tools.length > 0 && (
              <details className="mt-8">
                <summary className="small" style={{ cursor: 'pointer' }}>
                  Discovered tools ({s.tools.length})
                </summary>
                <div className="mt-4">
                  {s.tools.map((t) => (
                    <div key={t.name} className="small" style={{ padding: '3px 0' }}>
                      <span className="mono" style={{ fontWeight: 600 }}>
                        {t.name}
                      </span>{' '}
                      <span className="muted">— {(t.description ?? '').slice(0, 140)}</span>
                    </div>
                  ))}
                </div>
              </details>
            )}

            <div className="row-wrap mt-8">
              <button className="btn btn-sm" onClick={() => { setEditTarget(s); setEditOpen(true); }} data-testid="edit-mcp-btn">{tr('editActionLabel')}</button>
              <button className="btn btn-sm" disabled={Boolean(testingIds[s.id])} onClick={() => void test(s)}>
                <PlugZap size={12} /> {testingIds[s.id] ? tr('testingInProgressLabel') : tr('testConnectionBtn')}
              </button>
              {!s.enabled ? (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    if (s.lastStatus !== 'ok') {
                      showToast(tr('runTestBeforeEnableToast'));
                      return;
                    }
                    setTrustServer(s);
                  }}
                >
                  <ShieldCheck size={12} />{tr('enableWithDotsBtn')}</button>
              ) : (
                <button className="btn btn-sm" onClick={async () => { await api('mcpSetEnabled', { mcpId: s.id, enabled: false }); await load(); }}>{tr('disableShortBtn')}</button>
              )}
              <button
                className="btn btn-sm btn-danger"
                onClick={() => setDeleteTarget(s)}
              >{tr('deleteAction')}</button>
            </div>
          </div>
        ))}
      </div>

      {editOpen && (
        <McpEditModal
          projectId={projectId}
          existing={editTarget}
          onClose={() => setEditOpen(false)}
          onSaved={async (wasEdit, transportChanged) => {
            setEditOpen(false);
            await load();
            showToast(wasEdit
              ? (transportChanged ? tr('mcpUpdatedTrustResetToast') : tr('mcpUpdatedToast'))
              : tr('mcpSavedToast'));
          }}
        />
      )}

      {deleteTarget && (
        <ConfirmModal
          title={tr('deleteMcpTitle', { name: deleteTarget.name })}
          body={tr('deleteMcpBody')}
          confirmLabel={tr('deleteServerBtnLabel')}
          danger
          onCancel={() => setDeleteTarget(null)}
          onConfirm={async () => {
            try {
              await api('mcpDelete', { mcpId: deleteTarget.id });
              setDeleteTarget(null);
              await load();
              showToast(tr('mcpDeletedToast'));
            } catch (err) {
              showToast(tr('deleteMcpFailedToast', { msg: (err as Error).message }));
            }
          }}
        />
      )}

      {trustServer && (
        <Modal
          title={tr('enableMcpConfirmTitle', { name: trustServer.name })}
          onClose={() => setTrustServer(null)}
          footer={
            <>
              <button className="btn" onClick={() => setTrustServer(null)}>{tr('cancelAction')}</button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  try {
                    await api('mcpSetEnabled', { mcpId: trustServer.id, enabled: true, trustConfirmed: true });
                    setTrustServer(null);
                    await load();
                    showToast(tr('mcpEnabledToast'));
                  } catch (err) {
                    showToast((err as Error).message);
                  }
                }}
              >{tr('trustAndEnableBtn')}</button>
            </>
          }
        >
          <p className="small">
            {tr('enableMcpInfoBody')} ({trustServer.scope === 'global' ? tr('globalScopeBadge') : tr('projectScopeBadge')})
          </p>
        </Modal>
      )}
    </div>
  );
}

const MASK_DISPLAY = '••••••••';

function formatKvForEdit(map: Record<string, string> | undefined): string {
  if (!map) return '';
  return Object.entries(map).map(([k, v]) => `${k}=${v === MCP_SECRET_MASK ? MASK_DISPLAY : v}`).join('\n');
}

function McpEditModal({ projectId, existing, onClose, onSaved }: { projectId: string | null; existing?: McpServerDef | null; onClose: () => void; onSaved: (wasEdit: boolean, transportChanged: boolean) => void }): React.ReactElement {
  const { showToast, t: tr } = useApp();
  const [name, setName] = useState(existing?.name ?? '');
  const [scope, setScope] = useState<'project' | 'global'>(existing?.scope ?? 'project');
  const [kind, setKind] = useState<'stdio' | 'http'>(existing?.transport.type ?? 'stdio');
  const [command, setCommand] = useState(existing?.transport.type === 'stdio' ? existing.transport.command : '');
  const [argsText, setArgsText] = useState(existing?.transport.type === 'stdio' ? existing.transport.args.join(' ') : '');
  const [envText, setEnvText] = useState(existing?.transport.type === 'stdio' ? formatKvForEdit(existing.transport.env) : '');
  const [url, setUrl] = useState(existing?.transport.type === 'http' ? existing.transport.url : '');
  const [headersText, setHeadersText] = useState(existing?.transport.type === 'http' ? formatKvForEdit(existing.transport.headers) : '');
  const [busy, setBusy] = useState(false);

  const parseKv = (txt: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const line of txt.split('\n')) {
      const t = line.trimEnd();
      if (!t.trim()) continue;
      const i = t.indexOf('=');
      if (i > 0) {
        const k = t.slice(0, i).trim();
        const rawVal = t.slice(i + 1);
        out[k] = rawVal === MASK_DISPLAY ? MCP_SECRET_MASK : rawVal;
      }
    }
    return out;
  };

  const save = async () => {
    const transport: McpTransport =
      kind === 'stdio'
        ? { type: 'stdio', command: command.trim(), args: argsText.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((s) => s.replace(/^"|"$/g, '')) ?? [], env: parseKv(envText) }
        : { type: 'http', url: url.trim(), headers: parseKv(headersText) };
    setBusy(true);
    try {
      const saved: McpServerDef = await api('mcpUpsert', { id: existing?.id, name: name.trim(), scope, projectId: scope === 'project' ? projectId : null, transport });
      onSaved(Boolean(existing), Boolean(existing && !saved.enabled));
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={existing ? tr('mcpEditModalTitleEdit', { name: existing.name }) : tr('mcpAddModalTitle')}
      onClose={onClose}
      wide
      testId="mcp-edit-modal"
      footer={
        <>
          <button className="btn" onClick={onClose}>{tr('cancelAction')}</button>
          <button className="btn btn-primary" disabled={busy || !name.trim() || (kind === 'stdio' ? !command.trim() : !url.trim())} onClick={() => void save()} data-testid="save-mcp-def-btn">
            {busy ? tr('savingAction') : existing ? tr('saveChangesBtnLabel') : tr('saveDefinitionBtnLabel')}
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div className="row-wrap">
          <input dir="auto" className="input grow" style={{ minWidth: 220 }} value={name} onChange={(e) => setName(e.target.value)} placeholder={tr('mcpNamePh')} data-testid="mcp-name-input" />
          <select className="select" style={{ width: 'auto' }} value={scope} onChange={(e) => setScope(e.target.value as 'project' | 'global')}>
            <option value="project">{tr('projectScopeOpt')}</option>
            <option value="global">{tr('globalScopeOpt')}</option>
          </select>
          <button type="button" className={`btn btn-sm ${kind === 'stdio' ? 'btn-primary' : ''}`} onClick={() => setKind('stdio')}>
            stdio
          </button>
          <button type="button" className={`btn btn-sm ${kind === 'http' ? 'btn-primary' : ''}`} onClick={() => setKind('http')}>
            http
          </button>
        </div>

        {kind === 'stdio' ? (
          <>
            <input className="input" value={command} onChange={(e) => setCommand(e.target.value)} placeholder={tr('commandPhStdio')} data-testid="mcp-command-input" />
            <input className="input" value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder={tr('argsPhStdio')} />
            <div>
              <label className="field-label">{tr('envVarsLabel')}</label>
              <textarea className="textarea" rows={3} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder={tr('envTextPh')} data-testid="mcp-env-textarea" />
            </div>
          </>
        ) : (
          <>
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://127.0.0.1:… or https://mcp.example.com/mcp" />
            <div>
              <label className="field-label">{tr('httpHeadersLabel')}</label>
              <textarea className="textarea" rows={3} value={headersText} onChange={(e) => setHeadersText(e.target.value)} placeholder={tr('headersPhHttp')} data-testid="mcp-headers-textarea" />
            </div>
          </>
        )}
        <div className="small muted">
          {existing ? tr('maskedSecretsHelpEdit') : tr('plainSecretNoteNew')}
          {tr('secretChangeRevokeNote')}
        </div>
      </div>
    </Modal>
  );
}
