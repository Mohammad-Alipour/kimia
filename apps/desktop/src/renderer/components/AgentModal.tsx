import React, { useEffect, useState } from 'react';
import { AGENT_ROLE_TEMPLATES, DEFAULT_KIMI_CONNECTION_ID } from '@kimi-bot/protocol';
import type { AgentRole, McpServerDef, ProviderCatalogEntry, ProviderConnectionPublic } from '@kimi-bot/protocol';
import { api } from '../api.js';
import { Modal, Badge } from './common.js';
import { BotAvatar } from './BotAvatar.js';
import { AVATAR_COLORS, AVATAR_SHAPES, ROLE_DEFAULT_SHAPE, encodeAvatarSeed, decodeAvatarSeed } from '../avatar.js';
import { useApp } from '../store.js';
import { ModelMenu, ProviderIcon } from './provider-ui.js';
import { te } from '../locales-extra.js';

const ROLES: AgentRole[] = ['tech-lead', 'backend', 'frontend', 'qa', 'devops', 'general'];

export function AgentModal(): React.ReactElement {
  const { agentModal, setAgentModal, projectId, project, agents, engineStatus, refreshProjectData, showToast, openDirectWithAgent, t: tr } = useApp();
  const existing = agentModal?.agent ?? null;
  const [tab, setTab] = useState<'template' | 'describe' | 'manual'>(existing ? 'manual' : 'template');
  const [name, setName] = useState(existing?.name ?? '');
  const [role, setRole] = useState<AgentRole>(existing?.role ?? 'backend');
  const [instructions, setInstructions] = useState(existing?.instructions ?? AGENT_ROLE_TEMPLATES.backend.instructions);
  const [modelPref, setModelPref] = useState<string>(existing?.modelPref ?? '');
  const [thinkingPref, setThinkingPref] = useState<string>(existing?.thinkingPref ?? '');
  const [allowDelegation, setAllowDelegation] = useState(existing?.scope.allowDelegation ?? false);
  const [allowBrowser, setAllowBrowser] = useState(existing?.scope.allowBrowser ?? false);
  const [allowTerminal, setAllowTerminal] = useState(existing?.scope.allowTerminal ?? false);
  const [allowMemoryWrite, setAllowMemoryWrite] = useState(existing?.scope.allowMemoryWrite ?? true);
  const [maxDepth, setMaxDepth] = useState(existing?.scope.maxDelegationDepth ?? 2);
  const [maxFanOut, setMaxFanOut] = useState(existing?.scope.maxFanOut ?? 4);
  const [repoIds, setRepoIds] = useState<string[]>(existing?.scope.repoIds ?? []);
  const [allowedMcp, setAllowedMcp] = useState<string[]>(existing?.toolSettings.allowedMcpServerIds ?? []);
  const [mcpServers, setMcpServers] = useState<McpServerDef[]>([]);
  const [description, setDescription] = useState('');
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [avatarSeed, setAvatarSeed] = useState(existing?.avatarSeed ?? Math.random().toString(36).slice(2, 10));
  const [engineConnId, setEngineConnId] = useState<string>(DEFAULT_KIMI_CONNECTION_ID);
  const [engineModel, setEngineModel] = useState<string>('');
  const [provConns, setProvConns] = useState<ProviderConnectionPublic[]>([]);
  const [provCatalog, setProvCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [engineBoxOpen, setEngineBoxOpen] = useState(false);

  useEffect(() => {
    if (!projectId) return;
    void api('mcpList', { projectId }).then(setMcpServers).catch(() => undefined);
  }, [projectId]);

  useEffect(() => {
    void api('providersListConnections').then(setProvConns).catch(() => undefined);
    void api('providersCatalog').then(setProvCatalog).catch(() => undefined);
  }, []);

  if (!agentModal || !projectId) return <></>;

  const applyTemplate = (r: AgentRole) => {
    setRole(r);
    const tpl = AGENT_ROLE_TEMPLATES[r];
    if (!existing || !name) setName(tpl.name);
    if (!existing || instructions === AGENT_ROLE_TEMPLATES[role].instructions) setInstructions(tpl.instructions);
    setAllowDelegation(r === 'tech-lead');
    setTab('manual');
  };

  const generateDraft = async () => {
    if (description.trim().length < 3) {
      showToast(te('describeFirstToast'));
      return;
    }
    setGenerating(true);
    try {
      const draft = await api('agentGenerateDraft', { projectId, description: description.trim() });
      setName(draft.name);
      setRole(draft.role as AgentRole);
      setInstructions(draft.instructions);
      if (draft.modelPref) setModelPref(draft.modelPref);
      setAllowDelegation(draft.role === 'tech-lead');
      setTab('manual');
      showToast(te('draftGeneratedToast'));
    } catch (err) {
      showToast(te('saveAgentFailedToast', { msg: (err as Error).message }));
    } finally {
      setGenerating(false);
    }
  };

  const save = async () => {
    if (!name.trim()) {
      showToast(te('agentNameRequiredToast'));
      return;
    }
    setSaving(true);
    try {
      const scope = {
        repoIds,
        allowDelegation,
        allowBrowser,
        allowTerminal,
        allowComputerUse: existing?.scope.allowComputerUse ?? false,
        allowMemoryWrite,
        maxDelegationDepth: maxDepth,
        maxFanOut: maxFanOut,
      };
      const toolSettings = {
        allowedMcpServerIds: allowedMcp,
        enabledSkillIds: existing?.toolSettings.enabledSkillIds ?? [],
        fsViaClient: false,
        terminalViaClient: false,
      };
      if (existing) {
        await api('agentUpdate', {
          agentId: existing.id,
          patch: {
            name: name.trim(),
            role,
            instructions,
            modelPref: modelPref || null,
            thinkingPref: thinkingPref || null,
            scope,
            toolSettings,
            avatarSeed,
          },
        });
        showToast(`Saved ${name}`);
      } else {
        const created = await api('agentCreate', {
          projectId,
          name: name.trim(),
          role,
          instructions,
          modelPref: modelPref || null,
          thinkingPref: thinkingPref || null,
          scope,
          toolSettings,
          avatarSeed,
        });
        if (engineConnId && engineConnId !== DEFAULT_KIMI_CONNECTION_ID) {
          await api('agentsSetEngineAssignment', {
            agentId: created.id,
            connectionId: engineConnId,
            model: engineModel.trim() || null,
            contextConfirmed: true,
            contextMode: 'fresh',
          });
        }
        showToast(te('createdTeammateToast', { name }));
        setAgentModal(null);
        await refreshProjectData();
        void openDirectWithAgent(created.id);
        return;
      }
      await refreshProjectData();
      setAgentModal(null);
    } catch (err) {
      showToast(te('saveAgentFailedToast', { msg: (err as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={existing ? te('editNamedTitle', { name: existing.name }) : te('createTeammateTitle')}
      onClose={() => setAgentModal(null)}
      wide
      testId="agent-modal"
      footer={
        <>
          <button className="btn" onClick={() => setAgentModal(null)}>
            {tr('cancelAction')}
          </button>
          <button className="btn btn-primary" disabled={saving || generating} onClick={() => void save()} data-testid="agent-save-btn">
            {saving ? tr('savingAction') : existing ? tr('saveAction') : te('saveTeammateBtn')}
          </button>
        </>
      }
    >
      {!existing && (
        <div className="tabs-bar" style={{ margin: '-16px -18px 14px' }}>
          <button className={`tab-btn ${tab === 'template' ? 'active' : ''}`} onClick={() => setTab('template')}>
            {te('templatesTabLabel')}
          </button>
          <button className={`tab-btn ${tab === 'describe' ? 'active' : ''}`} onClick={() => setTab('describe')}>
            {te('describeAiTabLabel')}
          </button>
          <button className={`tab-btn ${tab === 'manual' ? 'active' : ''}`} onClick={() => setTab('manual')}>
            {te('manualProfileTabLabel')}
          </button>
        </div>
      )}

      {tab === 'template' && (
        <div className="form-grid">
          {ROLES.map((r) => (
            <div key={r} className="card" style={{ cursor: 'pointer', marginBottom: 0 }} onClick={() => applyTemplate(r)}>
              <div className="card-title">
                <BotAvatar seed={encodeAvatarSeed(ROLE_DEFAULT_SHAPE[r] ?? 'lead', '#9572e8')} role={r} size={28} showPresence={false} />
                {AGENT_ROLE_TEMPLATES[r].name}
              </div>
              <div className="small muted mt-4">{AGENT_ROLE_TEMPLATES[r].instructions.slice(0, 150)}…</div>
            </div>
          ))}
        </div>
      )}

      {tab === 'describe' && (
        <div className="form-grid-1">
          <div>
            <label className="field-label">{te('describeFieldLabel')}</label>
            <textarea
              className="textarea"
              rows={5}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={te('describeExamplePh')}
            />
          </div>
          <div className="row space-between">
            <span className="small muted">{te('draftPlanNote')}</span>
            <button className="btn btn-primary" disabled={generating} onClick={() => void generateDraft()} data-testid="agent-generate-draft-btn">
              {generating ? ('Kimi drafting…') : ('Generate draft with Kimi')}
            </button>
          </div>
        </div>
      )}

      {tab === 'manual' && (
        <div className="form-grid-1">
          <div className="kb-avatar-editor">
            <div className="row space-between">
              <div className="row" style={{ gap: 12 }}>
                <BotAvatar seed={avatarSeed} role={role} size={48} showPresence={false} />
                <div className="col">
                  <span className="small" style={{ fontWeight: 600 }}>{te('pictureShapeColorTitle')}</span>
                  <span className="small dim">{te('avatarGlanceHint')}</span>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const shape = AVATAR_SHAPES[Math.floor(Math.random() * AVATAR_SHAPES.length)].id;
                  const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
                  setAvatarSeed(encodeAvatarSeed(shape, color));
                }}
              >
                {'Shuffle'}
              </button>
            </div>
            <div className="kb-shape-picker" role="group" aria-label={'Avatar shape'}>
              {AVATAR_SHAPES.map((sh) => {
                const cur = decodeAvatarSeed(avatarSeed, role);
                return (
                  <button
                    type="button"
                    key={sh.id}
                    className={`kb-shape-opt ${cur.shape === sh.id ? 'active' : ''}`}
                    aria-label={`Shape ${sh.label}`}
                    data-testid={`avatar-shape-${sh.id}`}
                    aria-pressed={cur.shape === sh.id}
                    onClick={() => setAvatarSeed(encodeAvatarSeed(sh.id, cur.color))}
                  >
                    <BotAvatar seed={encodeAvatarSeed(sh.id, cur.color)} size={26} showPresence={false} />
                  </button>
                );
              })}
            </div>
            <div className="kb-color-picker" role="group" aria-label={'Avatar color'}>
              {AVATAR_COLORS.map((c) => {
                const cur = decodeAvatarSeed(avatarSeed, role);
                return (
                  <button
                    type="button"
                    key={c}
                    className={`kb-color-swatch ${cur.color.toLowerCase() === c.toLowerCase() ? 'active' : ''}`}
                    style={{ background: c }}
                    aria-label={`Color ${c}`}
                    aria-pressed={cur.color.toLowerCase() === c.toLowerCase()}
                    onClick={() => setAvatarSeed(encodeAvatarSeed(cur.shape, c))}
                  />
                );
              })}
              <label className="kb-color-custom" title={te('customColorTitle')}>
                <input dir="auto" type="color" value={decodeAvatarSeed(avatarSeed, role).color} onChange={(e) => setAvatarSeed(encodeAvatarSeed(decodeAvatarSeed(avatarSeed, role).shape, e.target.value))} aria-label={'Custom avatar color'} />
              </label>
            </div>
            <div className="row space-between">
              <span className="small dim">{te('shapePresetsHint', { role: ROLE_DEFAULT_SHAPE[role] })}</span>
              <Badge tone="muted">{AGENT_ROLE_TEMPLATES[role].name}</Badge>
            </div>
          </div>

          <div className="form-grid">
            <div>
              <label className="field-label">{tr('nameLabelField')}</label>
              <input dir="auto" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={te('teammateNamePh')} data-testid="agent-name-input" />
            </div>
            <div>
              <label className="field-label">{te('roleFieldLabel')}</label>
              <select
                className="select"
                value={role}
                onChange={(e) => {
                  const prevRole = role;
                  const r = e.target.value as AgentRole;
                  setRole(r);
                  if (!name || Object.values(AGENT_ROLE_TEMPLATES).some((t) => t.name === name)) setName(AGENT_ROLE_TEMPLATES[r].name);
                  if (instructions === AGENT_ROLE_TEMPLATES[prevRole].instructions || !instructions.trim()) setInstructions(AGENT_ROLE_TEMPLATES[r].instructions);
                }}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {AGENT_ROLE_TEMPLATES[r].name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="field-label">{te('instructionsFieldLabel')}</label>
            <textarea dir="auto" className="textarea" rows={5} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </div>

          <div className="card" style={{ marginBottom: 0 }}>
            <button type="button" className="row space-between w-full" style={{ background: 'none', border: 0, padding: 0, color: 'var(--text)', textAlign: 'left' }} onClick={() => setEngineBoxOpen((v) => !v)} aria-expanded={engineBoxOpen} data-testid="agent-create-engine-toggle">
              <span className="row" style={{ gap: 8 }}>
                {(() => {
                  const c = provConns.find((x) => x.id === engineConnId);
                  const e = c ? provCatalog.find((x) => x.id === c.providerId) : undefined;
                  return <ProviderIcon brandKey={c?.isBuiltin ? 'kimi' : (e?.brandKey || 'moonshot')} size={24} />;
                })()}
                <span className="col">
                  <b style={{ fontSize: 13, fontWeight: 500 }}>Provider &amp; model (optional)</b>
                  <small className="small dim">{(() => {
                    const c = provConns.find((x) => x.id === engineConnId);
                    return c ? `${c.isBuiltin ? 'Kimi Code' : c.label} · ${c.accountLabel}` : 'Default (Kimi Code)';
                  })()}</small>
                </span>
              </span>
              <span className="small muted">{engineBoxOpen ? 'Hide' : 'Change'}</span>
            </button>
            {engineBoxOpen && (
              <div className="form-grid mt-8">
                <div>
                  <label className="field-label">Provider connection</label>
                  <ModelMenu
                    items={provConns.filter((c) => ['ready', 'connected'].includes(c.status)).map((c) => ({ value: c.id, label: c.isBuiltin ? 'Kimi Code' : c.label, hint: `${c.accountLabel} · ${c.engineLabel}` }))}
                    value={engineConnId}
                    onSelect={(v) => {
                      const cid = v || DEFAULT_KIMI_CONNECTION_ID;
                      setEngineConnId(cid);
                      const c = provConns.find((x) => x.id === cid);
                      setEngineModel(c?.capabilities.modelSelection === 'engine-managed' ? '' : (c?.defaultModel || ''));
                    }}
                    placeholder="Default (Kimi Code)"
                    testId="agent-create-provider-select"
                  />
                </div>
                <div>
                  <label className="field-label">Model</label>
                  {(() => {
                    const c = provConns.find((x) => x.id === engineConnId);
                    if (c && c.capabilities.modelSelection === 'engine-managed') return <div className="small muted" style={{ padding: '8px 0' }}>Managed by {c.engineLabel}</div>;
                    if (c && c.models.length > 0) {
                      return (
                        <ModelMenu
                          items={c.models.map((m) => ({ value: m.id, label: m.label || m.id }))}
                          value={engineModel}
                          onSelect={setEngineModel}
                          placeholder={c.defaultModel || 'Connection default'}
                          allowEmpty
                          testId="agent-create-model-select"
                        />
                      );
                    }
                    return <input className="input mono" dir="ltr" value={engineModel} onChange={(e) => setEngineModel(e.target.value)} placeholder={c?.defaultModel || 'Model ID (optional)'} data-testid="agent-create-model-input" />;
                  })()}
                </div>
              </div>
            )}
          </div>

          <div className="form-grid">
            <div>
              <label className="field-label">{te('modelNegotiatedLabel')}</label>
              <select className="select" value={modelPref} onChange={(e) => setModelPref(e.target.value)}>
                <option value="">{te('projectDefaultOptLabel')}</option>
                {(engineStatus?.availableModels ?? []).map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.name} ({m.value.split('/').pop()})
                  </option>
                ))}
                {modelPref && !(engineStatus?.availableModels ?? []).some((m) => m.value === modelPref) && <option value={modelPref}>{modelPref} {te('savedPrefSuffix')}</option>}
              </select>
            </div>
            <div>
              <label className="field-label">{te('thinkingLevelLabel')}</label>
              <select className="select" value={thinkingPref} onChange={(e) => setThinkingPref(e.target.value)}>
                <option value="">{tr('defaultOptionLabel')}</option>
                {(engineStatus?.availableThinking ?? []).map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="card" style={{ marginBottom: 0 }}>
            <div className="card-title">{te('scopeAuthorityTitle')}</div>
            <div className="small muted mt-4">{te('agentsNeverGrantNote')}</div>
            <div className="form-grid mt-8">
              <label className="check-row">
                <input dir="auto" type="checkbox" checked={allowDelegation} onChange={(e) => setAllowDelegation(e.target.checked)} />
                {te('allowDelegateLabel')}
              </label>
              <label className="check-row">
                <input dir="auto" type="checkbox" checked={allowBrowser} onChange={(e) => setAllowBrowser(e.target.checked)} />
                {te('allowBrowserLabel')}
              </label>
              <label className="check-row">
                <input dir="auto" type="checkbox" checked={allowTerminal} onChange={(e) => setAllowTerminal(e.target.checked)} />
                {te('enableTermHintLabel')}
              </label>
              <label className="check-row">
                <input dir="auto" type="checkbox" checked={allowMemoryWrite} onChange={(e) => setAllowMemoryWrite(e.target.checked)} />
                {te('allowMemCandLabel')}
              </label>
            </div>

            {allowDelegation && (
              <div className="form-grid mt-8">
                <div>
                  <label className="field-label">{te('maxDepthLabel')}</label>
                  <input dir="auto" className="input" type="number" min={1} max={4} value={maxDepth} onChange={(e) => setMaxDepth(Math.max(1, Math.min(4, Number(e.target.value))))} />
                </div>
                <div>
                  <label className="field-label">{te('maxFanOutLabel')}</label>
                  <input dir="auto" className="input" type="number" min={1} max={16} value={maxFanOut} onChange={(e) => setMaxFanOut(Math.max(1, Math.min(16, Number(e.target.value))))} />
                </div>
              </div>
            )}

            {project && project.repos.length > 0 && (
              <div className="mt-8">
                <div className="field-label">{te('authReposLabel')}</div>
                <div className="row-wrap">
                  {project.repos.map((r) => (
                    <label key={r.id} className="chip check-row" title={r.canonicalPath}>
                      <input
                        type="checkbox"
                        checked={repoIds.includes(r.id)}
                        onChange={(e) => setRepoIds((prev) => (e.target.checked ? [...prev, r.id] : prev.filter((x) => x !== r.id)))}
                      />
                      {r.canonicalPath.split('/').pop()}
                    </label>
                  ))}
                </div>
              </div>
            )}

            {mcpServers.length > 0 && (
              <div className="mt-8">
                <div className="field-label">{te('allowedMcpLabel')}</div>
                <div className="row-wrap">
                  {mcpServers
                    .filter((m) => m.enabled)
                    .map((m) => (
                      <label key={m.id} className="chip check-row">
                        <input
                          type="checkbox"
                          checked={allowedMcp.includes(m.id)}
                          onChange={(e) => setAllowedMcp((prev) => (e.target.checked ? [...prev, m.id] : prev.filter((x) => x !== m.id)))}
                        />
                        {m.name}
                      </label>
                    ))}
                </div>
              </div>
            )}
          </div>

          {agents.length > 0 && (
            <div className="small dim">
              Existing teammates: {agents.map((a) => a.name).join(', ')}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
