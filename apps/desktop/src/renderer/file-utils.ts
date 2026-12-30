export type RunStatusKind = 'pending' | 'running' | 'approval' | 'completed' | 'failed' | 'cancelled';

export function formatBytes(n?: number | null): string {
  if (n == null || !Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n >= 10240 ? 0 : 1).replace(/\.0$/, '')} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

export function fileKindLabel(name: string, contentType?: string): string {
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (contentType?.startsWith('image/')) return 'Image';
  if (!ext || ext.length > 6) return 'File';
  return ext.toUpperCase();
}

export function mapToolStatus(raw: string | undefined): RunStatusKind {
  const s = (raw || '').toLowerCase();
  if (s === 'pending') return 'pending';
  if (s === 'in_progress' || s === 'running') return 'running';
  if (s === 'waiting_approval' || s === 'approval' || s === 'requires_approval') return 'approval';
  if (s === 'completed' || s === 'done' || s === 'succeeded' || s === 'success') return 'completed';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'cancelled' || s === 'canceled' || s === 'interrupted') return 'cancelled';
  return 'running';
}
