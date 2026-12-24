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

export class RoutineScheduler {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private lastTickAt: number | null = null;

  constructor(
    private store: RepositoryStore,
    private onTrigger: (routine: Routine, occurrenceScheduledAt: string, taskId: string) => Promise<string>,
    private onMissed?: (routine: Routine, scheduledAt: string, reason: string) => void,
  ) {}

  start(intervalMs = 15000): void {
    if (this.timer) return;
    this.reconcileNextTimes();
    this.timer = setInterval(() => void this.tick(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  reconcileNextTimes(): void {
    const now = new Date();
    for (const r of this.store.listRoutines()) {
      if (!r.enabled) continue;
      const next = nextCronAfter(r.cron, r.timezone, now);
      if (r.nextAt !== next) this.store.updateRoutine(r.id, { nextAt: next });
    }
  }

  previewMissedWindow(nowMs: number): number {
    return this.lastTickAt ?? nowMs - 2 * 60_000;
  }

  /** Run due occurrences; exported for deterministic unit tests via tickAt(ms). */
  async tick(): Promise<void> {
    return this.tickAt(Date.now());
  }

  async tickAt(nowMs: number): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const lastTick = this.lastTickAt ?? nowMs - 60_000;
      for (const r of this.store.listRoutines()) {
        if (!r.enabled) continue;
        const nextAtMs = r.nextAt ? Date.parse(r.nextAt) : null;
        if (nextAtMs === null) {
          const next = nextCronAfter(r.cron, r.timezone, new Date(nowMs));
          this.store.updateRoutine(r.id, { nextAt: next });
          continue;
        }
        if (nextAtMs > nowMs) continue;

        // Determine if this is a late (post-sleep / restart) missed window or on-time fire.
        const isLate = nextAtMs < lastTick - 10_000 && nowMs - nextAtMs > 120_000;
        const nextFuture = nextCronAfter(r.cron, r.timezone, new Date(nowMs + 1000));

        if (isLate && r.missedPolicy === 'skip') {
          const { duplicate } = this.store.recordRoutineRun({ routineId: r.id, scheduledAt: r.nextAt!, taskId: null, status: 'missed', reason: 'Missed while host asleep or scheduler offline' });
          this.store.updateRoutine(r.id, { nextAt: nextFuture, lastStatus: duplicate ? r.lastStatus : 'missed' });
          if (!duplicate) this.onMissed?.(r, r.nextAt!, 'missed_policy_skip');
          continue;
        }

        // Cooldown check against recent actual runs.
        if (r.lastRunAt && nowMs - Date.parse(r.lastRunAt) < r.cooldownMinutes * 60_000) {
          const { duplicate } = this.store.recordRoutineRun({ routineId: r.id, scheduledAt: r.nextAt!, taskId: null, status: 'skipped', reason: 'Cooldown active' });
          this.store.updateRoutine(r.id, { nextAt: nextFuture, lastStatus: duplicate ? r.lastStatus : 'skipped' });
          continue;
        }

        // Atomic unique occurrence claim: UNIQUE(routine_id, scheduled_at) prevents double-start.
        try {
          const taskId = await this.onTrigger(r, r.nextAt!, r.nextAt!);
          this.store.recordRoutineRun({ routineId: r.id, scheduledAt: r.nextAt!, taskId, status: 'started' });
          this.store.updateRoutine(r.id, { nextAt: nextFuture, lastRunAt: new Date(nowMs).toISOString(), lastStatus: 'started' });
        } catch (err) {
          this.store.recordRoutineRun({ routineId: r.id, scheduledAt: r.nextAt!, taskId: null, status: 'failed', reason: (err as Error).message.slice(0, 300) });
          this.store.updateRoutine(r.id, { nextAt: nextFuture, lastStatus: 'failed' });
        }
      }
      this.lastTickAt = nowMs;
    } finally {
      this.ticking = false;
    }
  }
}
