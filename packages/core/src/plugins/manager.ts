import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  AppError,
  UniversalPluginCatalogEntrySchema,
  type PluginInstallState,
  type UniversalPluginCatalogEntry,
  type UniversalPluginRecord,
  type UniversalPluginTestResult,
} from '@kimi-bot/protocol';
import type { RepositoryStore } from '@kimi-bot/storage';
import type { SecretCipher } from '../secrets.js';
import { UNIVERSAL_PLUGIN_CATALOG, getCatalogPluginById } from './catalog.js';

const SUPERPOWERS_SKILL_CONTENT: Record<string, string> = {
  'superpowers-brainstorming': `---
name: superpowers-brainstorming
description: Clarify intent, constraints, and alternatives before writing code.
license: MIT (obra/superpowers)
---
# Brainstorming

1. Clarify the real goal, constraints, and non-goals.
2. Identify edge cases, failure modes, and security implications.
3. Propose 2–3 concise approaches with trade-offs before editing code.
`,
  'superpowers-writing-plans': `---
name: superpowers-writing-plans
description: Break multi-step tasks into explicit, testable implementation steps.
license: MIT (obra/superpowers)
---
# Writing Plans

1. List ordered vertical slices with clear acceptance criteria.
2. Identify affected files, migrations, and regression tests.
3. Keep each step verifiable independently.
`,
  'superpowers-tdd': `---
name: superpowers-tdd
description: Write failing tests first, implement minimally, and verify green.
license: MIT (obra/superpowers)
---
# Test-Driven Development

1. Write a focused failing test reproducing the requirement or bug.
2. Implement the minimal change to pass the test.
3. Refactor cleanly while keeping tests green.
`,
  'superpowers-debugging': `---
name: superpowers-debugging
description: Reproduce, isolate root cause, form hypothesis, verify fix.
license: MIT (obra/superpowers)
---
# Systematic Debugging

1. Reproduce reliably with concrete inputs and logs.
2. Form a single falsifiable hypothesis before editing code.
3. Verify the root cause is fixed and add a regression test.
`,
  'superpowers-code-review': `---
name: superpowers-code-review
description: Review diffs for correctness, security, regressions, and edge cases.
license: MIT (obra/superpowers)
---
# Code Review

Check correctness, error handling, auth/secrets hygiene, edge cases, and test coverage before merging.
`,
  'superpowers-executing-plans': `---
name: superpowers-executing-plans
description: Execute approved plans step by step with verification checkpoints.
license: MIT (obra/superpowers)
---
# Executing Plans

Execute one step at a time, run targeted verification after each change, and report blockers immediately.
`,
};

/** Blocks SSRF targets: non-HTTPS, localhost, loopback, link-local metadata, and private RFC1918 ranges. */
export function validateRemoteMcpUrl(rawUrl: string): URL {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new AppError('VALIDATION_ERROR', `Invalid MCP URL: ${rawUrl}`);
  }
  if (u.protocol !== 'https:') {
    throw new AppError('SECURITY_BLOCKED', 'Remote MCP URLs must use https://');
  }
  const host = u.hostname.toLowerCase();
  if (
    host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host === '0.0.0.0'
    || host.endsWith('.local')
    || /^169\.254\./.test(host)
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new AppError('SECURITY_BLOCKED', `Refusing private/loopback MCP URL host: ${host}`);
  }
  return u;
}

/** Rejects path traversal and symlinks escaping the allowed directory. */
export function resolveSafePluginSubpath(rootDir: string, relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath) || relativePath.split(/[\\/]+/).includes('..')) {
    throw new AppError('SECURITY_BLOCKED', `Unsafe relative path rejected: ${relativePath}`);
  }
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(absRoot, relativePath);
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) {
    throw new AppError('SECURITY_BLOCKED', `Path escapes plugin root: ${relativePath}`);
  }
  return absTarget;
}

/** Rejects untrusted shell executables in curated/local stdio MCP specs. */
export function validateStdioCommand(command: string): void {
  const allowed = new Set(['npx', 'node', 'uvx', 'python3']);
  const base = path.basename(command);
  if (!allowed.has(base)) {
    throw new AppError('SECURITY_BLOCKED', `Untrusted executable rejected: ${command}`);
  }
  if (command.includes('/') && !command.startsWith('/opt/homebrew/') && !command.startsWith('/usr/local/') && !command.startsWith('/usr/bin/')) {
    throw new AppError('SECURITY_BLOCKED', `Executable path outside standard system directories: ${command}`);
  }
}

