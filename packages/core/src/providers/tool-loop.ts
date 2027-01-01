import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError, type ApprovalOption, type ProviderEvent } from '@kimi-bot/protocol';
import {
  isPathInside,
  MAX_WRITE_INPUT_BYTES,
  MAX_EDIT_EXISTING_BYTES,
  MAX_EDIT_RESULT_BYTES,
  isBinaryContent,
  hashFileSha256Sync,
  writeFileStagedAtomic,
} from '@kimi-bot/tools';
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
      additionalProperties: false,
    },
  },
  {
    name: 'list_directory',
    description: 'List files and subdirectories inside a workspace directory.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative directory path (default "." workspace root)' } },
      required: [],
      additionalProperties: false,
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
      additionalProperties: false,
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
      additionalProperties: false,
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
      additionalProperties: false,
    },
  },
];

const SIDE_EFFECT_TOOLS = new Set(['write_file', 'edit_file', 'run_command']);

const ReadFileArgsSchema = z.object({
  path: z.string().min(1).max(4096),
  startLine: z.number().int().min(1).max(100_000_000).optional(),
  maxLines: z.number().int().min(1).max(400).optional(),
}).strict();
const ListDirectoryArgsSchema = z.object({
  path: z.string().max(4096).optional(),
}).strict();
const WriteFileArgsSchema = z.object({
  path: z.string().min(1).max(4096),
  content: z.string().refine((s) => Buffer.byteLength(s, 'utf8') <= MAX_WRITE_INPUT_BYTES, `content exceeds ${MAX_WRITE_INPUT_BYTES} byte limit`),
}).strict();
const EditFileArgsSchema = z.object({
  path: z.string().min(1).max(4096),
  oldText: z.string().min(1),
  newText: z.string().refine((s) => Buffer.byteLength(s, 'utf8') <= MAX_WRITE_INPUT_BYTES, `newText exceeds ${MAX_WRITE_INPUT_BYTES} byte limit`),
}).strict();
const RunCommandArgsSchema = z.object({
  command: z.string().min(1).max(20_000),
  timeoutSeconds: z.number().int().min(1).max(120).optional(),
}).strict();

const TOOL_ARG_SCHEMAS: Record<string, z.ZodType<Record<string, unknown>>> = {
  read_file: ReadFileArgsSchema as unknown as z.ZodType<Record<string, unknown>>,
  list_directory: ListDirectoryArgsSchema as unknown as z.ZodType<Record<string, unknown>>,
  write_file: WriteFileArgsSchema as unknown as z.ZodType<Record<string, unknown>>,
  edit_file: EditFileArgsSchema as unknown as z.ZodType<Record<string, unknown>>,
  run_command: RunCommandArgsSchema as unknown as z.ZodType<Record<string, unknown>>,
};

export function validateWorkspaceToolArgs(name: string, raw: unknown): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const schema = TOOL_ARG_SCHEMAS[name];
  if (!schema) return { ok: true, args: (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw as Record<string, unknown> : {} };
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, args: parsed.data };
  const first = parsed.error.issues[0];
  const where = first?.path?.length ? `${first.path.join('.')}: ` : '';
  return { ok: false, error: `Invalid ${name} arguments (${where}${first?.message ?? 'schema mismatch'})`.slice(0, 300) };
}

function toolTitleFor(name: string): string {
  return name === 'run_command' ? 'Run terminal command' : name === 'write_file' ? 'Write workspace file' : name === 'edit_file' ? 'Edit workspace file' : name === 'read_file' ? 'Read workspace file' : 'List workspace files';
}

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

