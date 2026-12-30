import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { DetectedTool, ProviderConnectionState } from '@kimi-bot/protocol';
import { UNIVERSAL_PROVIDER_CATALOG } from './catalog.js';

const execFileAsync = promisify(execFile);

export interface DiscoveryScanOptions {
  appDirectories?: string[];
  cliSearchDirs?: string[];
  skipBundleIds?: string[];
  skipAppNames?: string[];
  skipCliNames?: string[];
  probeLocalServers?: boolean;
  checkCliAuth?: boolean;
  ollamaProbeUrl?: string;
  lmStudioProbeUrl?: string;
  timeoutMs?: number;
}

const KNOWN_DESKTOP_NAME_TO_PROVIDER: Record<string, string> = {
  'ChatGPT': 'openai-codex',
  'Codex': 'openai-codex',
  'Claude': 'anthropic-claude',
  'Kimi': 'kimi-code',
  'Kimi Code': 'kimi-code',
  'Cursor': 'cursor',
  'OpenCode': 'opencode',
  'Antigravity': 'google-antigravity',
  'Antigravity IDE': 'google-antigravity',
  'Ollama': 'ollama',
  'LM Studio': 'lm-studio',
};

const CLI_TO_PROVIDER: Record<string, { providerId: string; label: string; skipVersionExec?: boolean }> = {
  codex: { providerId: 'openai-codex', label: 'Codex CLI' },
  claude: { providerId: 'anthropic-claude', label: 'Claude Code CLI' },
  kimi: { providerId: 'kimi-code', label: 'Kimi Code CLI' },
  gemini: { providerId: 'google-gemini', label: 'Gemini CLI' },
  'cursor-agent': { providerId: 'cursor', label: 'Cursor Agent CLI' },
  opencode: { providerId: 'opencode', label: 'OpenCode CLI' },
  'opencode-cli': { providerId: 'opencode', label: 'OpenCode CLI' },
  ollama: { providerId: 'ollama', label: 'Ollama CLI' },
  lms: { providerId: 'lm-studio', label: 'LM Studio CLI' },
  agy: { providerId: 'google-antigravity', label: 'Antigravity CLI', skipVersionExec: true },
};

export function defaultCliSearchDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = os.homedir();
  const extras = [
    `${home}/.local/bin`,
    `${home}/.kimi-code/bin`,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    `${home}/.bun/bin`,
    `${home}/.npm-global/bin`,
    `${home}/Library/pnpm`,
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  const fromEnv = (env.PATH || '').split(':').filter(Boolean);
  const all = [...fromEnv, ...extras];
  return [...new Set(all)];
}

function cleanVersionLine(raw: string): string | null {
  for (const line of String(raw || '').split(/\r?\n/)) {
    const t = line.trim();
    if (t && t.length < 120) return t;
  }
  return null;
}

async function execQuiet(file: string, args: string[], timeoutMs: number, envPath?: string): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    HOME: os.homedir(),
    USER: process.env.USER || os.userInfo().username,
    LOGNAME: process.env.LOGNAME || process.env.USER || '',
    SHELL: '/bin/zsh',
    PATH: envPath || defaultCliSearchDirs().join(':'),
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'dumb',
    TMPDIR: os.tmpdir(),
  };
  try {
    const res = await execFileAsync(file, args, { timeout: timeoutMs, maxBuffer: 256 * 1024, env, shell: false });
    return { ok: true, stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; killed?: boolean; signal?: string; message?: string };
    return { ok: false, stdout: String(e.stdout || ''), stderr: String(e.stderr || e.message || '') };
  }
}

function readPlistField(plistPath: string, key: string): string | null {
  try {
    const out = execFileSyncPlist(plistPath, key);
    return out ? out.trim().slice(0, 200) : null;
  } catch {
    return null;
  }
}

function execFileSyncPlist(plistPath: string, key: string): string | null {
  const out = execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plistPath], { timeout: 1500, maxBuffer: 32 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  return String(out).trim() || null;
}

function redactEmails(s: string): string {
  return s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[account]').slice(0, 400);
}

