import crypto from 'node:crypto';
import { AppError, type TaskStatus } from '@kimi-bot/protocol';

export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  QUEUED: ['RUNNING', 'CANCELLED', 'INTERRUPTED', 'WAITING_FOR_DEPENDENCY'],
  RUNNING: ['NEEDS_REVIEW', 'COMPLETED', 'WAITING_FOR_APPROVAL', 'WAITING_FOR_USER', 'WAITING_FOR_DEPENDENCY', 'RATE_LIMITED', 'FAILED', 'INTERRUPTED', 'CANCEL_REQUESTED'],
  WAITING_FOR_APPROVAL: ['RUNNING', 'CANCEL_REQUESTED', 'CANCELLED', 'INTERRUPTED', 'FAILED', 'RATE_LIMITED'],
  WAITING_FOR_USER: ['QUEUED', 'RUNNING', 'CANCELLED', 'INTERRUPTED', 'FAILED'],
  WAITING_FOR_DEPENDENCY: ['QUEUED', 'CANCELLED', 'INTERRUPTED', 'FAILED'],
  RATE_LIMITED: ['QUEUED', 'CANCELLED', 'INTERRUPTED'],
  NEEDS_REVIEW: ['COMPLETED', 'CANCELLED'],
  CANCEL_REQUESTED: ['CANCELLED', 'INTERRUPTED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
  INTERRUPTED: [],
};

export function assertTaskTransition(from: TaskStatus, to: TaskStatus, opts?: { allowNewAttempt?: boolean }): void {
  if (from === to) return;
  if (opts?.allowNewAttempt && ['FAILED', 'CANCELLED', 'INTERRUPTED', 'RATE_LIMITED'].includes(from) && to === 'QUEUED') return;
  if (!TASK_TRANSITIONS[from].includes(to)) {
    throw new AppError('INVALID_TASK_TRANSITION', `Cannot transition task from ${from} to ${to}`);
  }
}

export function computeApprovalDigest(payload: {
  engineSessionKey: string;
  toolCallId?: string | null;
  title: string;
  rawInput: unknown;
  locations: string[];
  options: Array<{ optionId: string }>;
}): string {
  const normalized = {
    s: payload.engineSessionKey,
    t: payload.toolCallId ?? null,
    title: payload.title,
    input: payload.rawInput ?? null,
    loc: payload.locations,
    opt: payload.options.map((o) => o.optionId).sort(),
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function commandDigestForAction(action: string, scope: string, args: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify({ action, scope, args })).digest('hex');
}

/** Detect whether adding dependencies dependsOn -> taskId would create a cycle in the task DAG. */
export function wouldCreateDependencyCycle(
  taskId: string,
  dependsOnIds: string[],
  depsOf: (id: string) => string[],
  parentOf?: (id: string) => string | null,
): boolean {
  if (dependsOnIds.includes(taskId)) return true;
  const visited = new Set<string>();
  const stack = [...dependsOnIds];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === taskId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const next of depsOf(cur)) stack.push(next);
    if (parentOf) {
      let p = parentOf(cur);
      let hops = 0;
      while (p && hops < 64) {
        if (p === taskId) return true;
        p = parentOf(p);
        hops++;
      }
    }
  }
  return false;
}

export function parseMentions(text: string): string[] {
  const out: string[] = [];
  const re = /@([\p{L}\p{N}_-]+)/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[1].toLowerCase());
  return out;
}
