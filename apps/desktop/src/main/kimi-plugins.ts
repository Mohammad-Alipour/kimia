import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { discoverKimiBinary, minimalChildEnv } from '@kimi-bot/kimi-adapter';
import {
  InstalledPluginSchema,
  PluginDetailsSchema,
  PluginMarketplaceEntrySchema,
  type InstalledPlugin,
  type PluginDetails,
  type PluginMarketplaceEntry,
} from '@kimi-bot/protocol';

interface Envelope<T = unknown> {
  code?: number;
  msg?: string;
  data?: T | null;
}

export interface KimiPluginManagerOptions {
  binaryPath?: string | null;
  getEnginePathOverride?: () => string | null;
  idleTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  startupTimeoutMs?: number;
}

const DEFAULT_IDLE_MS = 180_000;

export class KimiPluginManager {
  private child: ChildProcess | null = null;
  private baseUrl: string | null = null;
  private token: string | null = null;
  private starting: Promise<void> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly idleMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly startupTimeoutMs: number;
  private marketCache: { at: number; entries: PluginMarketplaceEntry[] } | null = null;
  private readonly rawMarket = new Map<string, { version?: string; sha256sum?: string; source?: string }>();
  private readonly pluginRoots = new Map<string, string>();
  private readonly iconCache = new Map<string, { dataUrl: string | null; at: number }>();
  private disposed = false;

  constructor(private readonly opts: KimiPluginManagerOptions = {}) {
    this.idleMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_MS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 25_000;
    process.on('exit', this.onExitKill);
  }

