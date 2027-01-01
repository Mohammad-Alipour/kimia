import { Cron } from 'croner';
import { AppError, type Routine } from '@kimi-bot/protocol';
import type { RepositoryStore } from '@kimi-bot/storage';

export function validateCronAndTimezone(cron: string, timezone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
  } catch {
    throw new AppError('INVALID_TIMEZONE', `Unknown IANA timezone '${timezone}'`);
  }
  try {
    const c = new Cron(cron, { timezone, paused: true });
    c.stop();
  } catch (err) {
    throw new AppError('INVALID_CRON', `Invalid cron expression: ${(err as Error).message}`);
  }
}

export function previewCronRuns(cron: string, timezone: string, count = 5): string[] {
  validateCronAndTimezone(cron, timezone);
  const c = new Cron(cron, { timezone, paused: true });
  try {
    return (c.nextRuns(count) ?? []).map((d) => new Date(d).toISOString());
  } finally {
    c.stop();
  }
}

export function nextCronAfter(cron: string, timezone: string, from: Date): string | null {
  validateCronAndTimezone(cron, timezone);
  const c = new Cron(cron, { timezone, paused: true });
  try {
    const n = c.nextRun(from);
    return n ? new Date(n).toISOString() : null;
  } finally {
    c.stop();
  }
}

export function computeMissedPolicyAction(input: {
  nextAtMs: number;
  nowMs: number;
  lastTickMs: number;
  missedPolicy: 'skip' | 'catch_up_once';
}): 'fire' | 'skip-missed' {
  const isLate = input.nextAtMs < input.lastTickMs - 5_000 || input.nowMs - input.nextAtMs > 120_000;
  if (isLate && input.missedPolicy === 'skip') return 'skip-missed';
  return 'fire';
}

export class RoutineScheduler {
  private timer: NodeJS.Timeout | null = null;
  private tickingGen: number | null = null;
  private generation = 0;
  private lastTickAt: number | null = null;

  constructor(
    private store: RepositoryStore,
    private onTrigger: (routine: Routine, occurrenceScheduledAt: string, claimId: string) => Promise<string>,
    private onMissed?: (routine: Routine, scheduledAt: string, reason: string) => void,
    private isStopped: () => boolean = () => false,
    private onRoutineUpdated?: (routine: Routine) => void,
  ) {}

  isRunning(): boolean {
    return this.timer !== null;
  }

  start(intervalMs = 15000): void {
    if (this.timer || this.isStopped()) return;
    this.generation++;
    this.reconcileNextTimes();
    void this.tick();
    this.timer = setInterval(() => void this.tick(), intervalMs);
  }

  stop(): void {
    this.generation++;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Populate missing nextAt values only; never overwrite past-due occurrences (preserves restart missed policy). */
  reconcileNextTimes(): void {
    const now = new Date();
    for (const r of this.store.listRoutines()) {
      if (!r.enabled) continue;
      if (!r.nextAt) {
        const next = nextCronAfter(r.cron, r.timezone, now);
        this.store.updateRoutine(r.id, { nextAt: next });
      }
    }
  }

  previewMissedWindow(nowMs: number): number {
    return this.lastTickAt ?? nowMs - 2 * 60_000;
  }

  async tick(): Promise<void> {
    return this.tickAt(Date.now());
  }

  async tickAt(nowMs: number): Promise<void> {
    if (this.isStopped()) return;
    const gen = this.generation;
    if (this.tickingGen === gen) return;
    this.tickingGen = gen;
    try {
      const persistedLastTick = this.store.getKv<number | null>('routines.lastTickAtMs', null);
      const lastTick = this.lastTickAt ?? persistedLastTick ?? nowMs - 60_000;
      for (const r of this.store.listRoutines()) {
        if (this.isStopped() || gen !== this.generation) break;
        if (!r.enabled) continue;
        const nextAtMs = r.nextAt ? Date.parse(r.nextAt) : null;
        if (nextAtMs === null || Number.isNaN(nextAtMs)) {
          const next = nextCronAfter(r.cron, r.timezone, new Date(nowMs));
          this.store.updateRoutine(r.id, { nextAt: next });
          continue;
        }
        if (nextAtMs > nowMs) continue;

        const scheduledAt = r.nextAt!;
        const nextFuture = nextCronAfter(r.cron, r.timezone, new Date(Math.max(nowMs, nextAtMs) + 1000));

        if (computeMissedPolicyAction({ nextAtMs, nowMs, lastTickMs: lastTick, missedPolicy: r.missedPolicy }) === 'skip-missed') {
          const claim = this.store.claimRoutineRun({ routineId: r.id, scheduledAt, nextAt: nextFuture, status: 'missed', reason: 'Missed while host asleep or scheduler offline' });
          if (!claim.duplicate) this.onMissed?.(r, scheduledAt, 'missed_policy_skip');
          continue;
        }

        if (r.lastRunAt && nowMs - Date.parse(r.lastRunAt) < r.cooldownMinutes * 60_000) {
          this.store.claimRoutineRun({ routineId: r.id, scheduledAt, nextAt: nextFuture, status: 'skipped', reason: 'Cooldown active' });
          continue;
        }

        // Atomic claim BEFORE any task creation side effect (UNIQUE(routine_id, scheduled_at) prevents double-start).
        const claim = this.store.claimRoutineRun({ routineId: r.id, scheduledAt, nextAt: nextFuture, status: 'started' });
        if (!claim.claimed) continue;
        if (this.isStopped() || gen !== this.generation) {
          if (this.store.failRoutineRunOccurrence(r.id, scheduledAt, 'Cancelled before routine dispatch: Emergency Stop is active', 'cancelled')) {
            this.onRoutineUpdated?.(this.store.getRoutine(r.id) ?? r);
          }
          break;
        }
        try {
          const taskId = await this.onTrigger({ ...r, nextAt: scheduledAt }, scheduledAt, scheduledAt);
          this.store.attachRoutineRunTask(r.id, scheduledAt, taskId);
          if (this.isStopped() || gen !== this.generation) {
            if (this.store.failRoutineRunOccurrence(r.id, scheduledAt, 'Interrupted by Emergency Stop; task was cancelled and will not be replayed', 'cancelled')) {
              this.onRoutineUpdated?.(this.store.getRoutine(r.id) ?? r);
            }
            break;
          }
          this.store.updateRoutine(r.id, { lastRunAt: new Date(nowMs).toISOString(), lastStatus: 'started' });
        } catch (err) {
          const reason = (err as Error).message || String(err);
          if ((err as { code?: string })?.code === 'EMERGENCY_STOP_ACTIVE' || this.isStopped() || gen !== this.generation) {
            if (this.store.failRoutineRunOccurrence(r.id, scheduledAt, `Cancelled before routine dispatch: ${reason}`, 'cancelled')) {
              this.onRoutineUpdated?.(this.store.getRoutine(r.id) ?? r);
            }
            if (this.isStopped() || gen !== this.generation) break;
          } else {
            this.store.failRoutineRunOccurrence(r.id, scheduledAt, reason);
          }
        }
      }
      if (!this.isStopped() && gen === this.generation) {
        this.lastTickAt = nowMs;
        this.store.setKv('routines.lastTickAtMs', nowMs);
      }
    } finally {
      if (this.tickingGen === gen) this.tickingGen = null;
    }
  }
}
