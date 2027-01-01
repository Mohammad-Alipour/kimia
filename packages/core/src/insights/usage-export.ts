import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import type { AnalyticsFilter } from '@kimi-bot/protocol';
import type { InsightsService } from './service.js';

export interface UsageExportHandle {
  writeFile(data: string, encoding: 'utf8'): Promise<void>;
  close(): Promise<void>;
}

export interface UsageExportFileIo {
  open(path: string, flags: string): Promise<UsageExportHandle>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, opts: { force: boolean }): Promise<void>;
}

const defaultIo: UsageExportFileIo = {
  open: async (p, flags) => {
    const fh = await fs.open(p, flags);
    return {
      writeFile: async (data, encoding) => { await fh.writeFile(data, encoding); },
      close: () => fh.close(),
    };
  },
  rename: (from, to) => fs.rename(from, to),
  rm: (p, opts) => fs.rm(p, opts),
};

class UsageExportCancelledError extends Error {
  constructor() { super('Usage export cancelled'); }
}

export type BatchSource = Pick<InsightsService, 'exportUsageBatches'>;

export async function exportUsageToFile(
  service: BatchSource,
  filter: AnalyticsFilter,
  format: 'csv' | 'json',
  targetPath: string,
  opts?: { signal?: AbortSignal; pageSize?: number; io?: UsageExportFileIo },
): Promise<{ exported: boolean; count: number; cancelled?: boolean }> {
  const io = opts?.io ?? defaultIo;
  const tempPath = `${targetPath}.partial-${randomUUID()}`;
  let handle: UsageExportHandle | null = null;
  let total = 0;

  try {
    if (opts?.signal?.aborted) throw new UsageExportCancelledError();
    handle = await io.open(tempPath, 'wx');
    for await (const batch of service.exportUsageBatches(filter, format, { pageSize: opts?.pageSize, signal: opts?.signal })) {
      if (opts?.signal?.aborted) throw new UsageExportCancelledError();
      if (!batch.text) continue;
      await handle.writeFile(batch.text, 'utf8');
      total += batch.records;
    }
    if (opts?.signal?.aborted) throw new UsageExportCancelledError();
    await handle.close();
    handle = null;
    // Atomic publish on the same filesystem: target only replaced after complete successful write.
    await io.rename(tempPath, targetPath);
    return { exported: true, count: total };
  } catch (err) {
    if (handle) {
      try { await handle.close(); } catch { /* ignore close failure */ }
    }
    try { await io.rm(tempPath, { force: true }); } catch { /* ignore temp cleanup failure */ }
    if (err instanceof UsageExportCancelledError || opts?.signal?.aborted) {
      return { exported: false, cancelled: true, count: 0 };
    }
    throw err;
  }
}

export async function runUsageExportWithDialog(
  service: BatchSource,
  opts: {
    filter: AnalyticsFilter;
    format: 'csv' | 'json';
    defaultPath: string;
    title?: string;
    showSaveDialog: (title: string, defaultPath: string) => Promise<{ canceled: boolean; filePath?: string | null }>;
    signal?: AbortSignal;
    io?: UsageExportFileIo;
  },
): Promise<{ exported: boolean; path?: string; count: number; cancelled?: boolean }> {
  // Ask for destination FIRST: cancelling the dialog performs zero export queries.
  const r = await opts.showSaveDialog(opts.title ?? 'Export AI Insights Usage', opts.defaultPath);
  if (r.canceled || !r.filePath) return { exported: false, count: 0 };
  const res = await exportUsageToFile(service, opts.filter, opts.format, r.filePath, { signal: opts.signal, io: opts.io });
  if (!res.exported) return { exported: false, count: res.count, cancelled: res.cancelled };
  return { exported: true, path: r.filePath, count: res.count };
}
