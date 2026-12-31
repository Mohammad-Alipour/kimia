import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';
import type { DetectedTool, ProviderConnectionState } from '@kimi-bot/protocol';
import { parseCliAuthStatus } from './auth-status.js';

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

const BUNDLE_TO_DESKTOP_INFO: Record<string, { providerId: string; shortLabel: string }> = {
  'app.gapgpt.gapwork': { providerId: 'gapcode', shortLabel: 'GapCode app' },
  'com.openai.chat': { providerId: 'openai', shortLabel: 'ChatGPT' },
  'com.openai.codex': { providerId: 'openai', shortLabel: 'ChatGPT' },
  'com.anthropic.claudefordesktop': { providerId: 'anthropic', shortLabel: 'Claude' },
  'com.moonshot.kimichat': { providerId: 'moonshot', shortLabel: 'Kimi' },
  'com.kimi.code.desktop': { providerId: 'moonshot', shortLabel: 'Kimi Code' },
  'com.todesktop.230313mzl4w4u92': { providerId: 'cursor', shortLabel: 'Cursor' },
  'ai.opencode.desktop': { providerId: 'opencode', shortLabel: 'OpenCode' },
  'com.google.antigravity': { providerId: 'google', shortLabel: 'Antigravity' },
  'com.electron.ollama': { providerId: 'ollama', shortLabel: 'Ollama' },
  'com.ollama.ollama': { providerId: 'ollama', shortLabel: 'Ollama' },
  'ai.elementlabs.lmstudio': { providerId: 'lm-studio', shortLabel: 'LM Studio' },
  'com.lmstudio.lmstudio': { providerId: 'lm-studio', shortLabel: 'LM Studio' },
};

const KNOWN_DESKTOP_NAME_TO_PROVIDER: Record<string, { providerId: string; shortLabel: string }> = {
  'GapGPT': { providerId: 'gapcode', shortLabel: 'GapCode app' },
  'ChatGPT': { providerId: 'openai', shortLabel: 'ChatGPT' },
  'Codex': { providerId: 'openai', shortLabel: 'Codex' },
  'Claude': { providerId: 'anthropic', shortLabel: 'Claude' },
  'Kimi': { providerId: 'moonshot', shortLabel: 'Kimi' },
  'Kimi Code': { providerId: 'moonshot', shortLabel: 'Kimi Code' },
  'Cursor': { providerId: 'cursor', shortLabel: 'Cursor' },
  'OpenCode': { providerId: 'opencode', shortLabel: 'OpenCode' },
  'Antigravity': { providerId: 'google', shortLabel: 'Antigravity' },
  'Antigravity IDE': { providerId: 'google', shortLabel: 'Antigravity IDE' },
  'Ollama': { providerId: 'ollama', shortLabel: 'Ollama' },
  'LM Studio': { providerId: 'lm-studio', shortLabel: 'LM Studio' },
};

const CLI_TO_PROVIDER: Record<string, { providerId: string; label: string; shortLabel: string; skipVersionExec?: boolean }> = {
  gapcode: { providerId: 'gapcode', label: 'GapCode CLI', shortLabel: 'GapCode CLI' },
  codex: { providerId: 'openai', label: 'Codex CLI', shortLabel: 'Codex' },
  claude: { providerId: 'anthropic', label: 'Claude Code CLI', shortLabel: 'Claude Code' },
  kimi: { providerId: 'moonshot', label: 'Kimi Code CLI', shortLabel: 'Kimi Code' },
  gemini: { providerId: 'google', label: 'Gemini CLI', shortLabel: 'Gemini CLI' },
  'cursor-agent': { providerId: 'cursor', label: 'Cursor Agent CLI', shortLabel: 'Cursor Agent' },
  opencode: { providerId: 'opencode', label: 'OpenCode CLI', shortLabel: 'OpenCode' },
  'opencode-cli': { providerId: 'opencode', label: 'OpenCode CLI', shortLabel: 'OpenCode CLI' },
  ollama: { providerId: 'ollama', label: 'Ollama CLI', shortLabel: 'Ollama' },
  lms: { providerId: 'lm-studio', label: 'LM Studio CLI', shortLabel: 'LM Studio' },
  // Antigravity CLI is never executed during discovery (version execution skipped, file lookup only).
  agy: { providerId: 'google', label: 'Antigravity CLI', shortLabel: 'Antigravity', skipVersionExec: true },
};

