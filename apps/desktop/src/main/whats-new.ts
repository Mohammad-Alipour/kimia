import semver from 'semver';
import type { Orchestrator } from '@kimi-bot/core';
import type { InstallResultFile } from './update-installer.js';

const key = 'updates.whatsNew';
type Store = Pick<Orchestrator['store'], 'getKv' | 'setKv'>;

/** Keep the pending presentation across restarts until the reader dismisses it. */
export function trackRelease(store: Store, version: string, result: InstallResultFile | null): boolean {
  const previous = store.getKv<{ version: string; pending: boolean } | null>(key, null);
  if (previous?.version === version) return previous.pending === true;

  const upgraded = previous && semver.valid(previous.version) && semver.valid(version)
    ? semver.gt(version, previous.version)
    : false;
  const pending = result ? result.status === 'success' && result.version === version : upgraded;
  recordRelease(store, version, pending);
  return pending;
}

export function recordRelease(store: Store, version: string, pending: boolean): void {
  store.setKv(key, { version, pending });
}
