import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { AppError, type ApprovalOption, type ProviderEvent } from '@kimi-bot/protocol';
import { isPathInside } from '@kimi-bot/tools';
import { minimalChildEnv } from '@kimi-bot/kimi-adapter';
import type { ToolLoopProvider, ToolSpec } from './tool-clients.js';

export const WORKSPACE_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'read_file',
    description: 'Read a UTF-8 text file inside the workspace. Path is relative to the workspace root.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace' },
        startLine: { type: 'integer', minimum: 1, description: 'First line (1-based, default 1)' },
        maxLines: { type: 'integer', minimum: 1, maximum: 400, description: 'Maximum lines to read (default 200)' },
      },
      required: ['path'],
    },
  },
  {
    name: 'list_directory',
    description: 'List files and subdirectories inside a workspace directory.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative directory path (default "." workspace root)' } },
      required: [],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file inside the workspace. Requires user approval in Kimia before writing.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace' },
        content: { type: 'string', description: 'Full UTF-8 content to write' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace an exact unique text snippet in an existing workspace file. Requires user approval in Kimia.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        oldText: { type: 'string' },
        newText: { type: 'string' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command inside the workspace root and return stdout/stderr. Requires user approval in Kimia.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run in workspace root' },
        timeoutSeconds: { type: 'integer', minimum: 1, maximum: 120 },
      },
      required: ['command'],
    },
  },
];

const SIDE_EFFECT_TOOLS = new Set(['write_file', 'edit_file', 'run_command']);

export interface ToolApprovalRequest {
  toolCallId: string;
  toolTitle: string;
  toolKind: string | null;
  actionClass: string;
  command: string | null;
  locations: string[];
  rawInput: unknown;
  options: ApprovalOption[];
}

export interface RunToolLoopOptions {
  provider: ToolLoopProvider;
  systemPreamble: string;
  workspaceRoot: string;
  appDataDir: string;
  readOnlyPolicy: boolean;
  maxSteps?: number;
  turnId: string;
  providerId?: string;
  apiStyle?: 'openai' | 'anthropic' | 'gemini' | 'ollama';
  signal: AbortSignal;
  onEvent: (ev: ProviderEvent) => void;
  requestApproval: (req: ToolApprovalRequest) => Promise<{ approved: boolean }>;
}

function resolveContainedPath(workspaceRoot: string, appDataDir: string, rawPath: string): string {
  const root = path.resolve(workspaceRoot);
  if (root === path.resolve(appDataDir) || isPathInside(root, path.resolve(appDataDir))) {
    throw new AppError('WORKSPACE_FORBIDDEN', 'Workspace cannot be inside Kimia internal application data directory');
  }
  if (typeof rawPath !== 'string' || !rawPath.trim()) throw new AppError('TOOL_BAD_ARGS', 'path argument is required');
  const full = path.resolve(root, rawPath);
  if (!isPathInside(full, root) && full !== root) throw new AppError('TOOL_OUT_OF_SCOPE', `Path escapes workspace root: ${rawPath}`);

  // Symlink escape check against nearest existing ancestor directory.
  let probe = fs.existsSync(full) ? full : path.dirname(full);
  while (!fs.existsSync(probe) && probe !== path.dirname(probe)) probe = path.dirname(probe);
  const realRoot = fs.realpathSync(root);
  const realAncestor = fs.existsSync(probe) ? fs.realpathSync(probe) : realRoot;
  if (!isPathInside(realAncestor, realRoot) && realAncestor !== realRoot) {
    throw new AppError('TOOL_OUT_OF_SCOPE', 'Path resolves through a symlink outside workspace');
  }
  return full;
}

function buildSandboxProfile(workspaceRoot: string, appDataDir: string): string {
  const esc = (p: string) => p.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const expand = (p: string): string[] => {
    const resolved = path.resolve(p);
    try {
      const real = fs.realpathSync(resolved);
      return real !== resolved ? [resolved, real] : [resolved];
    } catch {
      return [resolved];
    }
  };
  const home = process.env.HOME || '';
  const deniedRaw = [
    appDataDir,
    ...(home
      ? [
          path.join(home, '.ssh'),
          path.join(home, '.aws'),
          path.join(home, '.gnupg'),
          path.join(home, '.kube'),
          path.join(home, '.kimi-code'),
          path.join(home, '.gapcode'),
          path.join(home, '.claude'),
          path.join(home, '.codex'),
          path.join(home, '.cursor'),
          path.join(home, 'Library', 'Keychains'),
        ]
      : []),
  ];
  const denySet = new Set<string>();
  for (const d of deniedRaw) for (const p of expand(d)) denySet.add(p);
  const denyRules = [...denySet]
    .map((d) => `(deny file-read* file-write* (subpath "${esc(d)}"))`)
    .join('\n');
  const allowRules = expand(workspaceRoot)
    .map((ws) => `(allow file-read* file-write* (subpath "${esc(ws)}"))`)
    .join('\n');
  return [
    '(version 1)',
    '(allow default)',
    denyRules,
    // Keep workspace explicitly accessible even if located under a user directory.
    allowRules,
  ].join('\n');
}

