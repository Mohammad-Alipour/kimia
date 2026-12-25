import React, { useEffect, useState } from 'react';
import { Upload, Plus, CheckCircle2, PlugZap, ShieldCheck, Play } from 'lucide-react';
import { MCP_SECRET_MASK, type McpServerDef, type McpTransport, type SkillInfo } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { Badge, ConfirmModal, EmptyState, Modal, StatusBadge } from '../components/common.js';
import { useApp } from '../store.js';

export function SkillsMcpView(): React.ReactElement {
  const [tab, setTab] = useState<'skills' | 'mcp'>('skills');
  return (
    <div className="center-pane">
      <div className="view-header">
        <div>
          <strong style={{ fontSize: 16 }}>Skills & MCP Tools</strong>
          <div className="small muted">Review file hashes and tool inventories before enabling executable capabilities.</div>
        </div>
      </div>
      <div className="tabs-bar">
        <button className={`tab-btn ${tab === 'skills' ? 'active' : ''}`} onClick={() => setTab('skills')}>
          Skills
        </button>
        <button className={`tab-btn ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>
          MCP Servers
        </button>
      </div>
      {tab === 'skills' ? <SkillsPane /> : <McpPane />}
    </div>
  );
}

function SkillsPane(): React.ReactElement {
  const { projectId, browserTabs, showToast } = useApp();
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
        showToast('Select an active project first');
        return;
      }
      const res = await api('skillSetEnabled', { skillId: s.id, scope, projectId: scope === 'project' ? projectId : undefined, enabled });
      showToast(enabled ? `Enabled in ${res.targetPath}` : `Disabled (${res.targetPath})`);
      await load();
    } catch (err) {
      showToast(`Skill ${enabled ? 'enable' : 'disable'} failed: ${(err as Error).message}`);
    }
  };

  const projectEnabled = (s: SkillInfo) => projectId && s.enabledScopes.includes(`project:${projectId}`);

  return (
    <div className="view-body">
      <div className="content-wrap">
        <div className="row-wrap space-between mb-12">
          <input className="input" style={{ maxWidth: 320 }} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter skills by name or description…" />
          <div className="row">
            <button className="btn btn-sm" onClick={() => { setAuthorOpen(true); }}>
              <Plus size={13} /> Author skill
            </button>
            <button className="btn btn-primary btn-sm" onClick={async () => { const r = await api('skillImport'); if (r) { showToast(`Imported '${r.name}' into staging — review files then Approve`); await load(); } }} data-testid="skill-import-btn">
              <Upload size={13} /> Import skill…
            </button>
          </div>
        </div>

        {filtered.length === 0 && <EmptyState title="No skills found" body="Skills are discovered from ~/.kimi-code/skills, ~/.agents/skills and project .kimi-code/skills, plus skills you stage here." />}

        {filtered.map((s) => (
          <div key={`${s.scope}-${s.id}`} className="card" data-testid={`skill-card-${s.name}`}>
            <div className="row space-between row-wrap">
              <div className="card-title">
                {s.name}
                <Badge>{s.scope}</Badge>
                <Badge tone={s.reviewState === 'approved' || s.reviewState === 'installed' ? 'ok' : 'warn'}>{s.reviewState}</Badge>
                {s.managedByApp && projectEnabled(s) && <Badge tone="info">Enabled in this project</Badge>}
                {!s.managedByApp && s.enabledScopes.includes('user-native') && <Badge tone="ok">Active (user skill dir)</Badge>}
              </div>
              <span className="small mono dim">sha256 {s.sha256.slice(0, 12)}…</span>
            </div>
            <div className="small muted mt-4">{s.description || '(no description)'}</div>
            <div className="small dim mono mt-4 truncate">{s.sourcePath}</div>

            <details className="mt-8">
              <summary className="small" style={{ cursor: 'pointer' }}>
                Files ({s.files.length})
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
                      >
                        View
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </details>

            <div className="row-wrap mt-8">
              {s.managedByApp && s.reviewState === 'staged' && (
                <button className="btn btn-sm btn-primary" onClick={async () => { await api('skillApprove', { skillId: s.id }); showToast('Skill marked approved'); await load(); }}>
                  <CheckCircle2 size={12} /> Approve review
                </button>
              )}

              {s.managedByApp && s.reviewState === 'approved' && (
                <>
                  <button className="btn btn-sm" onClick={() => void enableForScope(s, 'project', !projectEnabled(s))}>
                    {projectEnabled(s) ? 'Disable in this project' : 'Enable in this project'}
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => void enableForScope(s, 'user', !s.enabledScopes.includes('user'))}>
                    {s.enabledScopes.includes('user') ? 'Disable for all users' : 'Enable for user'}
                  </button>
                </>
              )}

              {s.managedByApp && (
                <button
                  className="btn btn-sm btn-danger"
                  onClick={async () => {
                    if (!window.confirm(`Remove staged skill ${s.name} from app storage and owned links?`)) return;
                    await api('skillDeleteStaged', { skillId: s.id });
                    await load();
                  }}
                >
                  Remove
                </button>
              )}

              {s.hasWorkflow && (
                <button
                  className="btn btn-sm"
                  onClick={async () => {
                    // Check if skill contains workflow JSON block
                    const content = await api('skillReadFile', { skillId: s.id, relativePath: 'SKILL.md', projectId: projectId ?? undefined });
                    if (!content.includes('```json')) {
                      showToast('This skill is a prompt/instruction skill, not a recorded browser workflow.');
                      return;
                    }
                    setReplaySkill(s);
                    setReplayTabId(browserTabs[0]?.id ?? '');
                  }}
                >
                  <Play size={12} /> Replay workflow…
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {authorOpen && (
        <Modal
          title="Author a skill"
          onClose={() => setAuthorOpen(false)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setAuthorOpen(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={!name.trim() || !desc.trim() || !body.trim()}
                onClick={async () => {
                  await api('skillWriteCustom', { name, description: desc, body, approve: approveNow });
                  setAuthorOpen(false);
                  setName('');
                  setDesc('');
                  setBody('');
                  showToast('Skill written to app library');
                  await load();
                }}
              >
                Write skill
              </button>
            </>
          }
        >
          <div className="form-grid-1">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="skill-name (letters, digits, dashes)" />
            <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="One-line description and when to use it" />
            <textarea className="textarea mono" rows={10} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Markdown instructions, checklists, or steps…" />
            <label className="check-row">
              <input type="checkbox" checked={approveNow} onChange={(e) => setApproveNow(e.target.checked)} />
              Mark reviewed & approved immediately (otherwise stays staged for review)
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
          title={`Replay workflow: ${replaySkill.name}`}
          onClose={() => setReplaySkill(null)}
          footer={
            <>
              <button className="btn" onClick={() => setReplaySkill(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={!replayTabId}
                onClick={async () => {
                  try {
                    const res = await api('skillReplayWorkflow', { skillId: replaySkill.id, tabId: replayTabId, confirmed: true });
                    setReplaySkill(null);
                    showToast(`Replay ${res.ok ? 'completed' : 'stopped'}: ${res.log.join(' | ').slice(0, 200)}`);
                  } catch (err) {
                    showToast(`Replay failed: ${(err as Error).message}`);
                  }
                }}
              >
                Confirm & run steps
              </button>
            </>
          }
        >
          {browserTabs.length === 0 ? (
            <div className="small">Open a browser tab in Browser view first to replay steps into.</div>
          ) : (
            <div className="form-grid-1">
              <div className="small muted">Steps execute in your visible browser tab using stored selectors (navigate/click/input). No passwords were recorded.</div>
              <select className="select" value={replayTabId} onChange={(e) => setReplayTabId(e.target.value)}>
                <option value="">Select target tab…</option>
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

function McpPane(): React.ReactElement {
  const { projectId, showToast } = useApp();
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
      showToast(r.result.ok ? `${s.name}: connected, ${r.result.tools.length} tools (${r.result.durationMs}ms)` : `${s.name} test failed: ${r.result.error}`);
      await load();
    } catch (err) {
      showToast(`Test failed: ${(err as Error).message}`);
    } finally {
      setTestingIds((p) => ({ ...p, [s.id]: false }));
    }
  };

  return (
    <div className="view-body">
      <div className="content-wrap">
        <div className="row space-between mb-12">
          <div className="small muted">MCP servers are passed to Kimi sessions over ACP only when enabled AND trusted. Editing transport resets trust.</div>
          <button className="btn btn-primary btn-sm" onClick={() => { setEditTarget(null); setEditOpen(true); }}>
            <Plus size={13} /> Add MCP server
          </button>
        </div>

        {servers.length === 0 && <EmptyState title="No custom MCP servers configured" body="Add stdio or HTTP MCP servers. Kimi Bot never modifies your global ~/.kimi-code/mcp.json or auto-starts untrusted servers." />}

        {servers.map((s) => (
          <div key={s.id} className="card" data-testid={`mcp-card-${s.name}`}>
            <div className="row space-between row-wrap">
              <div className="card-title">
                <PlugZap size={15} />
                {s.name}
                <Badge>{s.scope === 'global' ? 'Global' : 'Project'}</Badge>
                <Badge tone={s.trusted ? 'ok' : 'warn'}>{s.trusted ? 'Trusted' : 'Untrusted'}</Badge>
                <StatusBadge status={s.enabled ? 'ok' : 'idle'} />
              </div>
              <Badge tone={s.lastStatus === 'ok' ? 'ok' : s.lastStatus === 'failed' ? 'danger' : 'muted'}>{s.lastStatus}</Badge>
            </div>

            <div className="small mono muted mt-4">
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
              <button className="btn btn-sm" onClick={() => { setEditTarget(s); setEditOpen(true); }} data-testid="edit-mcp-btn">Edit</button>
              <button className="btn btn-sm" disabled={Boolean(testingIds[s.id])} onClick={() => void test(s)}>
                <PlugZap size={12} /> {testingIds[s.id] ? 'Testing…' : 'Test connection'}
              </button>
              {!s.enabled ? (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    if (s.lastStatus !== 'ok') {
                      showToast('Run Test connection successfully before enabling');
                      return;
                    }
                    setTrustServer(s);
                  }}
                >
                  <ShieldCheck size={12} /> Enable…
                </button>
              ) : (
                <button className="btn btn-sm" onClick={async () => { await api('mcpSetEnabled', { mcpId: s.id, enabled: false }); await load(); }}>
                  Disable
                </button>
              )}
              <button
                className="btn btn-sm btn-danger"
                onClick={() => setDeleteTarget(s)}
              >
                Delete
              </button>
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
              ? (transportChanged ? 'MCP updated — transport/secret changed so trust was reset; run Test connection before enabling' : 'MCP settings updated')
              : 'MCP definition saved (untrusted & disabled until tested and approved)');
          }}
        />
      )}

      {deleteTarget && (
        <ConfirmModal
          title={`Delete MCP server ${deleteTarget.name}?`}
          body="Deletes this connection definition and its encrypted secret entries from local storage and closes live sessions that had its tools loaded. Files and external accounts are unaffected."
          confirmLabel="Delete server"
          danger
          onCancel={() => setDeleteTarget(null)}
          onConfirm={async () => {
            try {
              await api('mcpDelete', { mcpId: deleteTarget.id });
              setDeleteTarget(null);
              await load();
              showToast('MCP server and its stored secrets deleted');
            } catch (err) {
              showToast(`Delete failed: ${(err as Error).message}`);
            }
          }}
        />
      )}

      {trustServer && (
        <Modal
          title={`Enable ${trustServer.name}?`}
          onClose={() => setTrustServer(null)}
          footer={
            <>
              <button className="btn" onClick={() => setTrustServer(null)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  try {
                    await api('mcpSetEnabled', { mcpId: trustServer.id, enabled: true, trustConfirmed: true });
                    setTrustServer(null);
                    await load();
                    showToast('MCP server enabled for future sessions');
                  } catch (err) {
                    showToast((err as Error).message);
                  }
                }}
              >
                Trust & enable
              </button>
            </>
          }
        >
          <p className="small">
            Enabling starts or connects this server from future Kimi sessions in scope <strong>{trustServer.scope}</strong>. Tools it exposes become callable by agents subject to Kimi permission prompts.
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
  const { showToast } = useApp();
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
      title={existing ? `Edit MCP server — ${existing.name}` : 'Add MCP server definition'}
      onClose={onClose}
      wide
      testId="mcp-edit-modal"
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || !name.trim() || (kind === 'stdio' ? !command.trim() : !url.trim())} onClick={() => void save()} data-testid="save-mcp-def-btn">
            {busy ? 'Saving…' : existing ? 'Save changes' : 'Save definition'}
          </button>
        </>
      }
    >
      <div className="form-grid-1">
        <div className="row-wrap">
          <input className="input grow" style={{ minWidth: 220 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Server name (e.g. local-fs)" data-testid="mcp-name-input" />
          <select className="select" style={{ width: 'auto' }} value={scope} onChange={(e) => setScope(e.target.value as 'project' | 'global')}>
            <option value="project">Project scope</option>
            <option value="global">Global (all projects)</option>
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
            <input className="input" value={command} onChange={(e) => setCommand(e.target.value)} placeholder="Absolute command (e.g. /opt/homebrew/bin/node or npx)" data-testid="mcp-command-input" />
            <input className="input" value={argsText} onChange={(e) => setArgsText(e.target.value)} placeholder="Arguments separated by spaces (e.g. /path/server.js /path/dir)" />
            <div>
              <label className="field-label">Environment variables</label>
              <textarea className="textarea" rows={3} value={envText} onChange={(e) => setEnvText(e.target.value)} placeholder="KEY=value per line — TOKEN/KEY/SECRET values encrypted in macOS Keychain" data-testid="mcp-env-textarea" />
            </div>
          </>
        ) : (
          <>
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://127.0.0.1:… or https://mcp.example.com/mcp" />
            <div>
              <label className="field-label">HTTP headers</label>
              <textarea className="textarea" rows={3} value={headersText} onChange={(e) => setHeadersText(e.target.value)} placeholder="Header-Name=value per line — Authorization/Token encrypted in Keychain" data-testid="mcp-headers-textarea" />
            </div>
          </>
        )}
        <div className="small muted">
          {existing ? 'Sensitive values are shown masked. Enter a new value to rotate/replace; clear the value (KEY=) or delete the line to remove that secret. ' : 'TOKEN/KEY/SECRET values are encrypted in macOS Keychain. '}
          Secret or transport changes revoke trust and reload affected live sessions; re-test and enable again afterwards. Press Delete on the card to remove the server and its stored secrets.
        </div>
      </div>
    </Modal>
  );
}