async function probeCliAuthState(binaryName: string, binaryPath: string, envPath: string): Promise<{ status: ProviderConnectionState; detail: string | null } | null> {
  if (binaryName === 'codex') {
    const r = await execQuiet(binaryPath, ['login', 'status'], 4500, envPath);
    const combined = `${r.stdout}\n${r.stderr}`;
    if (/not logged in/i.test(combined)) return { status: 'auth_required', detail: 'Codex CLI installed; official `codex login status` reports not signed in.' };
    if (r.ok && /logged in/i.test(combined)) {
      const viaChatGpt = /chatgpt/i.test(combined);
      return { status: 'available', detail: viaChatGpt ? 'Codex CLI ready with an authorized ChatGPT account session (reported by official CLI).' : 'Codex CLI ready with authorized API credentials (reported by official CLI).' };
    }
    return null;
  }
  if (binaryName === 'claude') {
    const r = await execQuiet(binaryPath, ['auth', 'status'], 5000, envPath);
    if (r.stdout.trim()) {
      try {
        const j = JSON.parse(r.stdout) as { loggedIn?: boolean; authMethod?: string };
        if (typeof j.loggedIn === 'boolean') {
          return j.loggedIn
            ? { status: 'available', detail: `Claude Code signed in (auth method: ${String(j.authMethod || 'account')}, verified via official 'claude auth status').` }
            : { status: 'auth_required', detail: 'Claude Code installed; claude auth status reports not signed in.' };
        }
      } catch { /* fall through */ }
    }
    return null;
  }
  if (binaryName === 'cursor-agent') {
    const r = await execQuiet(binaryPath, ['status', '--format', 'json'], 5000, envPath);
    const combined = `${r.stdout}\n${r.stderr}`;
    try {
      const j = JSON.parse(r.stdout) as Record<string, unknown>;
      const boolField = typeof j.authenticated === 'boolean' ? j.authenticated : typeof j.isAuthenticated === 'boolean' ? j.isAuthenticated : typeof j.loggedIn === 'boolean' ? j.loggedIn : null;
      if (boolField !== null) {
        return boolField
          ? { status: 'available', detail: 'Cursor Agent authenticated (reported by official cursor-agent status).' }
          : { status: 'auth_required', detail: 'Cursor Agent installed; cursor-agent status reports authentication required.' };
      }
    } catch { /* text output */ }
    if (/logged out|not logged in|unauthenticated/i.test(combined)) return { status: 'auth_required', detail: 'Cursor Agent installed; sign-in required.' };
    if (r.ok && /logged in|authenticated|@/i.test(combined)) return { status: 'available', detail: `Cursor Agent session active (${redactEmails(r.stdout).trim().split('\n')[0] || 'authenticated'})` };
    return null;
  }
  return null;
}

async function probeHttpJson(url: string, timeoutMs: number): Promise<{ ok: boolean; data?: unknown }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false };
    return { ok: true, data: await res.json() };
  } catch {
    return { ok: false };
  }
}

export function resolveCliOnDisk(binaryName: string, searchDirs: string[]): string | null {
  for (const dir of searchDirs) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const full = path.join(dir, binaryName);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      const st = fs.statSync(full);
      if (st.isFile()) return full;
    } catch {
      // continue
    }
  }
  return null;
}