export interface RunCommandSandboxPolicy {
  mode: 'seatbelt-deny-list' | 'unavailable';
  label: string;
  detail: string;
}

export function describeRunCommandSandboxPolicy(sandboxExecPath = '/usr/bin/sandbox-exec'): RunCommandSandboxPolicy {
  if (process.platform === 'darwin' && fs.existsSync(sandboxExecPath)) {
    return {
      mode: 'seatbelt-deny-list',
      label: 'macOS sandbox-exec deny-list (best-effort)',
      detail: 'API/local run_command uses a macOS Seatbelt deny-list blocking Kimia app data and common credential folders (~/.ssh, ~/.aws, ~/.gnupg, ~/.kube, ~/.kimi-code, ~/.gapcode, ~/.claude, ~/.codex, ~/.cursor, ~/Library/Keychains). It is NOT a full VM/container sandbox: network access and other readable paths remain accessible.',
    };
  }
  return {
    mode: 'unavailable',
    label: 'Sandbox unavailable (fail-closed)',
    detail: 'macOS sandbox-exec is unavailable on this host. Kimia refuses to run unsandboxed API/local run_command calls without explicit consent.',
  };
}

function runShellCommand(
  command: string,
  cwd: string,
  appDataDir: string,
  timeoutMs: number,
  signal: AbortSignal,
  opts?: { sandboxExecPath?: string; allowUnsandboxed?: boolean },
): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const sbPath = opts?.sandboxExecPath ?? '/usr/bin/sandbox-exec';
    const useSandbox = process.platform === 'darwin' && fs.existsSync(sbPath);
    if (!useSandbox && !opts?.allowUnsandboxed) {
      resolve({
        code: -1,
        output: 'Refused to run command: macOS sandbox-exec is unavailable on this host, so Kimia will not run unsandboxed shell commands without explicit consent.',
        timedOut: false,
      });
      return;
    }
    const exe = useSandbox ? sbPath : '/bin/zsh';
    const args = useSandbox
      ? ['-p', buildSandboxProfile(cwd, appDataDir), '/bin/zsh', '-f', '-c', command]
      : ['-f', '-c', command];
    let child: ChildProcess;
    try {
      child = spawn(exe, args, {
        cwd,
        env: minimalChildEnv({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin' }),
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: true,
      });
    } catch (err) {
      resolve({ code: -1, output: `Failed to spawn shell: ${(err as Error).message}`, timedOut: false });
      return;
    }
    let out = '';
    let timedOut = false;
    let settled = false;
    let killGraceTimer: NodeJS.Timeout | null = null;
    const killGroup = (sig: NodeJS.Signals) => {
      try { if (child.pid) process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* ignore */ } }
    };
    const terminateWithEscalation = () => {
      killGroup('SIGTERM');
      if (!killGraceTimer && !settled) {
        killGraceTimer = setTimeout(() => {
          if (!settled) killGroup('SIGKILL');
        }, 1500);
        killGraceTimer.unref?.();
      }
    };
    const onAbort = () => terminateWithEscalation();
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; terminateWithEscalation(); }, timeoutMs);
    if (signal.aborted) terminateWithEscalation();
    child.stdout?.on('data', (d: Buffer) => { if (out.length < 60000) out += d.toString('utf8'); });
    child.stderr?.on('data', (d: Buffer) => { if (out.length < 60000) out += d.toString('utf8'); });
    child.on('error', (err) => { out += `\nShell error: ${err.message}`; });
    child.on('close', (code) => {
      settled = true;
      clearTimeout(timer);
      if (killGraceTimer) clearTimeout(killGraceTimer);
      signal.removeEventListener('abort', onAbort);
      resolve({ code, output: out.slice(0, 12000), timedOut });
    });
  });
}

