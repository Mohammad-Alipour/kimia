import { randomUUID } from 'node:crypto';
import {
  AppError,
  AppSettingsSchema,
  type Activity,
  type Agent,
  type AgentRole,
  type AgentScope,
  type Approval,
  type ApprovalOption,
  type ApprovalStatus,
  type AppSettings,
  type Artifact,
  type AuditEvent,
  type Conversation,
  type ConversationKind,
  type McpServerDef,
  type McpTransport,
  type MemoryEntry,
  type MemoryScopeType,
  type Message,
  type Project,
  type ProjectPolicy,
  type Repository,
  type Routine,
  type RoutineRun,
  type Run,
  type Task,
  type TaskStatus,
  type ToolSettings,
  type Worktree,
} from '@kimi-bot/protocol';
import { AppDatabase, fromBool, parseJson, toBool, type SqlRow } from './db.js';

export const nowIso = () => new Date().toISOString();
export const newId = () => randomUUID();

export function defaultSettings(): AppSettings {
  return AppSettingsSchema.parse({});
}

export const CONVERSATION_PREVIEWS_SQL = `
  SELECT conversation_id AS conversationId, text, created_at AS createdAt
  FROM (
    SELECT m.conversation_id AS conversation_id, substr(m.content, 1, 240) AS text, m.created_at AS created_at, m.rowid AS rowid,
           ROW_NUMBER() OVER (PARTITION BY m.conversation_id ORDER BY m.rowid DESC) AS rn
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.project_id = ? AND c.archived_at IS NULL AND c.kind IN ('direct', 'group') AND m.kind != 'notice'
  )
  WHERE rn = 1
  ORDER BY rowid DESC
  LIMIT ?
`;

export class RepositoryStore {
  constructor(public readonly db: AppDatabase) {}

  // Settings
  getSettings(): AppSettings {
    const row = this.db.get("SELECT value_json FROM app_settings WHERE key = 'global'");
    if (!row) return defaultSettings();
    const parsed = AppSettingsSchema.parse({ ...defaultSettings(), ...parseJson(row.value_json, {}) });
    if ((parsed as { language?: string }).language !== 'en') {
      const migrated: AppSettings = { ...parsed, language: 'en' };
      this.db.run(
        "INSERT INTO app_settings (key, value_json, updated_at) VALUES ('global', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at",
        JSON.stringify(migrated),
        nowIso(),
      );
      return migrated;
    }
    return parsed;
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const next = AppSettingsSchema.parse({ ...this.getSettings(), ...patch, language: 'en' });
    this.db.run(
      "INSERT INTO app_settings (key, value_json, updated_at) VALUES ('global', ?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at",
      JSON.stringify(next),
      nowIso(),
    );
    return next;
  }

  getKv<T>(key: string, fallback: T): T {
    const row = this.db.get('SELECT value_json FROM app_settings WHERE key = ?', key);
    return row ? parseJson<T>(row.value_json, fallback) : fallback;
  }

  setKv(key: string, value: unknown): void {
    this.db.run(
      'INSERT INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at',
      key,
      JSON.stringify(value),
      nowIso(),
    );
  }