export async function scanLocalAiTools(opts: DiscoveryScanOptions = {}): Promise<DetectedTool[]> {
  const appDirs = opts.appDirectories ?? ['/Applications', path.join(os.homedir(), 'Applications')];
  const cliDirs = opts.cliSearchDirs ?? defaultCliSearchDirs();
  const skipBundleIds = new Set(opts.skipBundleIds || []);
  const skipAppNames = new Set(opts.skipAppNames || []);
  const skipCliNames = new Set(opts.skipCliNames || []);
  const checkAuth = opts.checkCliAuth ?? true;
  const envPath = [...new Set([...cliDirs, ...defaultCliSearchDirs()])].join(':');
  const results: DetectedTool[] = [];
  const seenKeys = new Set<string>();
  const desktopBundleByProvider = new Map<string, string[]>();

  const push = (t: DetectedTool) => {
    const key = `${t.kind}:${t.providerId}:${t.path || t.name}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    results.push(t);
  };

  // 1. Desktop apps: read only non-personal Info.plist metadata (bundle id + version). Never launch apps or read user files.
  for (const dir of appDirs) {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (!ent.isDirectory() || !ent.name.endsWith('.app')) continue;
      const appBase = ent.name.slice(0, -4);
      if (skipAppNames.has(appBase)) continue;
      const appPath = path.join(dir, ent.name);
      const plist = path.join(appPath, 'Contents', 'Info.plist');
      if (!fs.existsSync(plist)) continue;
      const bundleId = readPlistField(plist, 'CFBundleIdentifier');
      if (bundleId && skipBundleIds.has(bundleId)) continue;
      const version = readPlistField(plist, 'CFBundleShortVersionString');
      const providerId = (bundleId && findProviderForBundle(bundleId)) || KNOWN_DESKTOP_NAME_TO_PROVIDER[appBase] || null;
      if (!providerId) continue;
      const arr = desktopBundleByProvider.get(providerId) || [];
      arr.push(appPath);
      desktopBundleByProvider.set(providerId, arr);

      const name = appBase;
      let detail = `${name} desktop app installed${version ? ` (v${version})` : ''}.`;
      let suggestedMethods: DetectedTool['suggestedMethods'] = [];
      if (providerId === 'openai-codex') {
        detail = 'ChatGPT / Codex desktop app installed. Connect with an OpenAI API key or Codex OAuth/local session.';
        suggestedMethods = ['api-key', 'oauth-cli', 'cli-session'];
      } else if (providerId === 'anthropic-claude') {
        detail = 'Claude desktop app installed. Connect via Anthropic API key or official Claude Code session.';
        suggestedMethods = ['api-key', 'oauth-cli', 'cli-session'];
      } else if (providerId === 'kimi-code') {
        detail = `${name} installed. Use built-in Kimi Code (ACP) or Moonshot AI API key.`;
        suggestedMethods = ['builtin-kimi', 'api-key'];
      } else if (providerId === 'cursor') {
        detail = 'Cursor IDE installed. Official programmatic connection uses Cursor Agent CLI or a Cursor API key.';
        suggestedMethods = ['oauth-cli', 'api-key', 'cli-session'];
      } else if (providerId === 'opencode') {
        detail = 'OpenCode Desktop installed. Official agent integration uses OpenCode ACP.';
        suggestedMethods = ['acp'];
      } else if (providerId === 'google-antigravity') {
        detail = 'Antigravity app detected (metadata only; never launched by scanner). Programmatic connection uses Antigravity CLI (agy acp).';
        suggestedMethods = ['acp'];
      } else if (providerId === 'ollama') {
        detail = 'Ollama app installed. Open Ollama or connect to a running local Ollama server.';
        suggestedMethods = ['local-endpoint'];
      } else if (providerId === 'lm-studio') {
        detail = 'LM Studio installed. Start the LM Studio local server and connect on port 1234 (or custom URL).';
        suggestedMethods = ['local-endpoint'];
      }

      push({
        id: `desktop:${providerId}:${appPath}`,
        providerId,
        kind: 'desktop',
        name,
        installed: true,
        path: appPath,
        bundleId,
        version,
        running: false,
        status: 'installed',
        detail,
        suggestedMethods: suggestedMethods.length ? suggestedMethods : getDefaultSuggestedMethods(providerId),
        linkedConnectionId: null,
      });
    }
  }

  // 2. CLI binaries: executable lookup on augmented PATH + `--version` + official read-only status commands (never credential files).
  const seenCliProvider = new Set<string>();
  for (const [cliName, meta] of Object.entries(CLI_TO_PROVIDER)) {
    if (skipCliNames.has(cliName)) continue;
    if (cliName === 'opencode-cli' && seenCliProvider.has('opencode')) continue;
    const found = resolveCliOnDisk(cliName, cliDirs);
    if (!found) continue;
    if (cliName === 'opencode') seenCliProvider.add('opencode');

    let version: string | null = null;
    if (!meta.skipVersionExec) {
      const vr = await execQuiet(found, ['--version'], 3000, envPath);
      version = cleanVersionLine(`${vr.stdout}\n${vr.stderr}`);
    }

    let status: ProviderConnectionState = 'installed';
    let detail = `${meta.label} found at ${found}${version ? ` (${version})` : ''}.`;
    const running = false;
    if (checkAuth && !meta.skipVersionExec) {
      const authProbe = await probeCliAuthState(cliName, found, envPath).catch(() => null);
      if (authProbe) {
        status = authProbe.status;
        detail = authProbe.detail || detail;
      } else if (version) {
        status = 'available';
        detail = `${meta.label} v${version} installed and executable.`;
      }
    }

    push({
      id: `cli:${meta.providerId}:${found}`,
      providerId: meta.providerId,
      kind: 'cli',
      name: meta.label,
      installed: true,
      path: found,
      bundleId: null,
      version,
      running,
      status,
      detail,
      suggestedMethods: getCliSuggestedMethods(meta.providerId),
      linkedConnectionId: null,
    });
  }

  // Bundled OpenCode CLI inside OpenCode.app (official binary shipped by OpenCode Desktop).
  if (!skipCliNames.has('opencode') && !results.some((r) => r.kind === 'cli' && r.providerId === 'opencode')) {
    for (const openCodeAppDir of desktopBundleByProvider.get('opencode') || []) {
      const bundled = path.join(openCodeAppDir, 'Contents', 'Resources', 'opencode-cli');
      if (!fs.existsSync(bundled)) continue;
      try { fs.accessSync(bundled, fs.constants.X_OK); } catch { continue; }
      const vr = await execQuiet(bundled, ['--version'], 3000, envPath).catch(() => ({ ok: false, stdout: '', stderr: '' }));
      const version = cleanVersionLine(`${vr.stdout}\n${vr.stderr}`);
      push({
        id: `cli:opencode:${bundled}`,
        providerId: 'opencode',
        kind: 'cli',
        name: 'OpenCode CLI (bundled in OpenCode.app)',
        installed: true,
        path: bundled,
        bundleId: null,
        version,
        running: false,
        status: 'available',
        detail: `Official OpenCode CLI found inside OpenCode.app${version ? ` (${version})` : ''}; usable for OpenCode ACP.`,
        suggestedMethods: ['acp'],
        linkedConnectionId: null,
      });
      break;
    }
  }

  // 3. Known local inference servers (loopback HTTP only, read-only model/version queries).
  if (opts.probeLocalServers !== false) {
    const ollamaBase = (opts.ollamaProbeUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const oTags = await probeHttpJson(`${ollamaBase}/api/tags`, 1500);
    const oVer = await probeHttpJson(`${ollamaBase}/api/version`, 1200);
    if (oTags.ok) {
      const models = Array.isArray((oTags.data as { models?: unknown[] })?.models) ? ((oTags.data as { models: unknown[] }).models).length : 0;
      const ver = (oVer.data as { version?: string } | undefined)?.version || null;
      push({
        id: `local-server:ollama:${ollamaBase}`,
        providerId: 'ollama',
        kind: 'local-server',
        name: 'Ollama local server',
        installed: true,
        path: ollamaBase,
        bundleId: null,
        version: ver,
        running: true,
        status: 'ready',
        detail: `Reachable on loopback at ${ollamaBase} with ${models} installed model(s). No account or API key required.`,
        suggestedMethods: ['local-endpoint'],
        linkedConnectionId: null,
      });
    }

    const lmsBase = (opts.lmStudioProbeUrl || 'http://127.0.0.1:1234/v1').replace(/\/+$/, '');
    const lModels = await probeHttpJson(`${lmsBase}/models`, 1500);
    if (lModels.ok) {
      const dataArr = (lModels.data as { data?: unknown[] } | undefined)?.data;
      const count = Array.isArray(dataArr) ? dataArr.length : 0;
      push({
        id: `local-server:lm-studio:${lmsBase}`,
        providerId: 'lm-studio',
        kind: 'local-server',
        name: 'LM Studio local server',
        installed: true,
        path: lmsBase,
        bundleId: null,
        version: null,
        running: true,
        status: 'ready',
        detail: `LM Studio local server reachable at ${lmsBase} serving ${count} model(s). No account required.`,
        suggestedMethods: ['local-endpoint'],
        linkedConnectionId: null,
      });
    }
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

function findProviderForBundle(bundleId: string): string | null {
  for (const entry of UNIVERSAL_PROVIDER_CATALOG) {
    if (entry.desktopBundleIds.includes(bundleId)) return entry.id;
  }
  return null;
}

function getDefaultSuggestedMethods(providerId: string): DetectedTool['suggestedMethods'] {
  const entry = UNIVERSAL_PROVIDER_CATALOG.find((p) => p.id === providerId);
  return entry ? entry.methods.slice(0, 3).map((m) => m.method) : [];
}

function getCliSuggestedMethods(providerId: string): DetectedTool['suggestedMethods'] {
  switch (providerId) {
    case 'openai-codex': return ['oauth-cli', 'cli-session', 'api-key'];
    case 'anthropic-claude': return ['oauth-cli', 'cli-session', 'api-key'];
    case 'kimi-code': return ['builtin-kimi', 'api-key'];
    case 'google-gemini': return ['acp', 'api-key'];
    case 'google-antigravity': return ['acp'];
    case 'cursor': return ['oauth-cli', 'cli-session', 'api-key'];
    case 'opencode': return ['acp'];
    case 'ollama': return ['local-endpoint'];
    case 'lm-studio': return ['local-endpoint'];
    default: return [];
  }
}

export function findBundledOpenCodeCli(appDirectories: string[]): string | null {
  for (const dir of appDirectories) {
    const p = path.join(dir, 'OpenCode.app', 'Contents', 'Resources', 'opencode-cli');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* continue */ }
  }
  return null;
}