export function defaultCliSearchDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = os.homedir();
  const extras = [
    `${home}/.local/bin`,
    `${home}/.kimi-code/bin`,
    `${home}/.gapcode/bin`,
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
  return [...new Set([...fromEnv, ...extras])];
}

function cleanVersionLine(raw: string): string | null {
  for (const line of String(raw || '').split(/\r?\n/)) {
    const t = line.trim();
    if (t && t.length < 120) return t;
  }
  return null;
}

function buildProbeEnv(envPath: string): NodeJS.ProcessEnv {
  return {
    HOME: os.homedir(),
    USER: process.env.USER || os.userInfo().username,
    LOGNAME: process.env.LOGNAME || process.env.USER || '',
    SHELL: '/bin/zsh',
    PATH: envPath,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'dumb',
    TMPDIR: os.tmpdir(),
  };
}

function execWithCode(file: string, args: string[], timeoutMs: number, envPath: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 256 * 1024, env: buildProbeEnv(envPath), shell: false }, (err, stdout, stderr) => {
      let code: number | null = 0;
      if (err) {
        const ec = (err as { code?: number | string | null; killed?: boolean }).code;
        if ((err as { killed?: boolean }).killed) code = null;
        else code = typeof ec === 'number' ? ec : 1;
      }
      resolve({ code, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function readPlistField(plistPath: string, key: string): string | null {
  try {
    const out = execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plistPath], {
      timeout: 1500,
      maxBuffer: 32 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return String(out).trim().slice(0, 200) || null;
  } catch {
    return null;
  }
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

export function findBundledOpenCodeCli(appDirectories: string[]): string | null {
  for (const dir of appDirectories) {
    const p = path.join(dir, 'OpenCode.app', 'Contents', 'Resources', 'opencode-cli');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* continue */ }
  }
  return null;
}

function suggestedOptionIdsForDetected(providerId: string, kind: DetectedTool['kind']): string[] {
  switch (providerId) {
    case 'openai':
      return kind === 'cli' ? ['openai-codex-session', 'openai-codex-oauth', 'openai-api-key'] : ['openai-codex-oauth', 'openai-api-key'];
    case 'anthropic':
      return kind === 'cli' ? ['anthropic-claude-session', 'anthropic-claude-oauth', 'anthropic-api-key'] : ['anthropic-claude-oauth', 'anthropic-api-key'];
    case 'moonshot': return ['moonshot-kimi-builtin', 'moonshot-api-key'];
    case 'google': return ['google-gemini-api-key', 'google-gemini-cli-acp'];
    case 'cursor': return kind === 'cli' ? ['cursor-session', 'cursor-oauth', 'cursor-api-key'] : ['cursor-oauth', 'cursor-api-key'];
    case 'gapcode': return kind === 'cli' ? ['gapcode-session', 'gapcode-oauth', 'gapcode-api-key'] : ['gapcode-oauth', 'gapcode-api-key'];
    case 'opencode': return ['opencode-acp'];
    case 'ollama': return ['ollama-detected'];
    case 'lm-studio': return ['lm-studio-detected'];
    default: return [];
  }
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
  const desktopAppsByProvider = new Map<string, string[]>();

  const push = (t: DetectedTool) => {
    const key = `${t.kind}:${t.providerId}:${t.path || t.name}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    results.push(t);
  };

  // 1. Desktop apps: Info.plist bundle metadata only. Never launched, never read user data.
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
      const byBundle = bundleId ? BUNDLE_TO_DESKTOP_INFO[bundleId] : undefined;
      const byName = KNOWN_DESKTOP_NAME_TO_PROVIDER[appBase];
      const info = byBundle || byName || null;
      if (!info) continue;
      const shortLabel = bundleId === 'com.openai.codex' && appBase === 'ChatGPT' ? 'ChatGPT' : info.shortLabel;
      const providerId = info.providerId;

      const list = desktopAppsByProvider.get(providerId) || [];
      list.push(appPath);
      desktopAppsByProvider.set(providerId, list);

      push({
        id: `desktop:${providerId}:${appPath}`,
        providerId,
        kind: 'desktop',
        name: appBase,
        shortLabel,
        installed: true,
        path: appPath,
        bundleId,
        version,
        running: false,
        status: 'detected',
        detail: `${shortLabel} app installed. Detected apps are not automatically connected.`,
        suggestedMethods: providerId === 'moonshot' ? ['builtin-kimi', 'api-key'] : providerId === 'ollama' || providerId === 'lm-studio' ? ['local-endpoint'] : ['api-key', 'oauth-cli'],
        suggestedOptionIds: suggestedOptionIdsForDetected(providerId, 'desktop'),
        linkedConnectionId: null,
      });
    }
  }

  // 2. CLI tools: executable lookup + --version (never agy) + official status command with strict JSON/exit parsing.
  const cliResults = await Promise.all(
    Object.entries(CLI_TO_PROVIDER)
      .filter(([cliName]) => !skipCliNames.has(cliName) && !(cliName === 'opencode-cli' && Object.keys(CLI_TO_PROVIDER).includes('opencode') && resolveCliOnDisk('opencode', cliDirs)))
      .map(async ([cliName, meta]): Promise<DetectedTool | null> => {
        const found = resolveCliOnDisk(cliName, cliDirs);
        if (!found) return null;
        let version: string | null = null;
        if (!meta.skipVersionExec) {
          const vr = await execWithCode(found, ['--version'], 8000, envPath);
          version = cleanVersionLine(`${vr.stdout}\n${vr.stderr}`);
        }

        let status: ProviderConnectionState = version ? 'installed' : 'detected';
        let detail = `${meta.shortLabel} installed. Authentication not verified.`;
        if (checkAuth && !meta.skipVersionExec) {
          if (cliName === 'codex') {
            const r = await execWithCode(found, ['login', 'status'], 8000, envPath);
            const p = parseCliAuthStatus('codex', r.code, r.stdout, r.stderr);
            status = p.status; detail = p.detail;
          } else if (cliName === 'claude') {
            const r = await execWithCode(found, ['auth', 'status'], 8000, envPath);
            const p = parseCliAuthStatus('claude', r.code, r.stdout, r.stderr);
            status = p.status; detail = p.detail;
          } else if (cliName === 'cursor-agent') {
            const r = await execWithCode(found, ['status', '--format', 'json'], 8000, envPath);
            const p = parseCliAuthStatus('cursor', r.code, r.stdout, r.stderr);
            status = p.status; detail = p.detail;
          } else if (cliName === 'gapcode') {
            const r = await execWithCode(found, ['login', 'status'], 8000, envPath);
            const p = parseCliAuthStatus('gapcode', r.code, r.stdout, r.stderr);
            status = p.status; detail = p.detail;
          } else if (version) {
            status = 'installed';
            detail = `${meta.shortLabel} installed (version detected; sign-in not verified).`;
          }
        }

        return {
          id: `cli:${meta.providerId}:${found}`,
          providerId: meta.providerId,
          kind: 'cli',
          name: meta.label,
          shortLabel: meta.shortLabel,
          installed: true,
          path: found,
          bundleId: null,
          version,
          running: false,
          status,
          detail,
          suggestedMethods: providerIdToMethods(meta.providerId),
          suggestedOptionIds: suggestedOptionIdsForDetected(meta.providerId, 'cli'),
          linkedConnectionId: null,
        };
      }),
  );
  for (const item of cliResults) if (item) push(item);

  // Bundled OpenCode CLI inside OpenCode.app (if not already on PATH).
  if (!skipCliNames.has('opencode') && !results.some((r) => r.kind === 'cli' && r.providerId === 'opencode')) {
    for (const openCodeAppDir of desktopAppsByProvider.get('opencode') || []) {
      const bundled = path.join(openCodeAppDir, 'Contents', 'Resources', 'opencode-cli');
      if (!fs.existsSync(bundled)) continue;
      try { fs.accessSync(bundled, fs.constants.X_OK); } catch { continue; }
      const vr = await execWithCode(bundled, ['--version'], 3000, envPath);
      push({
        id: `cli:opencode:${bundled}`,
        providerId: 'opencode',
        kind: 'cli',
        name: 'OpenCode CLI',
        shortLabel: 'OpenCode',
        installed: true,
        path: bundled,
        bundleId: null,
        version: cleanVersionLine(`${vr.stdout}\n${vr.stderr}`),
        running: false,
        status: 'installed',
        detail: 'Official OpenCode CLI available inside OpenCode.app.',
        suggestedMethods: ['acp'],
        suggestedOptionIds: ['opencode-acp'],
        linkedConnectionId: null,
      });
      break;
    }
  }

  // Bundled GapCode CLI inside GapGPT.app (Contents/MacOS/gapcode) when standalone CLI is absent.
  if (!skipCliNames.has('gapcode') && !results.some((r) => r.kind === 'cli' && r.providerId === 'gapcode')) {
    const appDirsToCheck = [...new Set([
      ...(desktopAppsByProvider.get('gapcode') || []),
      '/Applications/GapGPT.app',
      path.join(os.homedir(), 'Applications', 'GapGPT.app'),
    ])];
    for (const gapAppDir of appDirsToCheck) {
      const bundled = path.join(gapAppDir, 'Contents', 'MacOS', 'gapcode');
      if (!fs.existsSync(bundled)) continue;
      try { fs.accessSync(bundled, fs.constants.X_OK); } catch { continue; }
      const vr = await execWithCode(bundled, ['--version'], 8000, envPath);
      const ver = cleanVersionLine(`${vr.stdout}\n${vr.stderr}`);
      let bStatus: ProviderConnectionState = ver ? 'installed' : 'detected';
      let bDetail = 'GapCode CLI bundled inside GapGPT.app.';
      if (checkAuth) {
        const r = await execWithCode(bundled, ['login', 'status'], 8000, envPath);
        const p = parseCliAuthStatus('gapcode', r.code, r.stdout, r.stderr);
        bStatus = p.status; bDetail = p.detail;
      }
      push({
        id: `cli:gapcode:${bundled}`,
        providerId: 'gapcode',
        kind: 'cli',
        name: 'GapCode CLI',
        shortLabel: 'GapCode CLI',
        installed: true,
        path: bundled,
        bundleId: null,
        version: ver,
        running: false,
        status: bStatus,
        detail: bDetail,
        suggestedMethods: providerIdToMethods('gapcode'),
        suggestedOptionIds: suggestedOptionIdsForDetected('gapcode', 'cli'),
        linkedConnectionId: null,
      });
      break;
    }
  }

  // 3. Local inference servers (loopback read-only queries).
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
        shortLabel: 'Ollama',
        installed: true,
        path: ollamaBase,
        bundleId: null,
        version: ver,
        running: true,
        status: 'ready',
        detail: `Local server running with ${models} model(s) installed. Ready to use without an account.`,
        suggestedMethods: ['local-endpoint'],
        suggestedOptionIds: ['ollama-detected'],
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
        shortLabel: 'LM Studio',
        installed: true,
        path: lmsBase,
        bundleId: null,
        version: null,
        running: true,
        status: 'ready',
        detail: `Local server serving ${count} model(s). Ready to use without an account.`,
        suggestedMethods: ['local-endpoint'],
        suggestedOptionIds: ['lm-studio-detected'],
        linkedConnectionId: null,
      });
    }
  }

  return results.sort((a, b) => a.name.localeCompare(b.name));
}

function providerIdToMethods(providerId: string): DetectedTool['suggestedMethods'] {
  switch (providerId) {
    case 'openai': return ['oauth-cli', 'api-key', 'cli-session'];
    case 'anthropic': return ['oauth-cli', 'api-key', 'cli-session'];
    case 'moonshot': return ['builtin-kimi', 'api-key'];
    case 'google': return ['api-key', 'acp'];
    case 'cursor': return ['oauth-cli', 'api-key', 'cli-session'];
    case 'gapcode': return ['oauth-cli', 'api-key', 'cli-session'];
    case 'opencode': return ['acp'];
    case 'ollama':
    case 'lm-studio': return ['local-endpoint'];
    default: return [];
  }
}