  private readonly onExitKill = (): void => {
    const proc = this.child;
    if (proc && proc.exitCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* already gone */ }
    }
  };

  private resolveBinary(): string {
    const explicit = this.opts.binaryPath || process.env.KIMI_BOT_PLUGINS_KIMI_PATH;
    if (explicit && explicit.trim()) return explicit.trim();
    const override = this.opts.getEnginePathOverride?.() ?? null;
    const found = discoverKimiBinary(override).selected;
    if (!found) {
      const err = new Error('Kimi Code CLI was not found; configure the engine binary before managing plugins.') as Error & { code?: string };
      err.code = 'KIMI_CLI_NOT_FOUND';
      throw err;
    }
    return found.path;
  }

  private buildChildEnv(): NodeJS.ProcessEnv {
    const extra: Record<string, string> = {};
    if (process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL) extra.KIMI_CODE_PLUGIN_MARKETPLACE_URL = process.env.KIMI_CODE_PLUGIN_MARKETPLACE_URL;
    if (process.env.KIMI_BOT_PLUGIN_TEST_STORE) extra.KIMI_BOT_PLUGIN_TEST_STORE = process.env.KIMI_BOT_PLUGIN_TEST_STORE;
    const base = minimalChildEnv(extra);
    return base as NodeJS.ProcessEnv;
  }

  private async allocatePort(): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        srv.close(() => (port ? resolve(port) : reject(new Error('Could not allocate local port'))));
      });
    });
  }

  private async ensureServer(): Promise<void> {
    if (this.disposed) {
      this.disposed = false;
      process.off('exit', this.onExitKill);
      process.on('exit', this.onExitKill);
    }
    if (this.child && this.baseUrl && this.token && this.child.exitCode === null && !this.child.killed) return;
    if (this.starting) return this.starting;
    this.starting = this.startServer().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async startServer(): Promise<void> {
    this.stopChild();
    const binary = this.resolveBinary();
    const port = await this.allocatePort();
    const serverArgs = ['web', '--port', String(port), '--no-open', '--json', '--log-level', 'error'];
    const isScript = /\.mjs$/i.test(binary) || /\.js$/i.test(binary);
    const proc = spawn(isScript ? process.execPath : binary, isScript ? [binary, ...serverArgs] : serverArgs, {
      cwd: os.tmpdir(),
      env: isScript ? { ...this.buildChildEnv(), ELECTRON_RUN_AS_NODE: '1' } : this.buildChildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = proc;

    let stderrTail = '';
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
    });

    await new Promise<void>((resolve, reject) => {
      let outBuf = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.stopChild();
        reject(new Error(`Kimi local server did not start within ${Math.round(this.startupTimeoutMs / 1000)}s. ${stderrTail.trim().slice(0, 240)}`.trim()));
      }, this.startupTimeoutMs);
      timer.unref();

      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Kimi local server exited before becoming ready (code=${code ?? 'null'}, signal=${signal ?? 'none'}). ${stderrTail.trim().slice(0, 240)}`.trim()));
      };

      proc.once('exit', onExit);
      proc.once('error', () => onExit(null, null));
      proc.stdout?.on('data', (chunk: Buffer) => {
        if (settled) return;
        outBuf += chunk.toString('utf8');
        let nl: number;
        while ((nl = outBuf.indexOf('\n')) !== -1) {
          const line = outBuf.slice(0, nl).trim();
          outBuf = outBuf.slice(nl + 1);
          if (!line.startsWith('{')) continue;
          try {
            const parsed = JSON.parse(line) as { origin?: string; token?: string };
            if (parsed.origin && parsed.token) {
              settled = true;
              clearTimeout(timer);
              proc.removeListener('exit', onExit);
              const url = new URL(parsed.origin);
              if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
                reject(new Error('Kimi local server bound to an unexpected non-loopback origin.'));
                this.stopChild();
                return;
              }
              this.baseUrl = `${url.origin}/api/v1`;
              this.token = parsed.token;
              proc.on('exit', () => {
                if (this.child === proc) {
                  this.child = null;
                  this.baseUrl = null;
                  this.token = null;
                }
              });
              resolve();
              return;
            }
          } catch {
            // keep reading subsequent lines
          }
        }
      });
    });
    this.touchIdle();
  }

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.stopChild();
      this.marketCache = null;
    }, this.idleMs);
    this.idleTimer.unref();
  }

  private stopChild(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const proc = this.child;
    this.child = null;
    this.baseUrl = null;
    this.token = null;
    if (proc && proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // already exited
      }
      const t = setTimeout(() => {
        try {
          if (proc.exitCode === null) proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 4000);
      t.unref();
    }
  }

  dispose(): void {
    process.off('exit', this.onExitKill);
    this.disposed = true;
    this.marketCache = null;
    this.iconCache.clear();
    this.stopChild();
  }

  private async http<T = unknown>(method: 'GET' | 'POST', pathSuffix: string, body?: unknown, timeoutMs = 20_000, retried = false): Promise<T> {
    await this.ensureServer();
    this.touchIdle();
    const base = this.baseUrl!;
    const tok = this.token!;
    try {
      const res = await this.fetchImpl(`${base}${pathSuffix}`, {
        method,
        headers: {
          Authorization: `Bearer ${tok}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      let env: Envelope<T>;
      try {
        env = JSON.parse(text) as Envelope<T>;
      } catch {
        throw new Error(`Plugin server returned non-JSON response (HTTP ${res.status}).`);
      }
      if (env.code !== 0 || env.data === undefined || env.data === null) {
        const err = new Error(env.msg || `Plugin request failed (code ${env.code ?? res.status}).`) as Error & { code?: string };
        err.code = typeof env.code === 'number' ? `KIMI_PLUGIN_${env.code}` : 'KIMI_PLUGIN_HTTP_ERROR';
        throw err;
      }
      return env.data;
    } catch (err) {
      const msg = (err as Error).message || String(err);
      if (!retried && (msg.includes('fetch failed') || msg.includes('ECONNREFUSED') || (err as Error).name === 'AbortError' || (err as Error).name === 'TimeoutError')) {
        this.stopChild();
        return this.http<T>(method, pathSuffix, body, timeoutMs, true);
      }
      throw err;
    }
  }

  private mapMarketEntry(raw: Record<string, unknown>): PluginMarketplaceEntry {
    const inst = (raw.installed && typeof raw.installed === 'object' ? raw.installed : null) as { enabled?: unknown; version?: unknown } | null;
    const dist = (raw.distribution && typeof raw.distribution === 'object' ? raw.distribution : {}) as { category?: unknown };
    const mapped = PluginMarketplaceEntrySchema.parse({
      id: raw.id,
      displayName: String(raw.display_name || raw.id || ''),
      shortDescription: String(raw.short_description || raw.cli_description || raw.description || ''),
      description: String(raw.description || raw.short_description || ''),
      longDescription: String(raw.long_description || raw.description || ''),
      keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String) : [],
      version: raw.version != null ? String(raw.version) : null,
      iconUrl: raw.icon_url != null ? String(raw.icon_url) : null,
      tier: String(raw.tier || ''),
      classification: String(raw.classification || ''),
      category: String(dist.category || raw.classification || ''),
      billing: raw.billing != null ? String(raw.billing) : null,
      installedVersion: inst?.version != null ? String(inst.version) : null,
      installedEnabled: typeof inst?.enabled === 'boolean' ? inst.enabled : null,
      source: String(raw.source || ''),
      sha256sum: raw.sha256sum != null ? String(raw.sha256sum) : null,
    });
    this.rawMarket.set(mapped.id, {
      version: mapped.version ?? undefined,
      sha256sum: mapped.sha256sum ?? undefined,
      source: mapped.source || undefined,
    });
    return mapped;
  }

  private mapInstalled(raw: Record<string, unknown>): InstalledPlugin {
    return InstalledPluginSchema.parse({
      id: String(raw.id || ''),
      displayName: String(raw.display_name || raw.id || ''),
      shortDescription: String(raw.short_description || ''),
      description: String(raw.description || ''),
      longDescription: String(raw.long_description || raw.description || ''),
      version: raw.version != null ? String(raw.version) : null,
      enabled: Boolean(raw.enabled),
      state: String(raw.state || ''),
      skillCount: Number(raw.skill_count ?? 0),
      mcpServerCount: Number(raw.mcp_server_count ?? 0),
      enabledMcpServerCount: Number(raw.enabled_mcp_server_count ?? 0),
      hookCount: Number(raw.hook_count ?? 0),
      commandCount: Number(raw.command_count ?? 0),
      hasErrors: Boolean(raw.has_errors),
      origin: String(raw.origin || ''),
      catalogId: raw.catalog_id != null ? String(raw.catalog_id) : null,
      installedAt: raw.installed_at != null ? String(raw.installed_at) : null,
      originalSource: raw.original_source != null ? String(raw.original_source) : null,
    });
  }

  async listMarketplace(refresh = false): Promise<PluginMarketplaceEntry[]> {
    if (!refresh && this.marketCache && Date.now() - this.marketCache.at < 45_000) return this.marketCache.entries;
    const data = await this.http<{ entries?: Array<Record<string, unknown>> }>('GET', '/plugins/marketplace', undefined, 30_000);
    const entries = (data.entries ?? []).map((r) => this.mapMarketEntry(r));
    this.marketCache = { at: Date.now(), entries };
    return entries;
  }

  async listInstalled(): Promise<InstalledPlugin[]> {
    const data = await this.http<{ plugins?: Array<Record<string, unknown>> }>('GET', '/plugins');
    const plugins = (data.plugins ?? []).map((p) => this.mapInstalled(p));
    return plugins;
  }

  private readManifestExtras(root: string | null): { author: string | null; homepage: string | null; license: string | null } {
    const empty = { author: null, homepage: null, license: null };
    if (!root) return empty;
    for (const rel of ['kimi.plugin.json', path.join('.kimi-plugin', 'plugin.json')]) {
      const p = path.join(root, rel);
      try {
        const st = fs.statSync(p);
        if (!st.isFile() || st.size > 128 * 1024) continue;
        const m = JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>;
        let author: string | null = null;
        if (typeof m.author === 'string') author = m.author.slice(0, 200);
        else if (m.author && typeof m.author === 'object' && typeof (m.author as { name?: unknown }).name === 'string') {
          author = String((m.author as { name: string }).name).slice(0, 200);
        }
        const homepage = typeof m.homepage === 'string' && m.homepage.startsWith('https://') ? m.homepage.slice(0, 500) : null;
        const license = typeof m.license === 'string' ? m.license.slice(0, 100) : null;
        return { author, homepage, license };
      } catch {
        // try next manifest location
      }
    }
    return empty;
  }

  private mapCapabilityLists(raw: Record<string, unknown>) {
    const skills = Array.isArray(raw.skills)
      ? raw.skills.map((s) => {
          const r = s as Record<string, unknown>;
          return { name: String(r.name ?? ''), displayName: r.display_name != null ? String(r.display_name) : null, description: String(r.description ?? '') };
        })
      : [];
    const mcpServers = Array.isArray(raw.mcp_servers)
      ? raw.mcp_servers.map((s) => {
          const r = s as Record<string, unknown>;
          return {
            name: String(r.name ?? ''),
            displayName: r.display_name != null ? String(r.display_name) : null,
            description: String(r.description ?? ''),
            enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
            transport: String(r.transport || (r.url ? 'http' : 'stdio')),
            command: r.command != null ? String(r.command) : null,
            args: Array.isArray(r.args) ? r.args.map(String) : [],
            url: r.url != null ? String(r.url) : null,
            envKeys: Array.isArray(r.env_keys) ? r.env_keys.map(String) : [],
          };
        })
      : [];
    return { skills, mcpServers };
  }

  async getInfo(id: string): Promise<PluginDetails> {
    const raw = await this.http<Record<string, unknown>>('GET', `/plugins/${encodeURIComponent(id)}`);
    const root = typeof raw.root === 'string' ? raw.root : null;
    if (root) this.pluginRoots.set(String(raw.id || id), root);
    const { skills, mcpServers } = this.mapCapabilityLists(raw);
    const diagnostics = Array.isArray(raw.diagnostics)
      ? raw.diagnostics.map((d) => {
          const r = d as Record<string, unknown>;
          return { severity: String(r.severity || 'info'), message: String(r.message || '') };
        })
      : [];
    const extras = this.readManifestExtras(root);
    return PluginDetailsSchema.parse({
      id: String(raw.id || id),
      displayName: String(raw.display_name || raw.id || id),
      version: raw.version != null ? String(raw.version) : null,
      description: String(raw.description || ''),
      longDescription: String(raw.long_description || raw.description || ''),
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : null,
      state: String(raw.state || ''),
      source: raw.original_source != null ? String(raw.original_source) : null,
      iconUrl: null,
      skills,
      mcpServers,
      hookCount: typeof raw.hook_count === 'number' ? raw.hook_count : Number(raw.hook_count ?? 0),
      commandCount: typeof raw.command_count === 'number' ? raw.command_count : Number(raw.command_count ?? 0),
      diagnostics,
      hasErrors: Boolean(raw.has_errors),
      ...extras,
      sha256sum: null,
      installed: true,
    });
  }

  async preview(id: string): Promise<PluginDetails> {
    if (!this.rawMarket.has(id)) await this.listMarketplace(true).catch(() => undefined);
    let entry = (await this.listMarketplace(false)).find((e) => e.id === id);
    if (!entry && !this.rawMarket.has(id)) {
      const refreshed = await this.listMarketplace(true);
      entry = refreshed.find((e) => e.id === id);
    }
    if (!entry) {
      const err = new Error(`Plugin '${id}' was not found in the marketplace catalog.`) as Error & { code?: string };
      err.code = 'PLUGIN_NOT_FOUND';
      throw err;
    }
    const rawInfo = this.rawMarket.get(id);
    const body: Record<string, unknown> = { marketplace_id: id, locale: 'en-US' };
    const expectedVersion = rawInfo?.version ?? entry.version;
    if (expectedVersion) body.expected_version = expectedVersion;
    if (rawInfo?.sha256sum) body.expected_sha256 = rawInfo.sha256sum;

    const raw = await this.http<Record<string, unknown>>('POST', '/plugins/preview', body, 180_000);
    const { skills, mcpServers } = this.mapCapabilityLists(raw);
    return PluginDetailsSchema.parse({
      id: entry.id,
      displayName: entry.displayName,
      version: entry.version,
      description: entry.description || entry.shortDescription,
      longDescription: entry.longDescription || entry.description || entry.shortDescription,
      enabled: null,
      state: 'not-installed',
      source: entry.source || null,
      iconUrl: entry.iconUrl,
      skills,
      mcpServers,
      hookCount: null,
      commandCount: null,
      diagnostics: [],
      hasErrors: false,
      author: null,
      homepage: null,
      license: null,
      sha256sum: entry.sha256sum,
      installed: false,
    });
  }

  async install(input: { source?: string; marketplaceId?: string }): Promise<InstalledPlugin> {
    const body: Record<string, unknown> = {};
    if (input.marketplaceId) {
      let rawInfo = this.rawMarket.get(input.marketplaceId);
      if (!rawInfo) {
        await this.listMarketplace(true);
        rawInfo = this.rawMarket.get(input.marketplaceId);
      }
      if (!rawInfo && !(await this.listMarketplace(false)).some((e) => e.id === input.marketplaceId)) {
        throw new Error(`Plugin '${input.marketplaceId}' is not available in the marketplace catalog.`);
      }
      body.marketplace_id = input.marketplaceId;
      if (rawInfo?.version) body.expected_version = rawInfo.version;
      if (rawInfo?.sha256sum) body.expected_sha256 = rawInfo.sha256sum;
    } else {
      const src = (input.source || '').trim();
      if (!src) throw new Error('Plugin source path or URL is required.');
      body.source = src;
    }
    const raw = await this.http<Record<string, unknown>>('POST', '/plugins', body, 180_000);
    this.marketCache = null;
    return this.mapInstalled(raw);
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.http('POST', `/plugins/${encodeURIComponent(id)}:${enabled ? 'enable' : 'disable'}`, {}, 30_000);
    this.marketCache = null;
  }

  async remove(id: string): Promise<void> {
    await this.http('POST', `/plugins/${encodeURIComponent(id)}:remove`, {}, 30_000);
    this.marketCache = null;
  }

  private detectImage(buf: Buffer): string | null {
    if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
    return null;
  }

  async getIcon(input: { pluginId?: string; iconUrl?: string }): Promise<{ dataUrl: string | null }> {
    if (input.iconUrl) {
      const key = `url:${input.iconUrl}`;
      const cached = this.iconCache.get(key);
      if (cached && Date.now() - cached.at < 30 * 60_000) return { dataUrl: cached.dataUrl };
      try {
        const u = new URL(input.iconUrl);
        if (u.protocol !== 'https:') return { dataUrl: null };
        const res = await this.fetchImpl(u.toString(), { signal: AbortSignal.timeout(10_000), redirect: 'follow' });
        if (!res.ok) return { dataUrl: null };
        const len = Number(res.headers.get('content-length') || 0);
        if (len > 512 * 1024) return { dataUrl: null };
        const ab = await res.arrayBuffer();
        if (ab.byteLength > 512 * 1024 || ab.byteLength === 0) return { dataUrl: null };
        const buf = Buffer.from(ab);
        const mime = this.detectImage(buf);
        if (!mime) return { dataUrl: null };
        const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
        if (this.iconCache.size > 120) this.iconCache.clear();
        this.iconCache.set(key, { dataUrl, at: Date.now() });
        return { dataUrl };
      } catch {
        return { dataUrl: null };
      }
    }

    if (input.pluginId) {
      const key = `local:${input.pluginId}`;
      const cached = this.iconCache.get(key);
      if (cached && Date.now() - cached.at < 60_000) return { dataUrl: cached.dataUrl };
      let root = this.pluginRoots.get(input.pluginId) || null;
      if (!root) {
        try {
          const infoRaw = await this.http<Record<string, unknown>>('GET', `/plugins/${encodeURIComponent(input.pluginId)}`);
          if (typeof infoRaw.root === 'string') {
            root = infoRaw.root;
            this.pluginRoots.set(input.pluginId, root);
          }
        } catch {
          return { dataUrl: null };
        }
      }
      if (!root) return { dataUrl: null };
      try {
        const realRoot = fs.realpathSync(root);
        for (const candidate of ['icon.png', 'icon.jpg', 'icon.webp']) {
          const p = path.resolve(realRoot, candidate);
          if (!p.startsWith(realRoot + path.sep) || !fs.existsSync(p)) continue;
          const st = fs.statSync(p);
          if (!st.isFile() || st.size > 256 * 1024) continue;
          const buf = fs.readFileSync(p);
          const mime = this.detectImage(buf);
          if (!mime) continue;
          const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
          if (this.iconCache.size > 120) this.iconCache.clear();
          this.iconCache.set(key, { dataUrl, at: Date.now() });
          return { dataUrl };
        }
      } catch {
        return { dataUrl: null };
      }
    }
    return { dataUrl: null };
  }
}
