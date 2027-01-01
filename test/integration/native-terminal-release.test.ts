import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Orchestrator } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-term-rel-'));
  tmpDirs.push(d);
  return d;
}

describe('Orchestrator user terminal release and project mapping', () => {
  it('terminalKill releases backend session and cleans projectMap so closed tabs never reappear on reload and survives restart', async () => {
    const dataDir = tmp();
    const ws = tmp();
    const gatewayScript = await ensureTestGatewayBuilt();
    let orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.7.0-test', gatewayScriptPath: gatewayScript, ptyHelperPath: null, cuHelperPath: '/nonexistent' });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const p = await orch.projectCreate({ path: ws });
      const t1 = orch.terminalCreate({ projectId: p.id });
      const t2 = orch.terminalCreate({ projectId: p.id });
      expect(orch.terminalList({ projectId: p.id }).map((t) => t.id).sort()).toEqual([t1.id, t2.id].sort());
      const mapBefore = orch.store.getKv<Record<string, string>>('terminal.projectMap', {});
      expect(mapBefore[t1.id]).toBe(p.id);
      expect(mapBefore[t2.id]).toBe(p.id);

      orch.terminalKill({ terminalId: t1.id });
      // Idempotent second kill must not throw.
      expect(orch.terminalKill({ terminalId: t1.id })).toEqual({ ok: true });
      expect(orch.terminalList({ projectId: p.id }).map((t) => t.id)).toEqual([t2.id]);
      const mapAfter = orch.store.getKv<Record<string, string>>('terminal.projectMap', {});
      expect(mapAfter[t1.id]).toBeUndefined();
      expect(() => orch.terminalWrite({ terminalId: t1.id, data: 'echo leaked\n' })).toThrow();
      await expect(orch.close()).resolves.toBeUndefined();

      // Fresh orchestrator on same profile does not resurrect released terminal in list.
      orch = new Orchestrator({ appDataDir: dataDir, appVersion: '0.7.0-test', gatewayScriptPath: gatewayScript, ptyHelperPath: null, cuHelperPath: '/nonexistent' });
      await orch.init({ autoProbeEngine: false, startRoutines: false });
      expect(orch.terminalList({ projectId: p.id })).toHaveLength(0);
      // t2 was disposed on close (kill); not a live user terminal list entry after restart.
    } finally {
      await orch.close();
    }
  }, 30000);
});