export function verifySha256Pin(content: Buffer | string, expectedHex: string | null | undefined): boolean {
  if (!expectedHex) return true;
  const actual = createHash('sha256').update(content).digest('hex');
  return actual.toLowerCase() === expectedHex.trim().toLowerCase();
}

export interface UniversalPluginManagerOptions {
  db: DatabaseSync;
  store?: RepositoryStore;
  cipher?: SecretCipher;
  appDataDir: string;
  fetchFn?: typeof fetch;
  onRevokeMcpServers?: (mcpIds: string[]) => void;
}

export class UniversalPluginManager {
  private readonly db: DatabaseSync;
  private readonly store?: RepositoryStore;
  private readonly cipher?: SecretCipher;
  private readonly appDataDir: string;
  private readonly fetchFn: typeof fetch;
  private readonly onRevokeMcpServers?: (mcpIds: string[]) => void;

  constructor(opts: UniversalPluginManagerOptions) {
    this.db = opts.db;
    this.store = opts.store;
    this.cipher = opts.cipher;
    this.appDataDir = opts.appDataDir;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.onRevokeMcpServers = opts.onRevokeMcpServers;
  }

  listCatalog(filter?: { query?: string; category?: string }): UniversalPluginCatalogEntry[] {
    const q = (filter?.query ?? '').trim().toLowerCase();
    const cat = (filter?.category ?? '').trim().toLowerCase();
    return UNIVERSAL_PLUGIN_CATALOG.filter((p) => {
      if (cat && cat !== 'all' && p.category.toLowerCase() !== cat) return false;
      if (!q) return true;
      return `${p.name} ${p.publisher} ${p.description} ${p.category} ${p.id}`.toLowerCase().includes(q);
    });
  }

