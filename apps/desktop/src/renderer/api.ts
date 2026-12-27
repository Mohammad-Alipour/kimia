import type { IpcChannelName } from '@kimi-bot/protocol';

export async function api(method: IpcChannelName, payload?: unknown): Promise<any> {
  return window.kimiBot.invoke(method, payload ?? {});
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (abs < 60_000) return rtf.format(Math.round(diff / 1000), 'second');
  if (abs < 3600_000) return rtf.format(Math.round(diff / 60_000), 'minute');
  if (abs < 86400_000) return rtf.format(Math.round(diff / 3600_000), 'hour');
  return rtf.format(Math.round(diff / 86400_000), 'day');
}

export function statusLabel(status: string): string {
  return status
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function statusTone(status: string): 'ok' | 'warn' | 'danger' | 'info' | 'muted' {
  const s = status.toLowerCase();
  if (['completed', 'end_turn', 'ok', 'connected', 'approved'].includes(s) || s.includes('complete') || s === 'authenticated') return 'ok';
  if (s.includes('approval') || s.includes('user') || s.includes('needs') || s.includes('rate') || s.includes('staged') || s.includes('pending') || s === 'waiting_approval') return 'warn';
  if (s.includes('fail') || s.includes('cancel') || s.includes('interrupt') || s.includes('expired') || s.includes('refus') || s.includes('error') || s === 'rejected') return 'danger';
  if (s.includes('running') || s.includes('work') || s.includes('progress') || s.includes('stream')) return 'info';
  return 'muted';
}
