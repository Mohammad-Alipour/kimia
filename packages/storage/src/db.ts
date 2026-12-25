import { DatabaseSync, backup } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { UiStreamEvent } from '@kimi-bot/protocol';
import { MIGRATIONS } from './migrations.js';

export type SqlRow = Record<string, unknown>;

export class AppDatabase {
  readonly db: DatabaseSync;
  readonly filePath: string;
  private txDepth = 0;

  constructor(filePath: string) {
    this.filePath = filePath;
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(path.dirname(filePath), 0o700);
      } catch {
        // ignore permission changes on existing dirs owned by user
      }
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA secure_delete = ON;');
    this.migrate();
  }

  migrate(): number[] {
    this.db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);`);
    const appliedRows = this.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    const applied = new Set(appliedRows.map((r) => Number(r.version)));
    const ranNow: number[] = [];
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      this.tx(() => {
        this.db.exec(m.sql);
        this.db
          .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(m.version, m.name, new Date().toISOString());
      });
      ranNow.push(m.version);
    }
    return ranNow;
  }

  get schemaVersion(): number {
    const row = this.db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get() as { v: number };
    return Number(row.v);
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) {
      const sp = `sp_${this.txDepth}`;
      this.db.exec(`SAVEPOINT ${sp}`);
      try {
        const r = fn();
        this.db.exec(`RELEASE ${sp}`);
        return r;
      } catch (err) {
        this.db.exec(`ROLLBACK TO ${sp}`);
        this.db.exec(`RELEASE ${sp}`);
        throw err;
      } finally {
        this.txDepth--;
      }
    }
    this.txDepth++;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback failure
      }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  run(sql: string, ...params: unknown[]) {
    return this.db.prepare(sql).run(...(params as never[]));
  }

  get(sql: string, ...params: unknown[]): SqlRow | undefined {
    return this.db.prepare(sql).get(...(params as never[])) as SqlRow | undefined;
  }

  all(sql: string, ...params: unknown[]): SqlRow[] {
    return this.db.prepare(sql).all(...(params as never[])) as SqlRow[];
  }

  emitEvent(input: Omit<UiStreamEvent, 'seq' | 'createdAt'>): UiStreamEvent {
    const createdAt = new Date().toISOString();
    const res = this.run(
      'INSERT INTO events (kind, project_id, conversation_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
      input.kind,
      input.projectId ?? null,
      input.conversationId ?? null,
      JSON.stringify(input.data),
      createdAt,
    );
    return {
      seq: Number(res.lastInsertRowid),
      kind: input.kind,
      projectId: input.projectId ?? null,
      conversationId: input.conversationId ?? null,
      data: input.data,
      createdAt,
    };
  }

  getEventsAfter(seq: number, limit = 500): UiStreamEvent[] {
    const rows = this.all('SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?', seq, limit);
    return rows.map((r) => ({
      seq: Number(r.seq),
      kind: r.kind as UiStreamEvent['kind'],
      projectId: (r.project_id as string | null) ?? null,
      conversationId: (r.conversation_id as string | null) ?? null,
      data: parseJson(r.payload_json, {}),
      createdAt: String(r.created_at),
    }));
  }

  pruneEvents(keepLast = 50000): void {
    this.run('DELETE FROM events WHERE seq <= (SELECT COALESCE(MAX(seq), 0) FROM events) - ?', keepLast);
  }

  checkpoint(): void {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  }

  async createBackup(destPath: string): Promise<void> {
    this.checkpoint();
    await backup(this.db, destPath);
    fs.chmodSync(destPath, 0o600);
  }

  integrityCheck(): string {
    const row = this.db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    return row.integrity_check;
  }

  close(): void {
    this.checkpoint();
    this.db.close();
  }
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function toBool(v: unknown): boolean {
  return v === 1 || v === true;
}

export function fromBool(v: boolean): number {
  return v ? 1 : 0;
}