  // Projects & repos
  private rowToRepo(r: SqlRow): Repository {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      canonicalPath: String(r.canonical_path),
      remoteUrl: (r.remote_url as string | null) ?? null,
      defaultRef: (r.default_ref as string | null) ?? null,
      branch: (r.branch as string | null) ?? null,
      isGit: toBool(r.is_git),
      createdAt: String(r.created_at),
    };
  }

  private rowToProject(r: SqlRow, repos?: Repository[]): Project {
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ''),
      rules: String(r.rules ?? ''),
      policy: parseJson<ProjectPolicy>(r.policy_json, {} as ProjectPolicy),
      archivedAt: (r.archived_at as string | null) ?? null,
      repos: repos ?? this.listRepos(String(r.id)),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listProjects(includeArchived = false): Project[] {
    const rows = includeArchived
      ? this.db.all('SELECT * FROM projects ORDER BY created_at DESC')
      : this.db.all('SELECT * FROM projects WHERE archived_at IS NULL ORDER BY created_at DESC');
    if (rows.length === 0) return [];
    const ids = rows.map((row) => String(row.id));
    const reposByProject = new Map<string, Repository[]>();
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      const qs = chunk.map(() => '?').join(',');
      const repoRows = this.db.all(`SELECT * FROM repositories WHERE project_id IN (${qs}) ORDER BY created_at ASC`, ...chunk);
      for (const rr of repoRows) {
        const pid = String(rr.project_id);
        const repo = this.rowToRepo(rr);
        const arr = reposByProject.get(pid);
        if (arr) arr.push(repo);
        else reposByProject.set(pid, [repo]);
      }
    }
    return rows.map((row) => this.rowToProject(row, reposByProject.get(String(row.id)) ?? []));
  }

  getProject(id: string): Project | null {
    const r = this.db.get('SELECT * FROM projects WHERE id = ?', id);
    return r ? this.rowToProject(r) : null;
  }

  createProject(input: { name: string; description?: string; rules?: string; policy: ProjectPolicy }): Project {
    const id = newId();
    const now = nowIso();
    this.db.run(
      'INSERT INTO projects (id, name, description, rules, policy_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id,
      input.name,
      input.description ?? '',
      input.rules ?? '',
      JSON.stringify(input.policy),
      now,
      now,
    );
    return this.getProject(id)!;
  }

  updateProject(id: string, patch: { name?: string; description?: string; rules?: string; archived?: boolean; policy?: ProjectPolicy }): Project {
    const cur = this.getProject(id);
    if (!cur) throw new AppError('NOT_FOUND', 'Project not found');
    const archivedAt = patch.archived === undefined ? cur.archivedAt : patch.archived ? nowIso() : null;
    this.db.run(
      'UPDATE projects SET name=?, description=?, rules=?, policy_json=?, archived_at=?, updated_at=? WHERE id=?',
      patch.name ?? cur.name,
      patch.description ?? cur.description,
      patch.rules ?? cur.rules,
      JSON.stringify(patch.policy ?? cur.policy),
      archivedAt,
      nowIso(),
      id,
    );
    return this.getProject(id)!;
  }

  deleteProject(id: string): void {
    this.db.run('DELETE FROM projects WHERE id = ?', id);
  }

  listRepos(projectId: string): Repository[] {
    return this.db.all('SELECT * FROM repositories WHERE project_id = ? ORDER BY created_at', projectId).map((r) => this.rowToRepo(r));
  }

  getRepo(id: string): Repository | null {
    const r = this.db.get('SELECT * FROM repositories WHERE id = ?', id);
    return r ? this.rowToRepo(r) : null;
  }

  addRepo(input: { projectId: string; canonicalPath: string; remoteUrl: string | null; defaultRef: string | null; branch: string | null; isGit: boolean }): Repository {
    const existing = this.db.get('SELECT * FROM repositories WHERE project_id = ? AND canonical_path = ?', input.projectId, input.canonicalPath);
    if (existing) return this.rowToRepo(existing);
    const id = newId();
    this.db.run(
      'INSERT INTO repositories (id, project_id, canonical_path, remote_url, default_ref, branch, is_git, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      input.projectId,
      input.canonicalPath,
      input.remoteUrl,
      input.defaultRef,
      input.branch,
      fromBool(input.isGit),
      nowIso(),
    );
    return this.getRepo(id)!;
  }

  removeRepo(id: string): void {
    this.db.run('DELETE FROM repositories WHERE id = ?', id);
  }

  // Agents
  private rowToAgent(r: SqlRow): Agent {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      name: String(r.name),
      role: String(r.role) as AgentRole,
      avatarSeed: String(r.avatar_seed),
      instructions: String(r.instructions ?? ''),
      modelPref: (r.model_pref as string | null) ?? null,
      thinkingPref: (r.thinking_pref as string | null) ?? null,
      modePref: (r.mode_pref as string | null) ?? null,
      scope: parseJson<AgentScope>(r.scope_json, {} as AgentScope),
      toolSettings: parseJson<ToolSettings>(r.tool_settings_json, {} as ToolSettings),
      status: 'idle',
      pinned: toBool(r.pinned),
      archivedAt: (r.archived_at as string | null) ?? null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listAgents(projectId?: string, includeArchived = false): Agent[] {
    const rows = projectId
      ? includeArchived
        ? this.db.all('SELECT * FROM agents WHERE project_id = ? ORDER BY name', projectId)
        : this.db.all('SELECT * FROM agents WHERE project_id = ? AND archived_at IS NULL ORDER BY pinned DESC, name', projectId)
      : includeArchived
        ? this.db.all('SELECT * FROM agents ORDER BY name')
        : this.db.all('SELECT * FROM agents WHERE archived_at IS NULL ORDER BY name');
    return rows.map((r) => this.rowToAgent(r));
  }

  getAgent(id: string): Agent | null {
    const r = this.db.get('SELECT * FROM agents WHERE id = ?', id);
    return r ? this.rowToAgent(r) : null;
  }

  createAgent(input: Omit<Agent, 'id' | 'createdAt' | 'updatedAt' | 'status' | 'pinned' | 'archivedAt'> & { pinned?: boolean }): Agent {
    const id = newId();
    const now = nowIso();
    this.db.run(
      'INSERT INTO agents (id, project_id, name, role, avatar_seed, instructions, model_pref, thinking_pref, mode_pref, scope_json, tool_settings_json, pinned, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id,
      input.projectId,
      input.name,
      input.role,
      input.avatarSeed,
      input.instructions,
      input.modelPref,
      input.thinkingPref,
      input.modePref,
      JSON.stringify(input.scope),
      JSON.stringify(input.toolSettings),
      fromBool(input.pinned ?? false),
      now,
      now,
    );
    return this.getAgent(id)!;
  }

  updateAgent(
    id: string,
    patch: Partial<Pick<Agent, 'name' | 'role' | 'instructions' | 'avatarSeed' | 'modelPref' | 'thinkingPref' | 'modePref' | 'pinned' | 'archivedAt'>> & {
      scope?: AgentScope;
      toolSettings?: ToolSettings;
    },
  ): Agent {
    const cur = this.getAgent(id);
    if (!cur) throw new AppError('NOT_FOUND', 'Agent not found');
    const archivedAt = patch.archivedAt === undefined ? cur.archivedAt : patch.archivedAt;
    this.db.run(
      'UPDATE agents SET name=?, role=?, instructions=?, avatar_seed=?, model_pref=?, thinking_pref=?, mode_pref=?, pinned=?, archived_at=?, scope_json=?, tool_settings_json=?, updated_at=? WHERE id=?',
      patch.name ?? cur.name,
      patch.role ?? cur.role,
      patch.instructions ?? cur.instructions,
      patch.avatarSeed ?? cur.avatarSeed,
      patch.modelPref === undefined ? cur.modelPref : patch.modelPref,
      patch.thinkingPref === undefined ? cur.thinkingPref : patch.thinkingPref,
      patch.modePref === undefined ? cur.modePref : patch.modePref,
      fromBool(patch.pinned ?? cur.pinned),
      archivedAt,
      JSON.stringify(patch.scope ?? cur.scope),
      JSON.stringify(patch.toolSettings ?? cur.toolSettings),
      nowIso(),
      id,
    );
    return this.getAgent(id)!;
  }

  deleteAgent(id: string): void {
    this.db.run('DELETE FROM agents WHERE id = ?', id);
  }

  // Conversations
  private rowToConversation(r: SqlRow, agentIds?: string[]): Conversation {
    const ids = agentIds ?? this.db.all('SELECT agent_id FROM conversation_agents WHERE conversation_id = ? ORDER BY rowid', r.id).map((x) => String(x.agent_id));
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      kind: String(r.kind) as ConversationKind,
      title: String(r.title),
      agentIds: ids,
      primaryAgentId: (r.primary_agent_id as string | null) ?? null,
      taskId: (r.task_id as string | null) ?? null,
      pinned: toBool(r.pinned),
      archivedAt: (r.archived_at as string | null) ?? null,
      updatedAt: String(r.updated_at),
      createdAt: String(r.created_at),
    };
  }

  listConversations(projectId: string, includeArchived = false): Conversation[] {
    const rows = includeArchived
      ? this.db.all('SELECT * FROM conversations WHERE project_id = ? ORDER BY pinned DESC, updated_at DESC', projectId)
      : this.db.all('SELECT * FROM conversations WHERE project_id = ? AND archived_at IS NULL ORDER BY pinned DESC, updated_at DESC', projectId);
    if (rows.length === 0) return [];
    // Single membership batch query joined to project conversations; preserves per-conversation rowid insertion order.
    const mrows = this.db.all(
      `SELECT ca.conversation_id AS cid, ca.agent_id AS aid FROM conversation_agents ca JOIN conversations c ON c.id = ca.conversation_id WHERE c.project_id = ? ${includeArchived ? '' : 'AND c.archived_at IS NULL'} ORDER BY ca.rowid ASC`,
      projectId,
    );
    const members = new Map<string, string[]>();
    for (const m of mrows) {
      const cid = String(m.cid);
      const aid = String(m.aid);
      const arr = members.get(cid);
      if (arr) arr.push(aid);
      else members.set(cid, [aid]);
    }
    return rows.map((row) => this.rowToConversation(row, members.get(String(row.id)) ?? []));
  }

  listConversationPreviews(projectId: string, limit = 1000): Array<{ conversationId: string; text: string; createdAt: string }> {
    const bounded = Number.isFinite(limit) && limit > 0 ? Math.min(2000, Math.floor(limit)) : 1000;
    const rows = this.db.all(CONVERSATION_PREVIEWS_SQL, projectId, bounded);
    return rows.map((row) => ({
      conversationId: String(row.conversationId),
      text: String(row.text),
      createdAt: String(row.createdAt),
    }));
  }

  getPendingPresenceSets(projectId?: string): { pendingConversationIds: Set<string>; waitingAgentIds: Set<string> } {
    const arows = projectId
      ? this.db.all("SELECT DISTINCT conversation_id AS cid FROM approvals WHERE status = 'pending' AND project_id = ? AND conversation_id IS NOT NULL", projectId)
      : this.db.all("SELECT DISTINCT conversation_id AS cid FROM approvals WHERE status = 'pending' AND conversation_id IS NOT NULL");
    const wrows = projectId
      ? this.db.all("SELECT DISTINCT agent_id AS aid FROM tasks WHERE status = 'WAITING_FOR_USER' AND project_id = ?", projectId)
      : this.db.all("SELECT DISTINCT agent_id AS aid FROM tasks WHERE status = 'WAITING_FOR_USER'");
    return {
      pendingConversationIds: new Set(arows.map((x) => String(x.cid))),
      waitingAgentIds: new Set(wrows.map((x) => String(x.aid))),
    };
  }

  countApprovals(status: ApprovalStatus): number {
    const row = this.db.get('SELECT COUNT(*) AS c FROM approvals WHERE status = ?', status);
    return Number(row?.c ?? 0);
  }

  hasPendingApprovals(): boolean {
    return Boolean(this.db.get("SELECT 1 AS x FROM approvals WHERE status = 'pending' LIMIT 1"));
  }

  getConversation(id: string): Conversation | null {
    const r = this.db.get('SELECT * FROM conversations WHERE id = ?', id);
    return r ? this.rowToConversation(r) : null;
  }

  createConversation(input: { projectId: string; kind: ConversationKind; title: string; agentIds: string[]; primaryAgentId?: string | null; taskId?: string | null }): Conversation {
    const id = newId();
    const now = nowIso();
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO conversations (id, project_id, kind, title, primary_agent_id, task_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)',
        id,
        input.projectId,
        input.kind,
        input.title,
        input.primaryAgentId ?? (input.kind === 'direct' ? input.agentIds[0] : null),
        input.taskId ?? null,
        now,
        now,
      );
      for (const aid of input.agentIds) {
        this.db.run('INSERT INTO conversation_agents (conversation_id, agent_id, added_at) VALUES (?,?,?)', id, aid, now);
      }
    });
    return this.getConversation(id)!;
  }

  updateConversation(id: string, patch: { title?: string; pinned?: boolean; archived?: boolean }, touchUpdated = true): Conversation {
    const cur = this.getConversation(id);
    if (!cur) throw new AppError('NOT_FOUND', 'Conversation not found');
    const archivedAt = patch.archived === undefined ? cur.archivedAt : patch.archived ? nowIso() : null;
    this.db.run(
      'UPDATE conversations SET title=?, pinned=?, archived_at=?, updated_at=? WHERE id=?',
      patch.title ?? cur.title,
      fromBool(patch.pinned ?? cur.pinned),
      archivedAt,
      touchUpdated ? nowIso() : cur.updatedAt,
      id,
    );
    return this.getConversation(id)!;
  }

  deleteConversation(id: string): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM engine_sessions WHERE conversation_id = ?', id);
      this.db.run('DELETE FROM conversations WHERE id = ?', id);
    });
  }

  // Messages
  private rowToMessage(r: SqlRow): Message {
    return {
      id: String(r.id),
      conversationId: String(r.conversation_id),
      senderType: r.sender_type as Message['senderType'],
      senderId: (r.sender_id as string | null) ?? null,
      agentName: (r.agent_name as string | null) ?? null,
      content: String(r.content),
      kind: String(r.kind) as Message['kind'],
      threadId: (r.thread_id as string | null) ?? null,
      turnId: (r.turn_id as string | null) ?? null,
      externalMessageId: (r.external_message_id as string | null) ?? null,
      clientRequestId: (r.client_request_id as string | null) ?? null,
      metadata: parseJson<Record<string, unknown> | null>(r.metadata_json, null),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  insertMessage(input: Omit<Message, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): { message: Message; created: boolean } {
    const id = input.id ?? newId();
    const now = nowIso();
    if (input.clientRequestId) {
      const existing = this.db.get('SELECT * FROM messages WHERE conversation_id = ? AND client_request_id = ?', input.conversationId, input.clientRequestId);
      if (existing) return { message: this.rowToMessage(existing), created: false };
    }
    if (input.externalMessageId) {
      const existing = this.db.get('SELECT * FROM messages WHERE conversation_id = ? AND external_message_id = ?', input.conversationId, input.externalMessageId);
      if (existing) return { message: this.rowToMessage(existing), created: false };
    }
    this.db.run(
      'INSERT INTO messages (id, conversation_id, sender_type, sender_id, agent_name, content, kind, thread_id, turn_id, external_message_id, client_request_id, metadata_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id,
      input.conversationId,
      input.senderType,
      input.senderId,
      input.agentName,
      input.content,
      input.kind,
      input.threadId,
      input.turnId,
      input.externalMessageId,
      input.clientRequestId,
      input.metadata ? JSON.stringify(input.metadata) : null,
      now,
      now,
    );
    this.db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', now, input.conversationId);
    return { message: this.getMessage(id)!, created: true };
  }

  appendToExternalMessage(conversationId: string, externalMessageId: string | null, text: string, opts: { turnId: string; agentName: string | null; senderId: string }): Message {
    if (externalMessageId) {
      const existing = this.db.get('SELECT * FROM messages WHERE conversation_id = ? AND external_message_id = ?', conversationId, externalMessageId);
      if (existing) {
        this.db.run('UPDATE messages SET content = content || ?, updated_at = ? WHERE id = ?', text, nowIso(), existing.id);
        return this.getMessage(String(existing.id))!;
      }
      return this.insertMessage({
        conversationId,
        senderType: 'agent',
        senderId: opts.senderId,
        agentName: opts.agentName,
        content: text,
        kind: 'text',
        turnId: opts.turnId,
        externalMessageId,
        clientRequestId: null,
        threadId: null,
        metadata: null,
      }).message;
    }
    // Fallback when messageId absent: append to last agent message of this turn or create one.
    const last = this.db.get(
      "SELECT * FROM messages WHERE conversation_id = ? AND turn_id = ? AND sender_type = 'agent' ORDER BY rowid DESC LIMIT 1",
      conversationId,
      opts.turnId,
    );
    if (last) {
      this.db.run('UPDATE messages SET content = content || ?, updated_at = ? WHERE id = ?', text, nowIso(), last.id);
      return this.getMessage(String(last.id))!;
    }
    return this.insertMessage({
      conversationId,
      senderType: 'agent',
      senderId: opts.senderId,
      agentName: opts.agentName,
      content: text,
      kind: 'text',
      turnId: opts.turnId,
      externalMessageId: null,
      clientRequestId: null,
      threadId: null,
      metadata: null,
    }).message;
  }

  appendToTurnMessage(conversationId: string, turnId: string, text: string, opts: { agentName: string | null; senderId: string }): Message {
    const existing = this.db.get("SELECT * FROM messages WHERE conversation_id = ? AND turn_id = ? AND sender_type = 'agent' ORDER BY rowid ASC LIMIT 1", conversationId, turnId);
    if (existing) {
      this.db.run('UPDATE messages SET content = content || ?, updated_at = ? WHERE id = ?', text, nowIso(), existing.id);
      return this.getMessage(String(existing.id))!;
    }
    return this.insertMessage({
      conversationId,
      senderType: 'agent',
      senderId: opts.senderId,
      agentName: opts.agentName,
      content: text,
      kind: 'text',
      turnId,
      externalMessageId: null,
      clientRequestId: null,
      threadId: null,
      metadata: null,
    }).message;
  }

  appendTextToMessageById(id: string, text: string): Message | null {
    if (!text) return this.getMessage(id);
    this.db.run('UPDATE messages SET content = content || ?, updated_at = ? WHERE id = ?', text, nowIso(), id);
    return this.getMessage(id);
  }

  getMessage(id: string): Message | null {
    const r = this.db.get('SELECT * FROM messages WHERE id = ?', id);
    return r ? this.rowToMessage(r) : null;
  }

  listMessages(conversationId: string, opts?: { beforeCreatedAt?: string; limit?: number }): Message[] {
    const limit = opts?.limit ?? 120;
    const rows = opts?.beforeCreatedAt
      ? this.db.all(
          'SELECT * FROM (SELECT *, rowid AS rid FROM messages WHERE conversation_id = ? AND created_at < ? ORDER BY rowid DESC LIMIT ?) ORDER BY rid ASC',
          conversationId,
          opts.beforeCreatedAt,
          limit,
        )
      : this.db.all('SELECT * FROM (SELECT *, rowid AS rid FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT ?) ORDER BY rid ASC', conversationId, limit);
    return rows.map((r) => this.rowToMessage(r));
  }

  countMessages(conversationId: string): number {
    const r = this.db.get('SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?', conversationId);
    return Number(r?.c ?? 0);
  }

  // Activities
  private rowToActivity(r: SqlRow): Activity {
    return {
      id: String(r.id),
      conversationId: String(r.conversation_id),
      kind: r.kind as Activity['kind'],
      externalId: (r.external_id as string | null) ?? null,
      title: String(r.title),
      status: String(r.status),
      payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  upsertActivity(input: { conversationId: string; kind: Activity['kind']; externalId: string | null; title: string; status: string; payload: Record<string, unknown> }): { activity: Activity; created: boolean } {
    const now = nowIso();
    if (input.externalId) {
      const existing = this.db.get('SELECT * FROM activities WHERE conversation_id = ? AND kind = ? AND external_id = ?', input.conversationId, input.kind, input.externalId);
      if (existing) {
        const prevPayload = parseJson<Record<string, unknown>>(existing.payload_json, {});
        const merged = { ...prevPayload, ...input.payload };
        this.db.run('UPDATE activities SET title=?, status=?, payload_json=?, updated_at=? WHERE id=?', input.title || existing.title, input.status || existing.status, JSON.stringify(merged), now, existing.id);
        return { activity: this.getActivity(String(existing.id))!, created: false };
      }
    }
    const id = newId();
    this.db.run(
      'INSERT INTO activities (id, conversation_id, kind, external_id, title, status, payload_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id,
      input.conversationId,
      input.kind,
      input.externalId,
      input.title,
      input.status,
      JSON.stringify(input.payload),
      now,
      now,
    );
    return { activity: this.getActivity(id)!, created: true };
  }

  getActivity(id: string): Activity | null {
    const r = this.db.get('SELECT * FROM activities WHERE id = ?', id);
    return r ? this.rowToActivity(r) : null;
  }

  listActivities(conversationId: string, limit = 200): Activity[] {
    return this.db
      .all('SELECT * FROM (SELECT *, rowid AS rid FROM activities WHERE conversation_id = ? ORDER BY rowid DESC LIMIT ?) ORDER BY rid ASC', conversationId, limit)
      .map((r) => this.rowToActivity(r));
  }

  // Engine sessions
  getEngineSession(conversationId: string, agentId: string): SqlRow | undefined {
    return this.db.get('SELECT * FROM engine_sessions WHERE conversation_id = ? AND agent_id = ?', conversationId, agentId);
  }

  getEngineSessionById(id: string): SqlRow | undefined {
    return this.db.get('SELECT * FROM engine_sessions WHERE id = ?', id);
  }

  upsertEngineSession(input: { id: string; projectId: string; agentId: string; conversationId: string; cwd: string; additionalDirectories?: string[]; externalSessionId?: string | null; engineVersion?: string | null; capabilities?: unknown; configOptions?: unknown; currentModeId?: string | null; state?: string }): void {
    const existing = this.db.get('SELECT id, created_at FROM engine_sessions WHERE id = ?', input.id);
    const now = nowIso();
    if (existing) {
      this.db.run(
        'UPDATE engine_sessions SET cwd=?, additional_dirs_json=COALESCE(?, additional_dirs_json), external_session_id=COALESCE(?, external_session_id), engine_version=COALESCE(?, engine_version), capabilities_json=COALESCE(?, capabilities_json), config_options_json=COALESCE(?, config_options_json), current_mode_id=COALESCE(?, current_mode_id), state=?, updated_at=? WHERE id=?',
        input.cwd,
        input.additionalDirectories !== undefined ? JSON.stringify(input.additionalDirectories) : null,
        input.externalSessionId ?? null,
        input.engineVersion ?? null,
        input.capabilities !== undefined ? JSON.stringify(input.capabilities) : null,
        input.configOptions !== undefined ? JSON.stringify(input.configOptions) : null,
        input.currentModeId ?? null,
        input.state ?? 'idle',
        now,
        input.id,
      );
    } else {
      this.db.run(
        'INSERT INTO engine_sessions (id, project_id, agent_id, conversation_id, external_session_id, cwd, additional_dirs_json, engine_version, capabilities_json, config_options_json, current_mode_id, state, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        input.id,
        input.projectId,
        input.agentId,
        input.conversationId,
        input.externalSessionId ?? null,
        input.cwd,
        JSON.stringify(input.additionalDirectories ?? []),
        input.engineVersion ?? null,
        input.capabilities !== undefined ? JSON.stringify(input.capabilities) : null,
        input.configOptions !== undefined ? JSON.stringify(input.configOptions) : null,
        input.currentModeId ?? null,
        input.state ?? 'idle',
        now,
        now,
      );
    }
  }

  setEngineSessionContextInitialized(id: string): void {
    this.db.run('UPDATE engine_sessions SET context_initialized = 1, updated_at = ? WHERE id = ?', nowIso(), id);
  }

  setEngineSessionState(id: string, state: string): void {
    this.db.run('UPDATE engine_sessions SET state = ?, updated_at = ? WHERE id = ?', state, nowIso(), id);
  }

  // Approvals
  private rowToApproval(r: SqlRow): Approval {
    return {
      id: String(r.id),
      projectId: (r.project_id as string | null) ?? '',
      conversationId: (r.conversation_id as string | null) ?? null,
      taskId: (r.task_id as string | null) ?? null,
      runId: (r.run_id as string | null) ?? null,
      engineSessionKey: String(r.engine_session_key),
      kind: r.kind as Approval['kind'],
      toolTitle: String(r.tool_title),
      toolKind: (r.tool_kind as string | null) ?? null,
      actionClass: String(r.action_class),
      description: String(r.description),
      command: (r.command as string | null) ?? null,
      locations: parseJson<string[]>(r.locations_json, []),
      argumentsSummary: String(r.arguments_summary),
      rawInput: r.raw_input_json ? parseJson<unknown>(r.raw_input_json, null) : undefined,
      options: parseJson<ApprovalOption[]>(r.options_json, []),
      questions: r.questions_json ? parseJson<Array<Record<string, unknown>>>(r.questions_json, []) : null,
      scope: String(r.scope),
      status: r.status as ApprovalStatus,
      decisionOptionId: (r.decision_option_id as string | null) ?? null,
      decisionData: r.decision_data_json ? parseJson<Record<string, unknown>>(r.decision_data_json, {}) : null,
      digest: String(r.digest),
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      decidedAt: (r.decided_at as string | null) ?? null,
    };
  }

  insertApproval(input: Omit<Approval, 'createdAt' | 'decidedAt' | 'status' | 'decisionOptionId' | 'decisionData'> & { status?: ApprovalStatus; decisionOptionId?: string | null; decisionData?: Record<string, unknown> | null }): Approval {
    const now = nowIso();
    this.db.run(
      `INSERT INTO approvals (id, project_id, conversation_id, task_id, run_id, engine_session_key, kind, tool_title, tool_kind, action_class, description, command, locations_json, arguments_summary, raw_input_json, options_json, questions_json, scope, status, decision_option_id, decision_data_json, digest, created_at, expires_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      input.id,
      input.projectId,
      input.conversationId,
      input.taskId,
      input.runId,
      input.engineSessionKey,
      input.kind,
      input.toolTitle,
      input.toolKind,
      input.actionClass,
      input.description,
      input.command,
      JSON.stringify(input.locations),
      input.argumentsSummary,
      input.rawInput !== undefined ? JSON.stringify(input.rawInput) : null,
      JSON.stringify(input.options),
      input.questions ? JSON.stringify(input.questions) : null,
      input.scope,
      input.status ?? 'pending',
      input.decisionOptionId ?? null,
      input.decisionData ? JSON.stringify(input.decisionData) : null,
      input.digest,
      now,
      input.expiresAt,
    );
    return this.getApproval(input.id)!;
  }

  getApproval(id: string): Approval | null {
    const r = this.db.get('SELECT * FROM approvals WHERE id = ?', id);
    return r ? this.rowToApproval(r) : null;
  }

  listApprovals(opts?: { projectId?: string; status?: ApprovalStatus; limit?: number }): Approval[] {
    const limit = opts?.limit ?? 200;
    if (opts?.status && opts?.projectId) {
      return this.db.all('SELECT * FROM approvals WHERE status = ? AND project_id = ? ORDER BY created_at DESC LIMIT ?', opts.status, opts.projectId, limit).map((r) => this.rowToApproval(r));
    }
    if (opts?.status) return this.db.all('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?', opts.status, limit).map((r) => this.rowToApproval(r));
    if (opts?.projectId) return this.db.all('SELECT * FROM approvals WHERE project_id = ? ORDER BY created_at DESC LIMIT ?', opts.projectId, limit).map((r) => this.rowToApproval(r));
    return this.db.all('SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?', limit).map((r) => this.rowToApproval(r));
  }

  decideApprovalAtomic(id: string, digest: string, decision: { status: ApprovalStatus; optionId?: string | null; data?: Record<string, unknown> | null }): Approval {
    return this.db.tx(() => {
      const row = this.db.get('SELECT * FROM approvals WHERE id = ?', id);
      if (!row) throw new AppError('APPROVAL_NOT_FOUND', 'Approval request no longer exists');
      const cur = this.rowToApproval(row);
      if (cur.status !== 'pending') throw new AppError('APPROVAL_ALREADY_DECIDED', `Approval is already ${cur.status}`);
      if (new Date(cur.expiresAt).getTime() <= Date.now()) {
        this.db.run("UPDATE approvals SET status='expired', decided_at=? WHERE id=? AND status='pending'", nowIso(), id);
        throw new AppError('APPROVAL_EXPIRED', 'Approval request has expired');
      }
      if (cur.digest !== digest) throw new AppError('APPROVAL_DIGEST_MISMATCH', 'Approval digest mismatch; request changed');
      if (decision.status === 'approved' && cur.kind === 'permission') {
        const valid = cur.options.some((o) => o.optionId === decision.optionId);
        if (!valid || !decision.optionId) throw new AppError('INVALID_APPROVAL_OPTION', 'Selected option is not offered by this permission request');
      }
      this.db.run(
        'UPDATE approvals SET status=?, decision_option_id=?, decision_data_json=?, decided_at=? WHERE id=? AND status=?',
        decision.status,
        decision.optionId ?? null,
        decision.data ? JSON.stringify(decision.data) : null,
        nowIso(),
        id,
        'pending',
      );
      return this.getApproval(id)!;
    });
  }

  expireApproval(id: string, status: ApprovalStatus = 'cancelled'): Approval | null {
    this.db.run("UPDATE approvals SET status=?, decided_at=? WHERE id=? AND status='pending'", status, nowIso(), id);
    return this.getApproval(id);
  }

  expireAllPendingApprovals(reason: string): Approval[] {
    const pending = this.listApprovals({ status: 'pending' });
    for (const p of pending) this.expireApproval(p.id, 'cancelled');
    void reason;
    return pending;
  }

  // Tasks & runs
  private rowToTask(r: SqlRow): Task {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      agentId: String(r.agent_id),
      conversationId: (r.conversation_id as string | null) ?? null,
      parentId: (r.parent_id as string | null) ?? null,
      rootId: String(r.root_id),
      brief: String(r.brief),
      priority: Number(r.priority),
      status: r.status as TaskStatus,
      attempt: Number(r.attempt),
      repoId: (r.repo_id as string | null) ?? null,
      worktreeId: (r.worktree_id as string | null) ?? null,
      depth: Number(r.depth),
      clientRequestId: (r.client_request_id as string | null) ?? null,
      resultSummary: (r.result_summary as string | null) ?? null,
      error: (r.error as string | null) ?? null,
      blockedReason: (r.blocked_reason as string | null) ?? null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      startedAt: (r.started_at as string | null) ?? null,
      finishedAt: (r.finished_at as string | null) ?? null,
    };
  }

  createTask(input: Partial<Task> & { projectId: string; agentId: string; brief: string; dependsOnIds?: string[] }): Task {
    const id = input.id ?? newId();
    const now = nowIso();
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO tasks (id, project_id, agent_id, conversation_id, parent_id, root_id, brief, priority, status, attempt, repo_id, worktree_id, depth, client_request_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        id,
        input.projectId,
        input.agentId,
        input.conversationId ?? null,
        input.parentId ?? null,
        input.rootId ?? input.parentId ?? id,
        input.brief,
        input.priority ?? 50,
        input.status ?? 'QUEUED',
        input.attempt ?? 1,
        input.repoId ?? null,
        input.worktreeId ?? null,
        input.depth ?? 0,
        input.clientRequestId ?? null,
        now,
        now,
      );
      for (const dep of input.dependsOnIds ?? []) {
        this.db.run('INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_id) VALUES (?,?)', id, dep);
      }
    });
    return this.getTask(id)!;
  }

  getTask(id: string): Task | null {
    const r = this.db.get('SELECT * FROM tasks WHERE id = ?', id);
    return r ? this.rowToTask(r) : null;
  }

  listTasks(opts?: { projectId?: string; statuses?: TaskStatus[]; agentId?: string; limit?: number }): Task[] {
    let sql = 'SELECT * FROM tasks WHERE 1=1';
    const params: unknown[] = [];
    if (opts?.projectId) {
      sql += ' AND project_id = ?';
      params.push(opts.projectId);
    }
    if (opts?.statuses && opts.statuses.length) {
      sql += ` AND status IN (${opts.statuses.map(() => '?').join(',')})`;
      params.push(...opts.statuses);
    }
    if (opts?.agentId) {
      sql += ' AND agent_id = ?';
      params.push(opts.agentId);
    }
    sql += ' ORDER BY CASE status WHEN \'WAITING_FOR_APPROVAL\' THEN 0 WHEN \'WAITING_FOR_USER\' THEN 1 WHEN \'RUNNING\' THEN 2 WHEN \'NEEDS_REVIEW\' THEN 3 ELSE 4 END, priority DESC, created_at DESC LIMIT ?';
    params.push(opts?.limit ?? 300);
    return this.db.all(sql, ...params).map((r) => this.rowToTask(r));
  }

  updateTask(id: string, patch: Partial<Pick<Task, 'status' | 'resultSummary' | 'error' | 'blockedReason' | 'startedAt' | 'finishedAt' | 'worktreeId' | 'conversationId' | 'priority' | 'attempt'>>): Task {
    const cur = this.getTask(id);
    if (!cur) throw new AppError('NOT_FOUND', 'Task not found');
    this.db.run(
      'UPDATE tasks SET status=?, result_summary=?, error=?, blocked_reason=?, started_at=?, finished_at=?, worktree_id=?, conversation_id=?, priority=?, attempt=?, updated_at=? WHERE id=?',
      patch.status ?? cur.status,
      patch.resultSummary === undefined ? cur.resultSummary : patch.resultSummary,
      patch.error === undefined ? cur.error : patch.error,
      patch.blockedReason === undefined ? cur.blockedReason : patch.blockedReason,
      patch.startedAt === undefined ? cur.startedAt : patch.startedAt,
      patch.finishedAt === undefined ? cur.finishedAt : patch.finishedAt,
      patch.worktreeId === undefined ? cur.worktreeId : patch.worktreeId,
      patch.conversationId === undefined ? cur.conversationId : patch.conversationId,
      patch.priority ?? cur.priority,
      patch.attempt ?? cur.attempt,
      nowIso(),
      id,
    );
    return this.getTask(id)!;
  }

  taskDeps(taskId: string): string[] {
    return this.db.all('SELECT depends_on_id FROM task_dependencies WHERE task_id = ?', taskId).map((r) => String(r.depends_on_id));
  }

  setTaskDeps(taskId: string, dependsOnIds: string[]): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM task_dependencies WHERE task_id = ?', taskId);
      for (const d of dependsOnIds) {
        if (d !== taskId) this.db.run('INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_id) VALUES (?,?)', taskId, d);
      }
    });
  }

  countActiveChildren(parentId: string): number {
    const r = this.db.get("SELECT COUNT(*) AS c FROM tasks WHERE parent_id = ? AND status NOT IN ('COMPLETED','FAILED','CANCELLED')", parentId);
    return Number(r?.c ?? 0);
  }

  createRun(input: { taskId: string | null; engineSessionId: string; conversationId?: string | null; attempt?: number }): Run {
    const id = newId();
    this.db.run(
      'INSERT INTO runs (id, task_id, engine_session_id, conversation_id, attempt, status, started_at) VALUES (?,?,?,?,?,?,?)',
      id,
      input.taskId,
      input.engineSessionId,
      input.conversationId ?? null,
      input.attempt ?? 1,
      'running',
      nowIso(),
    );
    return this.getRun(id)!;
  }

  getRun(id: string): Run | null {
    const r = this.db.get('SELECT * FROM runs WHERE id = ?', id);
    return r ? this.rowToRun(r) : null;
  }

  private rowToRun(r: SqlRow): Run {
    return {
      id: String(r.id),
      taskId: (r.task_id as string | null) ?? null,
      engineSessionId: String(r.engine_session_id),
      attempt: Number(r.attempt),
      status: r.status as Run['status'],
      stopReason: (r.stop_reason as string | null) ?? null,
      sideEffectState: r.side_effect_state as Run['sideEffectState'],
      startedAt: String(r.started_at),
      finishedAt: (r.finished_at as string | null) ?? null,
    };
  }

  finishRun(id: string, status: Run['status'], stopReason: string | null, sideEffectState: Run['sideEffectState'] = 'unknown'): void {
    this.db.run('UPDATE runs SET status=?, stop_reason=?, side_effect_state=?, finished_at=? WHERE id=?', status, stopReason, sideEffectState, nowIso(), id);
  }

  listRunsForTask(taskId: string): Run[] {
    return this.db.all('SELECT * FROM runs WHERE task_id = ? ORDER BY started_at DESC', taskId).map((r) => this.rowToRun(r));
  }

  listActiveRuns(): Array<Run & { conversationId: string | null }> {
    return this.db
      .all("SELECT * FROM runs WHERE status IN ('running', 'waiting_approval') ORDER BY started_at DESC")
      .map((r) => ({ ...this.rowToRun(r), conversationId: (r.conversation_id as string | null) ?? null }));
  }

  reconcileInterruptedOnStartup(): { tasks: Task[]; runs: number } {
    return this.db.tx(() => {
      const activeTasks = this.listTasks({ statuses: ['RUNNING', 'CANCEL_REQUESTED', 'WAITING_FOR_APPROVAL'], limit: 1000 });
      for (const t of activeTasks) {
        this.updateTask(t.id, { status: 'INTERRUPTED', error: 'App restarted before task completion; side effects are uncertain. Review before retry.' });
      }
      const activeRuns = this.listActiveRuns();
      for (const r of activeRuns) {
        this.finishRun(r.id, 'interrupted', 'process_lost', 'unknown');
      }
      this.expireAllPendingApprovals('restart');
      return { tasks: activeTasks, runs: activeRuns.length };
    });
  }

  // Worktrees & artifacts
  private rowToWorktree(r: SqlRow): Worktree {
    return {
      id: String(r.id),
      repoId: String(r.repo_id),
      taskId: (r.task_id as string | null) ?? null,
      path: String(r.path),
      branch: String(r.branch),
      baseCommit: String(r.base_commit),
      status: r.status as Worktree['status'],
      createdAt: String(r.created_at),
    };
  }

  createWorktree(input: { repoId: string; taskId?: string | null; path: string; branch: string; baseCommit: string }): Worktree {
    const id = newId();
    this.db.run('INSERT INTO worktrees (id, repo_id, task_id, path, branch, base_commit, status, created_at) VALUES (?,?,?,?,?,?,?,?)', id, input.repoId, input.taskId ?? null, input.path, input.branch, input.baseCommit, 'active', nowIso());
    return this.getWorktree(id)!;
  }

  getWorktree(id: string): Worktree | null {
    const r = this.db.get('SELECT * FROM worktrees WHERE id = ?', id);
    return r ? this.rowToWorktree(r) : null;
  }

  listWorktrees(opts?: { repoId?: string; projectId?: string }): Worktree[] {
    if (opts?.repoId) return this.db.all('SELECT * FROM worktrees WHERE repo_id = ? ORDER BY created_at DESC', opts.repoId).map((r) => this.rowToWorktree(r));
    return this.db.all('SELECT w.* FROM worktrees w JOIN repositories r ON r.id = w.repo_id WHERE (? IS NULL OR r.project_id = ?) ORDER BY w.created_at DESC', opts?.projectId ?? null, opts?.projectId ?? null).map((r) => this.rowToWorktree(r));
  }

  updateWorktreeStatus(id: string, status: Worktree['status']): void {
    this.db.run('UPDATE worktrees SET status = ? WHERE id = ?', status, id);
  }

  deleteWorktreeRecord(id: string): void {
    this.db.run('DELETE FROM worktrees WHERE id = ?', id);
  }

  insertArtifact(input: Omit<Artifact, 'id' | 'createdAt'>): Artifact {
    const id = newId();
    this.db.run(
      'INSERT INTO artifacts (id, project_id, conversation_id, task_id, name, canonical_path, content_type, size_bytes, sha256, provenance, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id,
      input.projectId,
      input.conversationId,
      input.taskId,
      input.name,
      input.canonicalPath,
      input.contentType,
      input.sizeBytes,
      input.sha256,
      input.provenance,
      nowIso(),
    );
    return this.getArtifact(id)!;
  }

  getArtifact(id: string): Artifact | null {
    const r = this.db.get('SELECT * FROM artifacts WHERE id = ?', id);
    if (!r) return null;
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      conversationId: (r.conversation_id as string | null) ?? null,
      taskId: (r.task_id as string | null) ?? null,
      name: String(r.name),
      canonicalPath: String(r.canonical_path),
      contentType: String(r.content_type),
      sizeBytes: Number(r.size_bytes),
      sha256: String(r.sha256),
      provenance: String(r.provenance),
      createdAt: String(r.created_at),
    };
  }

  listArtifacts(opts?: { projectId?: string; conversationId?: string; taskId?: string }): Artifact[] {
    return this.db
      .all(
        'SELECT * FROM artifacts WHERE (? IS NULL OR project_id = ?) AND (? IS NULL OR conversation_id = ?) AND (? IS NULL OR task_id = ?) ORDER BY created_at DESC LIMIT 300',
        opts?.projectId ?? null,
        opts?.projectId ?? null,
        opts?.conversationId ?? null,
        opts?.conversationId ?? null,
        opts?.taskId ?? null,
        opts?.taskId ?? null,
      )
      .map((r) => this.getArtifact(String(r.id))!);
  }

  deleteArtifact(id: string): void {
    this.db.run('DELETE FROM artifacts WHERE id = ?', id);
  }

  // Memory + FTS
  private rowToMemory(r: SqlRow): MemoryEntry {
    return {
      id: String(r.id),
      ownerType: r.owner_type as MemoryScopeType,
      ownerId: String(r.owner_id),
      projectId: String(r.project_id),
      body: String(r.body),
      title: String(r.title ?? ''),
      sourceRef: (r.source_ref as string | null) ?? null,
      visibility: r.visibility as MemoryEntry['visibility'],
      state: r.state as MemoryEntry['state'],
      revision: Number(r.revision),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  createMemory(input: { ownerType: MemoryScopeType; ownerId: string; projectId: string; body: string; title?: string; sourceRef?: string | null; visibility?: MemoryEntry['visibility']; state?: MemoryEntry['state'] }): MemoryEntry {
    const id = newId();
    const now = nowIso();
    this.db.tx(() => {
      this.db.run(
        'INSERT INTO memory_entries (id, owner_type, owner_id, project_id, body, title, source_ref, visibility, state, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        id,
        input.ownerType,
        input.ownerId,
        input.projectId,
        input.body,
        input.title ?? '',
        input.sourceRef ?? null,
        input.visibility ?? 'private',
        input.state ?? 'confirmed',
        now,
        now,
      );
      this.db.run('INSERT INTO memory_fts (body, title, memory_id, project_id, owner_type, owner_id) VALUES (?,?,?,?,?,?)', input.body, input.title ?? '', id, input.projectId, input.ownerType, input.ownerId);
    });
    return this.getMemory(id)!;
  }

  getMemory(id: string): MemoryEntry | null {
    const r = this.db.get('SELECT * FROM memory_entries WHERE id = ?', id);
    return r ? this.rowToMemory(r) : null;
  }

  listMemories(opts: { projectId: string; ownerType?: MemoryScopeType; state?: MemoryEntry['state']; query?: string; limit?: number }): MemoryEntry[] {
    const limit = opts.limit ?? 200;
    if (opts.query && opts.query.trim()) {
      const ftsQuery = opts.query
        .split(/\s+/)
        .filter(Boolean)
        .map((tok) => `"${tok.replace(/"/g, '')}"`)
        .join(' OR ');
      const rows = this.db.all(
        `SELECT e.* FROM memory_fts f JOIN memory_entries e ON e.id = f.memory_id
         WHERE memory_fts MATCH ? AND e.project_id = ?
         AND (? IS NULL OR e.owner_type = ?)
         AND (? IS NULL OR e.state = ?)
         ORDER BY rank LIMIT ?`,
        ftsQuery,
        opts.projectId,
        opts.ownerType ?? null,
        opts.ownerType ?? null,
        opts.state ?? null,
        opts.state ?? null,
        limit,
      );
      return rows.map((r) => this.rowToMemory(r));
    }
    return this.db
      .all(
        'SELECT * FROM memory_entries WHERE project_id = ? AND (? IS NULL OR owner_type = ?) AND (? IS NULL OR state = ?) ORDER BY updated_at DESC LIMIT ?',
        opts.projectId,
        opts.ownerType ?? null,
        opts.ownerType ?? null,
        opts.state ?? null,
        opts.state ?? null,
        limit,
      )
      .map((r) => this.rowToMemory(r));
  }

  updateMemory(id: string, patch: { body?: string; title?: string; state?: MemoryEntry['state'] }): MemoryEntry {
    const cur = this.getMemory(id);
    if (!cur) throw new AppError('NOT_FOUND', 'Memory entry not found');
    this.db.tx(() => {
      this.db.run(
        'UPDATE memory_entries SET body=?, title=?, state=?, revision=?, updated_at=? WHERE id=?',
        patch.body ?? cur.body,
        patch.title ?? cur.title,
        patch.state ?? cur.state,
        cur.revision + 1,
        nowIso(),
        id,
      );
      this.db.run('DELETE FROM memory_fts WHERE memory_id = ?', id);
      this.db.run('INSERT INTO memory_fts (body, title, memory_id, project_id, owner_type, owner_id) VALUES (?,?,?,?,?,?)', patch.body ?? cur.body, patch.title ?? cur.title, id, cur.projectId, cur.ownerType, cur.ownerId);
    });
    return this.getMemory(id)!;
  }

  deleteMemory(id: string): void {
    this.db.tx(() => {
      this.db.run('DELETE FROM memory_entries WHERE id = ?', id);
      this.db.run('DELETE FROM memory_fts WHERE memory_id = ?', id);
    });
  }

  /** Relevant confirmed memories visible to an agent: private agent-owned, project-shared for this project, or user-scoped. */
  retrieveContextMemories(projectId: string, agentId: string, queryText: string, maxChars = 6000): MemoryEntry[] {
    const terms = queryText
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3)
      .slice(0, 12);
    let pool: MemoryEntry[];
    if (terms.length > 0) {
      const ftsQuery = terms.map((t) => `"${t}"`).join(' OR ');
      pool = this.db
        .all("SELECT e.* FROM memory_fts f JOIN memory_entries e ON e.id = f.memory_id WHERE memory_fts MATCH ? AND (e.project_id = ? OR (e.owner_type = 'user' AND e.visibility = 'user')) AND e.state = ? ORDER BY rank LIMIT 40", ftsQuery, projectId, 'confirmed')
        .map((r) => this.rowToMemory(r));
    } else {
      pool = this.db
        .all("SELECT * FROM memory_entries WHERE (project_id = ? OR (owner_type = 'user' AND visibility = 'user')) AND state = ? ORDER BY updated_at DESC LIMIT 40", projectId, 'confirmed')
        .map((r) => this.rowToMemory(r));
    }
    const visible = pool.filter((m) => {
      if (m.state !== 'confirmed') return false;
      // Explicit user-visibility memories are cross-project; everything else stays in its own project.
      if (m.ownerType === 'user' && m.visibility === 'user') return true;
      if (m.projectId !== projectId) return false;
      if (m.ownerType === 'agent') return m.ownerId === agentId && m.visibility === 'private';
      if (m.ownerType === 'user') return m.visibility !== 'private';
      return m.ownerType === 'project';
    });
    const out: MemoryEntry[] = [];
    let total = 0;
    for (const m of visible) {
      if (total + m.body.length > maxChars) continue;
      out.push(m);
      total += m.body.length;
    }
    return out;
  }

  // Routines
  private rowToRoutine(r: SqlRow): Routine {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      agentId: String(r.agent_id),
      name: String(r.name),
      prompt: String(r.prompt),
      cron: String(r.cron),
      timezone: String(r.timezone),
      enabled: toBool(r.enabled),
      missedPolicy: r.missed_policy as Routine['missedPolicy'],
      cooldownMinutes: Number(r.cooldown_minutes),
      maxRunMinutes: Number(r.max_run_minutes),
      maxCostTokens: (r.max_cost_tokens as number | null) ?? null,
      nextAt: (r.next_at as string | null) ?? null,
      lastRunAt: (r.last_run_at as string | null) ?? null,
      lastStatus: (r.last_status as string | null) ?? null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  createRoutine(input: Omit<Routine, 'id' | 'createdAt' | 'updatedAt' | 'lastRunAt' | 'lastStatus'>): Routine {
    const id = newId();
    const now = nowIso();
    this.db.run(
      'INSERT INTO routines (id, project_id, agent_id, name, prompt, cron, timezone, enabled, missed_policy, cooldown_minutes, max_run_minutes, max_cost_tokens, next_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      id,
      input.projectId,
      input.agentId,
      input.name,
      input.prompt,
      input.cron,
      input.timezone,
      fromBool(input.enabled),
      input.missedPolicy,
      input.cooldownMinutes,
      input.maxRunMinutes,
      input.maxCostTokens,
      input.nextAt,
      now,
      now,
    );
    return this.getRoutine(id)!;
  }

  getRoutine(id: string): Routine | null {
    const r = this.db.get('SELECT * FROM routines WHERE id = ?', id);
    return r ? this.rowToRoutine(r) : null;
  }

  listRoutines(projectId?: string): Routine[] {
    const rows = projectId ? this.db.all('SELECT * FROM routines WHERE project_id = ? ORDER BY created_at DESC', projectId) : this.db.all('SELECT * FROM routines ORDER BY created_at DESC');
    return rows.map((r) => this.rowToRoutine(r));
  }

  updateRoutine(id: string, patch: Partial<Omit<Routine, 'id' | 'createdAt'>>): Routine {
    const cur = this.getRoutine(id);
    if (!cur) throw new AppError('NOT_FOUND', 'Routine not found');
    this.db.run(
      'UPDATE routines SET name=?, prompt=?, cron=?, timezone=?, enabled=?, missed_policy=?, cooldown_minutes=?, max_run_minutes=?, max_cost_tokens=?, next_at=?, last_run_at=?, last_status=?, updated_at=? WHERE id=?',
      patch.name ?? cur.name,
      patch.prompt ?? cur.prompt,
      patch.cron ?? cur.cron,
      patch.timezone ?? cur.timezone,
      fromBool(patch.enabled ?? cur.enabled),
      patch.missedPolicy ?? cur.missedPolicy,
      patch.cooldownMinutes ?? cur.cooldownMinutes,
      patch.maxRunMinutes ?? cur.maxRunMinutes,
      patch.maxCostTokens === undefined ? cur.maxCostTokens : patch.maxCostTokens,
      patch.nextAt === undefined ? cur.nextAt : patch.nextAt,
      patch.lastRunAt === undefined ? cur.lastRunAt : patch.lastRunAt,
      patch.lastStatus === undefined ? cur.lastStatus : patch.lastStatus,
      nowIso(),
      id,
    );
    return this.getRoutine(id)!;
  }

  deleteRoutine(id: string): void {
    this.db.run('DELETE FROM routines WHERE id = ?', id);
  }

  recordRoutineRun(input: { routineId: string; scheduledAt: string; taskId: string | null; status: RoutineRun['status']; reason?: string | null }): { run: RoutineRun | null; duplicate: boolean } {
    try {
      const id = newId();
      this.db.run('INSERT INTO routine_runs (id, routine_id, scheduled_at, task_id, status, reason, created_at) VALUES (?,?,?,?,?,?,?)', id, input.routineId, input.scheduledAt, input.taskId, input.status, input.reason ?? null, nowIso());
      return { run: this.getRoutineRun(id), duplicate: false };
    } catch (err) {
      if (String((err as Error).message).includes('UNIQUE constraint failed')) {
        return { run: null, duplicate: true };
      }
      throw err;
    }
  }

  private getRoutineRun(id: string): RoutineRun {
    const r = this.db.get('SELECT * FROM routine_runs WHERE id = ?', id)!;
    return { id: String(r.id), routineId: String(r.routine_id), scheduledAt: String(r.scheduled_at), taskId: (r.task_id as string | null) ?? null, status: r.status as RoutineRun['status'], reason: (r.reason as string | null) ?? null, createdAt: String(r.created_at) };
  }

  listRoutineRuns(opts?: { routineId?: string; limit?: number }): RoutineRun[] {
    const rows = opts?.routineId ? this.db.all('SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY scheduled_at DESC LIMIT ?', opts.routineId, opts.limit ?? 50) : this.db.all('SELECT * FROM routine_runs ORDER BY scheduled_at DESC LIMIT ?', opts?.limit ?? 50);
    return rows.map((r) => ({ id: String(r.id), routineId: String(r.routine_id), scheduledAt: String(r.scheduled_at), taskId: (r.task_id as string | null) ?? null, status: r.status as RoutineRun['status'], reason: (r.reason as string | null) ?? null, createdAt: String(r.created_at) }));
  }

  // MCP servers & skill install tracking
  private rowToMcp(r: SqlRow): McpServerDef {
    return {
      id: String(r.id),
      name: String(r.name),
      scope: r.scope as McpServerDef['scope'],
      projectId: (r.project_id as string | null) ?? null,
      transport: parseJson<McpTransport>(r.transport_json, { type: 'stdio', command: '', args: [], env: {} }),
      enabled: toBool(r.enabled),
      trusted: toBool(r.trusted),
      lastStatus: r.last_status as McpServerDef['lastStatus'],
      lastError: (r.last_error as string | null) ?? null,
      tools: parseJson<McpServerDef['tools']>(r.tools_json, []),
      updatedAt: String(r.updated_at),
    };
  }

  listMcpServers(projectId?: string): McpServerDef[] {
    return this.db.all('SELECT * FROM mcp_servers WHERE scope = ? OR project_id = ? OR project_id IS NULL ORDER BY name', 'global', projectId ?? '').map((r) => this.rowToMcp(r));
  }

  getMcpServer(id: string): McpServerDef | null {
    const r = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', id);
    return r ? this.rowToMcp(r) : null;
  }

  upsertMcpServer(input: Omit<McpServerDef, 'updatedAt'>): McpServerDef {
    this.db.run(
      `INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, scope=excluded.scope, project_id=excluded.project_id, transport_json=excluded.transport_json, enabled=excluded.enabled, trusted=excluded.trusted, last_status=excluded.last_status, last_error=excluded.last_error, tools_json=excluded.tools_json, updated_at=excluded.updated_at`,
      input.id,
      input.name,
      input.scope,
      input.projectId,
      JSON.stringify(input.transport),
      fromBool(input.enabled),
      fromBool(input.trusted),
      input.lastStatus,
      input.lastError,
      JSON.stringify(input.tools),
      nowIso(),
    );
    return this.getMcpServer(input.id)!;
  }

  deleteMcpServer(id: string): void {
    this.db.run('DELETE FROM mcp_servers WHERE id = ?', id);
  }

  putSecretBlob(ref: string, ciphertext: string): void {
    const now = nowIso();
    this.db.run(
      'INSERT INTO secret_blobs (ref, ciphertext, created_at, updated_at) VALUES (?,?,?,?) ON CONFLICT(ref) DO UPDATE SET ciphertext=excluded.ciphertext, updated_at=excluded.updated_at',
      ref,
      ciphertext,
      now,
      now,
    );
  }

  getSecretBlob(ref: string): string | null {
    const r = this.db.get('SELECT ciphertext FROM secret_blobs WHERE ref = ?', ref);
    return r ? String(r.ciphertext) : null;
  }

  deleteSecretBlob(ref: string): void {
    this.db.run('DELETE FROM secret_blobs WHERE ref = ?', ref);
  }

  deleteSecretBlobsForRefs(refs: string[]): void {
    for (const ref of refs) this.deleteSecretBlob(ref);
  }

  claimRoutineRun(input: {
    routineId: string;
    scheduledAt: string;
    nextAt: string | null;
    status: 'started' | 'skipped' | 'missed';
    reason?: string | null;
  }): { claimed: boolean; duplicate: boolean } {
    return this.db.tx(() => {
      const id = newId();
      try {
        this.db.run(
          'INSERT INTO routine_runs (id, routine_id, scheduled_at, task_id, status, reason, created_at) VALUES (?,?,?,?,?,?,?)',
          id,
          input.routineId,
          input.scheduledAt,
          null,
          input.status,
          input.reason ?? null,
          nowIso(),
        );
      } catch (err) {
        if (String((err as Error).message).includes('UNIQUE constraint failed')) return { claimed: false, duplicate: true };
        throw err;
      }
      if (input.status === 'started') {
        this.db.run('UPDATE routines SET next_at = ?, last_status = ?, updated_at = ? WHERE id = ?', input.nextAt, 'started', nowIso(), input.routineId);
      } else {
        this.db.run('UPDATE routines SET next_at = ?, last_status = ?, updated_at = ? WHERE id = ?', input.nextAt, input.status, nowIso(), input.routineId);
      }
      return { claimed: true, duplicate: false };
    });
  }

  attachRoutineRunTask(routineId: string, scheduledAt: string, taskId: string): void {
    this.db.run('UPDATE routine_runs SET task_id = ? WHERE routine_id = ? AND scheduled_at = ? AND (task_id IS NULL OR task_id = ?)', taskId, routineId, scheduledAt, taskId);
  }

  getTaskByClientRequestId(projectId: string, clientRequestId: string): Task | null {
    const r = this.db.get('SELECT * FROM tasks WHERE project_id = ? AND client_request_id = ? ORDER BY created_at DESC LIMIT 1', projectId, clientRequestId);
    return r ? this.rowToTask(r) : null;
  }

  listChildTasks(parentId: string, projectId: string, limit = 500): Task[] {
    return this.db.all('SELECT * FROM tasks WHERE parent_id = ? AND project_id = ? ORDER BY created_at ASC, id ASC LIMIT ?', parentId, projectId, limit).map((r) => this.rowToTask(r));
  }

  reconcileInterruptedTaskPreparations(): number {
    const rows = this.db.all("SELECT id FROM tasks WHERE status = 'WAITING_FOR_USER' AND blocked_reason = 'WORKTREE_PREPARING'");
    if (!rows.length) return 0;
    const now = nowIso();
    return this.db.tx(() => {
      for (const r of rows) {
        this.db.run(
          "UPDATE tasks SET status = 'INTERRUPTED', blocked_reason = NULL, error = ?, finished_at = ?, updated_at = ? WHERE id = ?",
          'Task preparation was interrupted by restart before completion; not replayed automatically. Review any linked worktree before retrying.',
          now,
          now,
          String(r.id),
        );
      }
      return rows.length;
    });
  }

  /** Reconciles any routine_runs still marked 'started' at startup using durable occurrence/task identity. Never replays jobs. */
  reconcileInterruptedRoutineClaims(): { reconciled: number } {
    const rows = this.db.all("SELECT id, routine_id, scheduled_at, task_id FROM routine_runs WHERE status = 'started'");
    if (!rows.length) return { reconciled: 0 };
    const now = nowIso();
    return this.db.tx(() => {
      let count = 0;
      for (const row of rows) {
        const rid = String(row.routine_id);
        const scheduledAt = String(row.scheduled_at);
        let taskId = row.task_id ? String(row.task_id) : null;
        if (!taskId) {
          const found = this.db.get(
            'SELECT t.id AS id FROM tasks t JOIN routines r ON r.id = ? WHERE t.project_id = r.project_id AND t.client_request_id = ? LIMIT 1',
            rid,
            `routine-occ:${rid}:${scheduledAt}`,
          );
          if (found) taskId = String(found.id);
        }
        const reason = taskId
          ? 'Interrupted by restart; reconciled with existing task and not replayed automatically'
          : 'Interrupted by restart before task creation; not replayed automatically';
        if (taskId) {
          this.db.run('UPDATE routine_runs SET task_id = ? WHERE id = ?', taskId, String(row.id));
          const tRow = this.db.get('SELECT status, blocked_reason FROM tasks WHERE id = ?', taskId);
          const tStatus = tRow ? String(tRow.status) : '';
          if (['QUEUED', 'RUNNING', 'CANCEL_REQUESTED', 'WAITING_FOR_APPROVAL'].includes(tStatus) || (tStatus === 'WAITING_FOR_USER' && tRow && tRow.blocked_reason === 'WORKTREE_PREPARING')) {
            this.db.run("UPDATE tasks SET status = 'INTERRUPTED', blocked_reason = NULL, error = ?, finished_at = ?, updated_at = ? WHERE id = ?", 'Routine run interrupted by restart; not replayed automatically', now, now, taskId);
          }
        }
        this.db.run("UPDATE routine_runs SET status = 'cancelled', reason = ? WHERE id = ? AND status = 'started'", reason, String(row.id));
        this.db.run("UPDATE routines SET last_status = 'cancelled', updated_at = ? WHERE id = ?", now, rid);
        count++;
      }
      return { reconciled: count };
    });
  }

  failRoutineRunOccurrence(routineId: string, scheduledAt: string, reason: string, status: 'failed' | 'cancelled' | 'skipped' = 'failed'): boolean {
    const updated = this.db.run(
      'UPDATE routine_runs SET status = ?, reason = ? WHERE routine_id = ? AND scheduled_at = ? AND status = ?',
      status,
      reason.slice(0, 400),
      routineId,
      scheduledAt,
      'started',
    );
    const changes = Number((updated as { changes?: number } | undefined)?.changes ?? 0);
    if (changes > 0) {
      this.db.run('UPDATE routines SET last_status = ?, updated_at = ? WHERE id = ?', status, nowIso(), routineId);
    }
    return changes > 0;
  }

  setArtifactsTaskId(artifactIds: string[], taskId: string): void {
    for (const id of artifactIds) {
      this.db.run('UPDATE artifacts SET task_id = ? WHERE id = ? AND project_id = (SELECT project_id FROM tasks WHERE id = ?)', taskId, id, taskId);
    }
  }

  recordSkillInstall(input: { skillName: string; scope: string; projectId?: string | null; targetPath: string }): void {
    this.db.run('INSERT OR REPLACE INTO skill_installs (id, skill_name, scope, project_id, target_path, created_at) VALUES (?,?,?,?,?,?)', newId(), input.skillName, input.scope, input.projectId ?? null, input.targetPath, nowIso());
  }

  listSkillInstalls(projectId?: string): Array<{ id: string; skillName: string; scope: string; projectId: string | null; targetPath: string }> {
    const rows = this.db.all('SELECT * FROM skill_installs WHERE (? IS NULL OR project_id = ?) ORDER BY created_at DESC', projectId ?? null, projectId ?? null);
    return rows.map((r) => ({ id: String(r.id), skillName: String(r.skill_name), scope: String(r.scope), projectId: (r.project_id as string | null) ?? null, targetPath: String(r.target_path) }));
  }

  removeSkillInstall(targetPath: string): void {
    this.db.run('DELETE FROM skill_installs WHERE target_path = ?', targetPath);
  }

  // Audit & browser history
  addAudit(input: { projectId?: string | null; agentId?: string | null; actionClass: string; target: string; outcome: string; metadata?: Record<string, unknown> }): AuditEvent {
    const id = newId();
    const createdAt = nowIso();
    this.db.run('INSERT INTO audit_events (id, project_id, agent_id, action_class, target, outcome, metadata_json, created_at) VALUES (?,?,?,?,?,?,?,?)', id, input.projectId ?? null, input.agentId ?? null, input.actionClass, input.target.slice(0, 300), input.outcome.slice(0, 200), JSON.stringify(input.metadata ?? {}), createdAt);
    return { id, projectId: input.projectId ?? null, agentId: input.agentId ?? null, actionClass: input.actionClass, target: input.target.slice(0, 300), outcome: input.outcome.slice(0, 200), metadata: input.metadata ?? {}, createdAt };
  }

  listAudit(opts?: { projectId?: string; limit?: number }): AuditEvent[] {
    const rows = opts?.projectId ? this.db.all('SELECT * FROM audit_events WHERE project_id = ? ORDER BY created_at DESC LIMIT ?', opts.projectId, opts.limit ?? 200) : this.db.all('SELECT * FROM audit_events ORDER BY created_at DESC LIMIT ?', opts?.limit ?? 200);
    return rows.map((r) => ({ id: String(r.id), projectId: (r.project_id as string | null) ?? null, agentId: (r.agent_id as string | null) ?? null, actionClass: String(r.action_class), target: String(r.target), outcome: String(r.outcome), metadata: parseJson(r.metadata_json, {}), createdAt: String(r.created_at) }));
  }

  addBrowserHistory(projectId: string, tabId: string, url: string, title: string): void {
    if (!/^https?:\/\//.test(url)) return;
    this.db.run('INSERT INTO browser_history (id, project_id, tab_id, url, title, visited_at) VALUES (?,?,?,?,?,?)', newId(), projectId, tabId, url, title.slice(0, 300), nowIso());
  }

  listBrowserHistory(projectId?: string, limit = 100): Array<{ id: string; url: string; title: string | null; visitedAt: string }> {
    const rows = this.db.all('SELECT * FROM browser_history WHERE (? IS NULL OR project_id = ?) ORDER BY visited_at DESC LIMIT ?', projectId ?? null, projectId ?? null, limit);
    return rows.map((r) => ({ id: String(r.id), url: String(r.url), title: (r.title as string | null) ?? null, visitedAt: String(r.visited_at) }));
  }

  completeRoutineRunByTask(taskId: string, status: 'completed' | 'failed' | 'cancelled', reason?: string): void {
    const row = this.db.get('SELECT * FROM routine_runs WHERE task_id = ? ORDER BY scheduled_at DESC LIMIT 1', taskId);
    if (!row) return;
    this.db.run('UPDATE routine_runs SET status = ?, reason = ? WHERE id = ?', status, reason ?? null, row.id);
    this.db.run('UPDATE routines SET last_status = ?, updated_at = ? WHERE id = ?', status, nowIso(), row.routine_id);
  }

  getRoutineRunByTask(taskId: string): { routineId: string; scheduledAt: string } | null {
    const row = this.db.get('SELECT routine_id, scheduled_at FROM routine_runs WHERE task_id = ? ORDER BY scheduled_at DESC LIMIT 1', taskId);
    return row ? { routineId: String(row.routine_id), scheduledAt: String(row.scheduled_at) } : null;
  }
}