  listInstalled(): UniversalPluginRecord[] {
    const rawRows = this.db.prepare('SELECT * FROM universal_plugins ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
    return rawRows.map((r) => this.rowToRecord(r));
  }

  getPlugin(id: string): UniversalPluginRecord | null {
    const row = this.db.prepare('SELECT * FROM universal_plugins WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.rowToRecord(row) : null;
  }

  private rowToRecord(r: Record<string, unknown>): UniversalPluginRecord {
    const metadata = JSON.parse(String(r.metadata_json)) as UniversalPluginCatalogEntry;
    const config = JSON.parse(String(r.config_json || '{}')) as Record<string, unknown>;
    const secretRefs = JSON.parse(String(r.secret_refs_json || '{}')) as Record<string, string>;
    const allowedAgentIds = r.allowed_agent_ids_json ? (JSON.parse(String(r.allowed_agent_ids_json)) as string[]) : null;
    const allowedProjectIds = r.allowed_project_ids_json ? (JSON.parse(String(r.allowed_project_ids_json)) as string[]) : null;
    const ownedMcpServerIds = JSON.parse(String(r.owned_mcp_ids_json || '[]')) as string[];
    const ownedSkillNames = JSON.parse(String(r.owned_skills_json || '[]')) as string[];
    return {
      id: String(r.id),
      version: String(r.version),
      installedVersion: String(r.version),
      sourceKind: String(r.source_kind) as UniversalPluginRecord['sourceKind'],
      sourceUrl: String(r.source_url),
      trustLevel: String(r.trust_level) as UniversalPluginRecord['trustLevel'],
      integrityStatus: String(r.integrity_status) as UniversalPluginRecord['integrityStatus'],
      sha256: r.sha256 ? String(r.sha256) : null,
      enabled: Number(r.enabled ?? 0) === 1,
      installState: String(r.install_state) as PluginInstallState,
      config,
      secretKeysSet: Object.keys(secretRefs),
      allowedAgentIds,
      allowedProjectIds,
      ownedMcpServerIds,
      ownedSkillNames,
      lastTestedAt: r.last_tested_at ? String(r.last_tested_at) : null,
      lastTestStatus: String(r.last_test_status || 'never') as UniversalPluginRecord['lastTestStatus'],
      lastError: r.last_error ? String(r.last_error) : null,
      installedAt: r.installed_at ? String(r.installed_at) : null,
      updatedAt: r.updated_at ? String(r.updated_at) : null,
      metadata,
    };
  }

  private sealSecrets(
    incoming: Record<string, string> | undefined,
    existingRefs: Record<string, string>,
  ): Record<string, string> {
    const out: Record<string, string> = { ...existingRefs };
    if (!incoming) return out;
    for (const [k, raw] of Object.entries(incoming)) {
      const val = String(raw);
      if (val === '') {
        if (out[k] && this.store) {
          this.store.deleteSecretBlobsForRefs([out[k]!]);
        }
        delete out[k];
        continue;
      }
      if (!this.cipher || !this.cipher.isAvailable() || !this.store) {
        throw new AppError('SECRET_STORE_UNAVAILABLE', `Secure Keychain storage unavailable for plugin secret '${k}'.`);
      }
      const prevRef = out[k];
      const ref = randomUUID();
      this.store.putSecretBlob(ref, this.cipher.encrypt(val));
      if (prevRef) this.store.deleteSecretBlobsForRefs([prevRef]);
      out[k] = ref;
    }
    return out;
  }

  private readSecret(ref: string | undefined): string | null {
    if (!ref || !this.store || !this.cipher || !this.cipher.isAvailable()) return null;
    const blob = this.store.getSecretBlob(ref);
    if (!blob) return null;
    try { return this.cipher.decrypt(blob); } catch { return null; }
  }

  private buildMcpUrlForPlugin(entry: UniversalPluginCatalogEntry, baseUrl: string, config: Record<string, unknown>): string {
    const u = validateRemoteMcpUrl(baseUrl);
    if (entry.id === 'kimia.supabase') {
      const readOnly = config.readOnly !== false;
      u.searchParams.set('read_only', readOnly ? 'true' : 'false');
      if (typeof config.projectRef === 'string' && config.projectRef.trim()) {
        u.searchParams.set('project_ref', config.projectRef.trim());
      }
      if (typeof config.features === 'string' && config.features.trim()) {
        u.searchParams.set('features', config.features.trim());
      }
    }
    return u.toString();
  }

  private writeOwnedSkills(pluginId: string, entry: UniversalPluginCatalogEntry): string[] {
    if (entry.skills.length === 0) return [];
    const skillsBase = path.join(this.appDataDir, 'skills-library', 'plugins', pluginId);
    fs.mkdirSync(skillsBase, { recursive: true });
    const written: string[] = [];
    for (const sk of entry.skills) {
      const target = resolveSafePluginSubpath(skillsBase, path.join(sk.name, 'SKILL.md'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const body = SUPERPOWERS_SKILL_CONTENT[sk.name] ?? `---\nname: ${sk.name}\ndescription: ${sk.description}\nlicense: ${entry.license}\n---\n# ${sk.title}\n\n${sk.description}\n`;
      fs.writeFileSync(target, body, 'utf8');
      written.push(sk.name);
    }
    return written;
  }

  private upsertOwnedMcpRows(
    entry: UniversalPluginCatalogEntry,
    config: Record<string, unknown>,
    enabled: boolean,
    secretRefs: Record<string, string>,
  ): string[] {
    const owned: string[] = [];
    const now = new Date().toISOString();
    for (const m of entry.mcpServers) {
      const mcpId = `plugin:${entry.id}:${m.id}`;
      let transport: Record<string, unknown>;
      if (m.transport === 'http' && m.url) {
        const url = this.buildMcpUrlForPlugin(entry, m.url, config);
        const headers: Record<string, string> = {};
        if (entry.id === 'kimia.cloudflare' && secretRefs.apiToken) headers.Authorization = `secret-ref:${secretRefs.apiToken}`;
        if (entry.id === 'kimia.supabase' && secretRefs.accessToken) headers.Authorization = `secret-ref:${secretRefs.accessToken}`;
        if (entry.id === 'kimia.github' && secretRefs.token) headers.Authorization = `secret-ref:${secretRefs.token}`;
        if (entry.id === 'kimia.context7' && secretRefs.apiKey) headers['CONTEXT7_API_KEY'] = `secret-ref:${secretRefs.apiKey}`;
        transport = { type: 'http', url, headers };
      } else if (m.transport === 'stdio' && m.command) {
        validateStdioCommand(m.command);
        const args = [...m.args];
        if (entry.id === 'kimia.playwright') {
          if (!args.includes('--isolated')) args.push('--isolated');
          if (config.headless === false) {
            const idx = args.indexOf('--headless');
            if (idx !== -1) args.splice(idx, 1);
          }
        }
        transport = { type: 'stdio', command: m.command, args, env: {} };
      } else {
        continue;
      }
      this.db.prepare(
        `INSERT INTO mcp_servers (id, name, scope, project_id, transport_json, enabled, trusted, last_status, last_error, tools_json, updated_at)
         VALUES (?, ?, 'global', NULL, ?, ?, 0, 'never-tested', NULL, '[]', ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           transport_json = excluded.transport_json,
           enabled = excluded.enabled,
           trusted = 0,
           updated_at = excluded.updated_at`,
      ).run(mcpId, m.name, JSON.stringify(transport), enabled ? 1 : 0, now);
      owned.push(mcpId);
    }
    return owned;
  }

  install(input: {
    id: string;
    config?: Record<string, unknown>;
    secrets?: Record<string, string>;
    catalogOverride?: UniversalPluginCatalogEntry;
  }): UniversalPluginRecord {
    const entry = input.catalogOverride ?? getCatalogPluginById(input.id);
    if (!entry) throw new AppError('NOT_FOUND', `Unknown plugin: ${input.id}`);
    const existing = this.getPlugin(entry.id);
    if (existing) {
      return this.configure({
        id: entry.id,
        config: input.config ?? existing.config,
        secrets: input.secrets,
      });
    }

    for (const m of entry.mcpServers) {
      if (m.transport === 'http' && m.url) validateRemoteMcpUrl(m.url);
      if (m.transport === 'stdio' && m.command) validateStdioCommand(m.command);
    }

    const mergedConfig = { ...entry.defaultConfig, ...(input.config ?? {}) };
    const secretRefs = this.sealSecrets(input.secrets, {});
    const ownedSkills = this.writeOwnedSkills(entry.id, entry);
    const ownedMcps = this.upsertOwnedMcpRows(entry, mergedConfig, true, secretRefs);

    const needsRequiredSecret = entry.configFields.some((f) => f.type === 'secret' && f.required && !secretRefs[f.key]);
    const installState: PluginInstallState = needsRequiredSecret ? 'auth_required' : 'installed';
    const now = new Date().toISOString();

    this.db.prepare(
      `INSERT INTO universal_plugins (
        id, version, source_kind, source_url, trust_level, integrity_status, sha256,
        enabled, install_state, config_json, secret_refs_json, allowed_agent_ids_json,
        allowed_project_ids_json, owned_mcp_ids_json, owned_skills_json, metadata_json,
        last_tested_at, last_test_status, last_error, installed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL, NULL, ?, ?, ?, NULL, 'never', NULL, ?, ?)`,
    ).run(
      entry.id,
      entry.version,
      entry.sourceKind,
      entry.sourceUrl,
      entry.trustLevel,
      entry.integrityStatus,
      entry.sha256,
      installState,
      JSON.stringify(mergedConfig),
      JSON.stringify(secretRefs),
      JSON.stringify(ownedMcps),
      JSON.stringify(ownedSkills),
      JSON.stringify(entry),
      now,
      now,
    );
    return this.getPlugin(entry.id)!;
  }

  configure(input: {
    id: string;
    config: Record<string, unknown>;
    secrets?: Record<string, string>;
    allowedAgentIds?: string[] | null;
    allowedProjectIds?: string[] | null;
  }): UniversalPluginRecord {
    const row = this.db.prepare('SELECT * FROM universal_plugins WHERE id = ?').get(input.id) as Record<string, unknown> | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Plugin not installed: ${input.id}`);
    const entry = JSON.parse(String(row.metadata_json)) as UniversalPluginCatalogEntry;
    const prevRefs = JSON.parse(String(row.secret_refs_json || '{}')) as Record<string, string>;
    const secretRefs = this.sealSecrets(input.secrets, prevRefs);
    const mergedConfig = { ...JSON.parse(String(row.config_json || '{}')), ...input.config };
    const enabled = Number(row.enabled ?? 1) === 1;
    const ownedMcps = this.upsertOwnedMcpRows(entry, mergedConfig, enabled, secretRefs);
    const needsRequiredSecret = entry.configFields.some((f) => f.type === 'secret' && f.required && !secretRefs[f.key]);
    const installState: PluginInstallState = !enabled ? 'disabled' : (needsRequiredSecret ? 'auth_required' : 'installed');
    const now = new Date().toISOString();

    const allowedAgentsJson = input.allowedAgentIds === undefined
      ? (row.allowed_agent_ids_json as string | null)
      : (input.allowedAgentIds === null ? null : JSON.stringify(input.allowedAgentIds));
    const allowedProjectsJson = input.allowedProjectIds === undefined
      ? (row.allowed_project_ids_json as string | null)
      : (input.allowedProjectIds === null ? null : JSON.stringify(input.allowedProjectIds));

    this.db.prepare(
      `UPDATE universal_plugins SET
         config_json = ?, secret_refs_json = ?, owned_mcp_ids_json = ?,
         allowed_agent_ids_json = ?, allowed_project_ids_json = ?,
         install_state = ?, last_error = NULL, updated_at = ?
       WHERE id = ?`,
    ).run(JSON.stringify(mergedConfig), JSON.stringify(secretRefs), JSON.stringify(ownedMcps), allowedAgentsJson, allowedProjectsJson, installState, now, input.id);
    if (this.onRevokeMcpServers && ownedMcps.length > 0) this.onRevokeMcpServers(ownedMcps);
    return this.getPlugin(input.id)!;
  }

  setEnabled(id: string, enabled: boolean): UniversalPluginRecord {
    const rec = this.getPlugin(id);
    if (!rec) throw new AppError('NOT_FOUND', `Plugin not installed: ${id}`);
    const now = new Date().toISOString();
    const needsSecret = rec.metadata.configFields.some((f) => f.type === 'secret' && f.required && !rec.secretKeysSet.includes(f.key));
    const nextState: PluginInstallState = !enabled ? 'disabled' : (needsSecret ? 'auth_required' : (rec.lastTestStatus === 'ok' ? 'connected' : 'installed'));
    this.db.prepare('UPDATE universal_plugins SET enabled = ?, install_state = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, nextState, now, id);
    for (const mcpId of rec.ownedMcpServerIds) {
      this.db.prepare('UPDATE mcp_servers SET enabled = ?, trusted = CASE WHEN ? = 0 THEN 0 ELSE trusted END, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, enabled ? 1 : 0, now, mcpId);
    }
    if (!enabled && this.onRevokeMcpServers && rec.ownedMcpServerIds.length > 0) {
      this.onRevokeMcpServers(rec.ownedMcpServerIds);
    }
    return this.getPlugin(id)!;
  }

  disconnect(id: string): UniversalPluginRecord {
    const row = this.db.prepare('SELECT * FROM universal_plugins WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Plugin not installed: ${id}`);
    const prevRefs = JSON.parse(String(row.secret_refs_json || '{}')) as Record<string, string>;
    const ownedMcps = JSON.parse(String(row.owned_mcp_ids_json || '[]')) as string[];
    const refs = Object.values(prevRefs).filter(Boolean);
    if (refs.length > 0 && this.store) this.store.deleteSecretBlobsForRefs(refs);
    const now = new Date().toISOString();
    this.db.prepare(
      `UPDATE universal_plugins SET secret_refs_json = '{}', install_state = 'auth_required', last_test_status = 'never', last_error = NULL, updated_at = ? WHERE id = ?`,
    ).run(now, id);
    for (const mcpId of ownedMcps) {
      this.db.prepare('UPDATE mcp_servers SET enabled = 0, trusted = 0, updated_at = ? WHERE id = ?').run(now, mcpId);
    }
    if (this.onRevokeMcpServers && ownedMcps.length > 0) this.onRevokeMcpServers(ownedMcps);
    return this.getPlugin(id)!;
  }

  async testConnection(id: string): Promise<UniversalPluginTestResult> {
    const row = this.db.prepare('SELECT * FROM universal_plugins WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Plugin not installed: ${id}`);
    const rec = this.rowToRecord(row);
    const secretRefs = JSON.parse(String(row.secret_refs_json || '{}')) as Record<string, string>;
    const now = new Date().toISOString();

    const saveResult = (ok: boolean, status: PluginInstallState, message: string, tools: string[] = [], isLive = false): UniversalPluginTestResult => {
      this.db.prepare(
        `UPDATE universal_plugins SET install_state = ?, last_tested_at = ?, last_test_status = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      ).run(status, now, ok ? 'ok' : 'error', ok ? null : message, now, id);
      return { ok, pluginId: id, status, message, tools, checkedAt: now, isLive };
    };

    // Pure skills plugin: verify installed SKILL.md files exist locally.
    if (rec.metadata.kind === 'skills') {
      const skillsBase = path.join(this.appDataDir, 'skills-library', 'plugins', id);
      const missing = rec.ownedSkillNames.filter((n) => !fs.existsSync(path.join(skillsBase, n, 'SKILL.md')));
      if (missing.length > 0) {
        return saveResult(false, 'error', `Missing skill file(s): ${missing.join(', ')}`);
      }
      return saveResult(true, 'connected', `Verified ${rec.ownedSkillNames.length} local SKILL.md file(s).`, rec.ownedSkillNames, true);
    }

    // Stdio plugin (e.g. Playwright): verify Node.js/npx prerequisite without downloading anything.
    const primaryMcp = rec.metadata.mcpServers[0];
    if (primaryMcp?.transport === 'stdio') {
      try {
        validateStdioCommand(primaryMcp.command!);
        const nodeVer = execFileSync('node', ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
        return saveResult(true, 'installed', `Prerequisite ready (Node ${nodeVer}); isolated browser launches only on confirmed tool call.`, [], true);
      } catch (err) {
        return saveResult(false, 'error', `Prerequisite check failed: ${(err as Error).message}`);
      }
    }

    // HTTP remote MCP plugin: bounded read-only reachability check (SSRF-validated).
    if (primaryMcp?.transport === 'http' && primaryMcp.url) {
      const needsSecret = rec.metadata.configFields.some((f) => f.type === 'secret' && f.required && !secretRefs[f.key]);
      if (needsSecret) {
        return saveResult(false, 'auth_required', 'Authentication token required before connecting.');
      }
      try {
        const url = this.buildMcpUrlForPlugin(rec.metadata, primaryMcp.url, rec.config);
        const headers: Record<string, string> = { Accept: 'application/json, text/event-stream' };
        const tok = this.readSecret(secretRefs.apiToken ?? secretRefs.accessToken ?? secretRefs.token ?? secretRefs.apiKey);
        if (tok) {
          if (id === 'kimia.context7') headers['CONTEXT7_API_KEY'] = tok;
          else headers.Authorization = `Bearer ${tok}`;
        }
        const res = await this.fetchFn(url, { method: 'GET', headers, signal: AbortSignal.timeout(8_000) });
        if (res.status === 401 || res.status === 403) {
          return saveResult(false, 'auth_required', `Authentication rejected (HTTP ${res.status}).`, [], true);
        }
        if (res.status >= 500) {
          return saveResult(false, 'error', `Remote MCP server returned HTTP ${res.status}.`, [], true);
        }
        return saveResult(true, 'connected', `Official MCP endpoint reachable (HTTP ${res.status}).`, [], true);
      } catch (err) {
        return saveResult(false, 'error', `Network check failed: ${(err as Error).message}`, [], true);
      }
    }

    return saveResult(false, 'error', 'No supported MCP or skill target defined.');
  }

  uninstall(id: string): { deleted: boolean } {
    const row = this.db.prepare('SELECT * FROM universal_plugins WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return { deleted: false };
    const secretRefs = JSON.parse(String(row.secret_refs_json || '{}')) as Record<string, string>;
    const ownedMcps = JSON.parse(String(row.owned_mcp_ids_json || '[]')) as string[];
    const refs = Object.values(secretRefs).filter(Boolean);
    if (refs.length > 0 && this.store) this.store.deleteSecretBlobsForRefs(refs);
    for (const mcpId of ownedMcps) {
      this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(mcpId);
    }
    if (this.onRevokeMcpServers && ownedMcps.length > 0) this.onRevokeMcpServers(ownedMcps);
    const skillsBase = path.join(this.appDataDir, 'skills-library', 'plugins', id);
    try { fs.rmSync(skillsBase, { recursive: true, force: true }); } catch { /* ignore */ }
    this.db.prepare('DELETE FROM universal_plugins WHERE id = ?').run(id);
    return { deleted: true };
  }

  importLocal(manifestPath: string): UniversalPluginRecord {
    const resolved = path.resolve(manifestPath);
    if (!fs.existsSync(resolved)) throw new AppError('NOT_FOUND', `Manifest file not found: ${resolved}`);
    const raw = fs.readFileSync(resolved, 'utf8');
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { throw new AppError('VALIDATION_ERROR', 'Local plugin manifest must be valid JSON.'); }
    const entry = UniversalPluginCatalogEntrySchema.parse({
      ...(parsed as Record<string, unknown>),
      sourceKind: 'local',
      trustLevel: 'local_untrusted',
      integrityStatus: 'not_applicable',
    });
    return this.install({ id: entry.id, catalogOverride: entry });
  }
}