export async function executeWorkspaceTool(
  name: string,
  args: Record<string, unknown>,
  workspaceRoot: string,
  appDataDir: string,
  signal: AbortSignal,
  opts?: { sandboxExecPath?: string; allowUnsandboxed?: boolean },
): Promise<{ text: string; isError: boolean }> {
  try {
    if (name === 'list_directory') {
      const dir = resolveContainedPath(workspaceRoot, appDataDir, typeof args.path === 'string' ? args.path : '.');
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { text: 'Directory not found in workspace.', isError: true };
      const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 200).map((e) => `${e.isDirectory() ? '[dir]' : '[file]'} ${e.name}`);
      return { text: entries.length ? entries.join('\n') : '(empty directory)', isError: false };
    }
    if (name === 'read_file') {
      const file = resolveContainedPath(workspaceRoot, appDataDir, String(args.path || ''));
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { text: 'File not found in workspace.', isError: true };
      if (fs.statSync(file).size > 2_000_000) return { text: 'File too large (>2MB) to read in one step.', isError: true };
      const raw = fs.readFileSync(file, 'utf8');
      const start = Math.max(1, Number(args.startLine) || 1);
      const limit = Math.min(400, Math.max(1, Number(args.maxLines) || 200));
      const lines = raw.split(/\r?\n/);
      const slice = lines.slice(start - 1, start - 1 + limit).join('\n');
      return { text: slice.slice(0, 32000) || '(empty range)', isError: false };
    }
    if (name === 'write_file') {
      const content = typeof args.content === 'string' ? args.content : '';
      if (signal.aborted) return { text: 'Turn cancelled before file write.', isError: true };
      if (content.length > 200_000) return { text: 'Refused: file content exceeds 200,000 character safety limit.', isError: true };
      const file = resolveContainedPath(workspaceRoot, appDataDir, String(args.path || ''));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content, 'utf8');
      return { text: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${path.relative(workspaceRoot, file)}`, isError: false };
    }
    if (name === 'edit_file') {
      const file = resolveContainedPath(workspaceRoot, appDataDir, String(args.path || ''));
      const oldText = typeof args.oldText === 'string' ? args.oldText : '';
      const newText = typeof args.newText === 'string' ? args.newText : '';
      if (!oldText) return { text: 'oldText must be non-empty.', isError: true };
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { text: 'File not found in workspace.', isError: true };
      const content = fs.readFileSync(file, 'utf8');
      if (signal.aborted) return { text: 'Turn cancelled before file edit.', isError: true };
      const first = content.indexOf(oldText);
      if (first === -1) return { text: 'oldText not found in file; read the file first to copy exact text.', isError: true };
      if (content.indexOf(oldText, first + oldText.length) !== -1) return { text: 'oldText is not unique in file; include more surrounding lines.', isError: true };
      fs.writeFileSync(file, content.slice(0, first) + newText + content.slice(first + oldText.length), 'utf8');
      return { text: `Edited ${path.relative(workspaceRoot, file)} successfully.`, isError: false };
    }
    if (name === 'run_command') {
      const command = String(args.command || '').trim();
      if (!command) return { text: 'command is required.', isError: true };
      const timeoutSec = Math.min(120, Math.max(1, Number(args.timeoutSeconds) || 30));
      const res = await runShellCommand(command, workspaceRoot, appDataDir, timeoutSec * 1000, signal, opts);
      if (res.timedOut) return { text: `Command timed out after ${timeoutSec}s and was terminated.`, isError: true };
      return { text: (res.output.trim() || '(no output)') + `\n[exit code: ${res.code ?? 'unknown'}]`, isError: res.code !== 0 };
    }
    return { text: `Unknown tool '${name}'.`, isError: true };
  } catch (err) {
    return { text: `Tool error: ${(err as { message?: string })?.message || String(err)}`.slice(0, 1500), isError: true };
  }
}

export async function runToolLoop(opts: RunToolLoopOptions): Promise<{ stopReason: string; stepsUsed: number; text: string; sideEffectsCount: number }> {
  if (!opts.workspaceRoot || !fs.existsSync(opts.workspaceRoot) || !fs.statSync(opts.workspaceRoot).isDirectory()) {
    throw new AppError('WORKSPACE_INVALID', 'Workspace folder is missing or invalid; agent tool loop cannot run');
  }
  if (path.resolve(opts.workspaceRoot) === path.resolve(opts.appDataDir) || isPathInside(path.resolve(opts.workspaceRoot), path.resolve(opts.appDataDir))) {
    throw new AppError('WORKSPACE_INVALID', 'Refusing to use Kimia internal data directory as agent workspace');
  }

  const maxSteps = Math.min(24, Math.max(1, opts.maxSteps ?? 12));
  const tools = opts.readOnlyPolicy ? WORKSPACE_TOOL_SPECS.filter((t) => !SIDE_EFFECT_TOOLS.has(t.name)) : WORKSPACE_TOOL_SPECS;
  let stepsUsed = 0;
  let sideEffectsCount = 0;
  let lastText = '';

  for (let round = 1; round <= maxSteps; round++) {
    if (opts.signal.aborted) return { stopReason: 'cancelled', stepsUsed, text: lastText, sideEffectsCount };
    stepsUsed = round;

    const stepStart = Date.now();
    const { text, toolCalls, usage, model } = await opts.provider.step(tools);
    if (usage && typeof usage === 'object') {
      opts.onEvent({
        type: 'usage',
        usage: {
          ...usage,
          _providerId: opts.providerId,
          _model: model,
          _apiStyle: opts.apiStyle ?? 'openai',
          _attemptId: `step-${round}`,
          _durationMs: Date.now() - stepStart,
        },
      });
    }
    lastText = text || lastText;

    if (!toolCalls.length) {
      return { stopReason: opts.signal.aborted ? 'cancelled' : 'end_turn', stepsUsed, text: lastText, sideEffectsCount };
    }

    for (const call of toolCalls) {
      if (opts.signal.aborted) return { stopReason: 'cancelled', stepsUsed, text: lastText, sideEffectsCount };
      let parsedArgs: Record<string, unknown> = {};
      try {
        const a = JSON.parse(call.argumentsJson || '{}');
        if (a && typeof a === 'object') parsedArgs = a as Record<string, unknown>;
      } catch { /* keep empty */ }

      const isSideEffect = SIDE_EFFECT_TOOLS.has(call.name);
      if (isSideEffect && opts.readOnlyPolicy) {
        const deniedText = `Tool ${call.name} is disabled by Kimia plan/read-only policy. No action was executed.`;
        opts.onEvent({
          type: 'tool_call', toolCallId: call.id, title: `${call.name} (blocked by policy)`, kind: 'edit', status: 'failed', rawInput: parsedArgs, locations: [], content: null,
        });
        opts.onEvent({ type: 'tool_update', toolCallId: call.id, title: null, status: 'failed', rawOutput: deniedText, content: null, locations: null });
        opts.provider.appendToolResult(call, deniedText);
        continue;
      }

      const locations = typeof parsedArgs.path === 'string' ? [parsedArgs.path] : [];
      const title = call.name === 'run_command' ? 'Run terminal command' : call.name === 'write_file' ? 'Write workspace file' : call.name === 'edit_file' ? 'Edit workspace file' : call.name === 'read_file' ? 'Read workspace file' : 'List workspace files';
      opts.onEvent({
        type: 'tool_call', toolCallId: call.id, title, kind: call.name === 'run_command' ? 'execute' : isSideEffect ? 'edit' : 'read', status: 'in_progress', rawInput: parsedArgs, locations, content: null,
      });

      if (isSideEffect) {
        const approved = await opts.requestApproval({
          toolCallId: call.id,
          toolTitle: title,
          toolKind: call.name === 'run_command' ? 'execute' : 'edit',
          actionClass: call.name === 'run_command' ? 'shell_execute' : 'file_write',
          command: call.name === 'run_command' ? String(parsedArgs.command || '') : null,
          locations: call.name === 'run_command' ? [opts.workspaceRoot] : locations,
          rawInput: parsedArgs,
          options: [
            { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
          ],
        });
        if (!approved.approved) {
          const msg = 'User rejected or cancelled this action. No file or command was modified. Do not retry without new instructions.';
          opts.onEvent({ type: 'tool_update', toolCallId: call.id, title: null, status: 'failed', rawOutput: msg, content: null, locations: null });
          opts.provider.appendToolResult(call, msg);
          continue;
        }
        if (opts.signal.aborted) {
          const cancelMsg = 'Turn was cancelled while approval was pending. No tool action was executed.';
          opts.onEvent({ type: 'tool_update', toolCallId: call.id, title: null, status: 'failed', rawOutput: cancelMsg, content: null, locations: null });
          opts.provider.appendToolResult(call, cancelMsg);
          return { stopReason: 'cancelled', stepsUsed, text: lastText, sideEffectsCount };
        }
      }

      if (opts.signal.aborted) return { stopReason: 'cancelled', stepsUsed, text: lastText, sideEffectsCount };
      const result = await executeWorkspaceTool(call.name, parsedArgs, opts.workspaceRoot, opts.appDataDir, opts.signal);
      if (isSideEffect && !result.isError) sideEffectsCount++;
      opts.onEvent({ type: 'tool_update', toolCallId: call.id, title: null, status: result.isError ? 'failed' : 'completed', rawOutput: result.text.slice(0, 600), content: null, locations: null });
      opts.provider.appendToolResult(call, result.text);
    }
  }

  return { stopReason: 'end_turn', stepsUsed: maxSteps, text: lastText, sideEffectsCount };
}