function hasLstat(p: string): boolean {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

function resolveContainedPath(workspaceRoot: string, appDataDir: string, rawPath: string): string {
  const root = path.resolve(workspaceRoot);
  if (root === path.resolve(appDataDir) || isPathInside(root, path.resolve(appDataDir))) {
    throw new AppError('WORKSPACE_FORBIDDEN', 'Workspace cannot be inside Kimia internal application data directory');
  }
  if (typeof rawPath !== 'string' || !rawPath.trim()) throw new AppError('TOOL_BAD_ARGS', 'path argument is required');
  const full = path.resolve(root, rawPath);
  if (!isPathInside(full, root) && full !== root) throw new AppError('TOOL_OUT_OF_SCOPE', `Path escapes workspace root: ${rawPath}`);

  // lstat-based ancestor walk: broken symlinks are never mistaken for non-existent path segments.
  let probe = full;
  while (!hasLstat(probe) && probe !== path.dirname(probe)) probe = path.dirname(probe);
  const realRoot = fs.realpathSync(root);
  let realProbe: string;
  try {
    realProbe = fs.realpathSync(probe);
  } catch {
    throw new AppError('TOOL_OUT_OF_SCOPE', 'Path contains a broken or unresolvable symbolic link');
  }
  if (!isPathInside(realProbe, realRoot) && realProbe !== realRoot) {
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
  opts?: { sandboxExecPath?: string; allowUnsandboxed?: boolean; expectedTargetSha256?: string | null },
): Promise<{ text: string; isError: boolean }> {
  try {
    const validated = validateWorkspaceToolArgs(name, args);
    if (!validated.ok) return { text: validated.error, isError: true };
    args = validated.args;
    const realWsRoot = fs.realpathSync(workspaceRoot);
    if (name === 'list_directory') {
      const dir = resolveContainedPath(workspaceRoot, appDataDir, typeof args.path === 'string' ? args.path : '.');
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { text: 'Directory not found in workspace.', isError: true };
      const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 200).map((e) => `${e.isDirectory() ? '[dir]' : '[file]'} ${e.name}`);
      return { text: entries.length ? entries.join('\n') : '(empty directory)', isError: false };
    }
    if (name === 'read_file') {
      const file = resolveContainedPath(workspaceRoot, appDataDir, String(args.path));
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
      const content = args.content as string; // strict schema: explicit string required; '' is intentional empty
      if (signal.aborted) return { text: 'Turn cancelled before file write.', isError: true };
      if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_INPUT_BYTES) return { text: `Refused: file content exceeds ${MAX_WRITE_INPUT_BYTES} byte safety limit.`, isError: true };
      const file = resolveContainedPath(workspaceRoot, appDataDir, String(args.path));
      const hasExpected = Boolean(opts && Object.prototype.hasOwnProperty.call(opts, 'expectedTargetSha256'));
      const expectedSha = hasExpected ? (opts!.expectedTargetSha256 ?? null) : undefined;
      writeFileStagedAtomic(file, content, {
        allowedRoot: realWsRoot,
        ...(hasExpected ? { expectedExists: expectedSha !== null, expectedSha256: expectedSha } : {}),
      });
      return { text: `Wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${path.relative(workspaceRoot, file)}`, isError: false };
    }
    if (name === 'edit_file') {
      if (signal.aborted) return { text: 'Turn cancelled before file edit.', isError: true };
      const oldText = args.oldText as string;
      const newText = args.newText as string;
      const file = resolveContainedPath(workspaceRoot, appDataDir, String(args.path));
      let st: fs.Stats;
      try {
        const lst = fs.lstatSync(file);
        if (lst.isSymbolicLink()) return { text: 'Refused: editing through symbolic links is not supported.', isError: true };
        if (!lst.isFile()) return { text: 'File not found or is not a regular file.', isError: true };
        st = lst;
      } catch {
        return { text: 'File not found in workspace.', isError: true };
      }
      if (st.size > MAX_EDIT_EXISTING_BYTES) return { text: `Refused: existing file is too large (${st.size} bytes > ${MAX_EDIT_EXISTING_BYTES} byte edit limit).`, isError: true };
      const buf = fs.readFileSync(file);
      if (isBinaryContent(buf)) return { text: 'Refused: binary file cannot be edited as text.', isError: true };
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      } catch {
        return { text: 'Refused: file is not valid UTF-8 text and cannot be text-edited safely.', isError: true };
      }
      // Count ALL occurrences including overlapping matches (advance by 1 code unit).
      let count = 0;
      let first = -1;
      for (let pos = content.indexOf(oldText, 0); pos !== -1; pos = content.indexOf(oldText, pos + 1)) {
        if (first === -1) first = pos;
        count++;
      }
      if (count === 0) return { text: 'oldText not found in file; read the file first to copy exact text.', isError: true };
      if (count > 1) return { text: 'oldText is not unique (overlapping or repeated occurrences in file); include more surrounding context.', isError: true };
      const next = content.slice(0, first) + newText + content.slice(first + oldText.length);
      const resultBytes = Buffer.byteLength(next, 'utf8');
      if (resultBytes > MAX_EDIT_RESULT_BYTES) return { text: `Refused: resulting edited file would exceed ${MAX_EDIT_RESULT_BYTES} byte limit.`, isError: true };
      if (signal.aborted) return { text: 'Turn cancelled before file edit.', isError: true };
      const hasExpected = Boolean(opts && Object.prototype.hasOwnProperty.call(opts, 'expectedTargetSha256'));
      const expectedSha = hasExpected ? (opts!.expectedTargetSha256 ?? null) : createHash('sha256').update(buf).digest('hex');
      writeFileStagedAtomic(file, next, {
        allowedRoot: realWsRoot,
        expectedExists: true,
        expectedSha256: expectedSha,
      });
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

function snapshotVersionShaForApproval(target: string): string | null {
  const st = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink()) throw new AppError('PATH_SYMLINK_UNSUPPORTED', 'Symbolic link target is not supported');
  if (!st.isFile()) throw new AppError('PATH_NOT_REGULAR', 'Target is not a regular file');
  if (st.size > MAX_EDIT_EXISTING_BYTES) throw new AppError('FILE_TOO_LARGE', 'Existing target exceeds bounded size limit for approval snapshot');
  return hashFileSha256Sync(target);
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
      let parsedArgs: Record<string, unknown> | null = null;
      try {
        const a = JSON.parse(call.argumentsJson ?? '{}');
        if (a && typeof a === 'object' && !Array.isArray(a)) parsedArgs = a as Record<string, unknown>;
      } catch { parsedArgs = null; }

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

      const validation = parsedArgs === null
        ? { ok: false as const, error: `Invalid ${call.name} arguments: argumentsJson must be a valid JSON object.` }
        : validateWorkspaceToolArgs(call.name, parsedArgs);
      if (!validation.ok) {
        const msg = `${validation.error}. No action was previewed, approved or executed.`;
        opts.onEvent({
          type: 'tool_call', toolCallId: call.id, title: `${toolTitleFor(call.name)} (invalid arguments)`, kind: call.name === 'run_command' ? 'execute' : isSideEffect ? 'edit' : 'read', status: 'failed', rawInput: parsedArgs ?? {}, locations: [], content: null,
        });
        opts.onEvent({ type: 'tool_update', toolCallId: call.id, title: null, status: 'failed', rawOutput: msg, content: null, locations: null });
        opts.provider.appendToolResult(call, msg);
        continue;
      }
      parsedArgs = validation.args;

      const title = toolTitleFor(call.name);
      // For file write/edit: resolve safe target and capture file content version BEFORE approval preview.
      let approvalTargetSha: string | null = null;
      if (call.name === 'write_file' || call.name === 'edit_file') {
        try {
          const targetAbs = resolveContainedPath(opts.workspaceRoot, opts.appDataDir, String(parsedArgs.path));
          approvalTargetSha = snapshotVersionShaForApproval(targetAbs);
        } catch (err) {
          const msg = `File target is unsafe or unsupported: ${(err as Error).message}. No approval requested.`;
          opts.onEvent({
            type: 'tool_call', toolCallId: call.id, title: `${title} (invalid target)`, kind: 'edit', status: 'failed', rawInput: parsedArgs, locations: [], content: null,
          });
          opts.onEvent({ type: 'tool_update', toolCallId: call.id, title: null, status: 'failed', rawOutput: msg, content: null, locations: null });
          opts.provider.appendToolResult(call, msg);
          continue;
        }
      }

      const locations = typeof parsedArgs.path === 'string' ? [parsedArgs.path] : [];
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
      const execOpts = (call.name === 'write_file' || call.name === 'edit_file') ? { expectedTargetSha256: approvalTargetSha } : undefined;
      const result = await executeWorkspaceTool(call.name, parsedArgs, opts.workspaceRoot, opts.appDataDir, opts.signal, execOpts);
      if (isSideEffect && !result.isError) sideEffectsCount++;
      opts.onEvent({ type: 'tool_update', toolCallId: call.id, title: null, status: result.isError ? 'failed' : 'completed', rawOutput: result.text.slice(0, 600), content: null, locations: null });
      opts.provider.appendToolResult(call, result.text);
    }
  }

  return { stopReason: 'end_turn', stepsUsed: maxSteps, text: lastText, sideEffectsCount };
}
