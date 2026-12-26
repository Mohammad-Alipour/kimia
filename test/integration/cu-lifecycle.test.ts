import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ComputerUseBridge, runCuHelper } from '@kimi-bot/tools';
import { AppError } from '@kimi-bot/protocol';
import { Orchestrator } from '@kimi-bot/core';
import { ensureTestGatewayBuilt } from '../helpers/build-test-gateway';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-cu-life-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/**
 * Real executable OS helper process (bash script). In 'slow' mode input actions run a real 3.5s loop
 * appending real side-effect lines to effects.log on disk — so aborting must actually kill the OS child process,
 * not merely ignore its return value.
 */
function writeRealSlowHelper(): { script: string; dir: string } {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'slow.txt'), 'no');
  fs.writeFileSync(path.join(dir, 'permdelay.txt'), '0');
  fs.writeFileSync(path.join(dir, 'resolvedelay.txt'), '0');
  fs.writeFileSync(path.join(dir, 'seq.txt'), '0');
  fs.writeFileSync(path.join(dir, 'effects.log'), '');
  const script = path.join(dir, 'cu-real-helper.sh');
  const body = `#!/bin/bash
DIR="${dir}"
cmd="$1"
if [ "$cmd" = "permissions" ]; then
  pd=$(cat $DIR/permdelay.txt)
  if [ "$pd" != "0" ]; then /bin/sleep "$pd"; fi
  echo '{"accessibility":true,"screenRecording":true}'
  exit 0
fi
if [ "$cmd" = "resolve-target" ]; then
  rd=$(cat $DIR/resolvedelay.txt)
  if [ "$rd" != "0" ]; then /bin/sleep "$rd"; fi
  seq=$(cat $DIR/seq.txt)
  seq=$((seq + 1))
  echo "$seq" > $DIR/seq.txt
  wid=$((776 + seq))
  bx=$((100 + seq * 100))
  echo "{\\"pid\\":4200,\\"windowId\\":$wid,\\"bounds\\":{\\"x\\":$bx,\\"y\\":200,\\"width\\":500,\\"height\\":400},\\"name\\":\\"ProcTarget\\"}"
  exit 0
fi
if [ "$cmd" = "window-info" ]; then
  wid=$(get_arg --window-id "$@")
  echo "{\\"pid\\":4200,\\"windowId\\":777,\\"bounds\\":{\\"x\\":123,\\"y\\":456,\\"width\\":500,\\"height\\":400},\\"frontmost\\":true}"
  exit 0
fi
if [ "$cmd" = "screenshot" ]; then
  if [ "$(cat $DIR/slow.txt)" = "slow" ]; then /bin/sleep 0.5; fi
  out="$3"
  printf 'REALPNGDATA' > "$out"
  exit 0
fi
if [ "$(cat $DIR/slow.txt)" = "slow" ]; then
  for i in $(seq 1 70); do
    echo "effect-$i" >> "$DIR/effects.log"
    /bin/sleep 0.05
  done
else
  echo "effect-fast" >> "$DIR/effects.log"
fi
exit 0
`;
  // helper get_arg needs to be defined before first use
  const bodyWithFn = body.replace('cmd="$1"\n', 'cmd="$1"\nget_arg() { local name="$1"; shift; while [ $# -gt 0 ]; do if [ "$1" = "$name" ]; then echo "$2"; return; fi; shift; done; }\n');
  fs.writeFileSync(script, bodyWithFn, { mode: 0o755 });
  return { script, dir };
}

function lineCount(p: string): number {
  if (!fs.existsSync(p)) return 0;
  const t = fs.readFileSync(p, 'utf8').trim();
  return t ? t.split('\n').length : 0;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Computer Use lease lifecycle with real OS subprocesses (non-mock)', () => {
  it('Stop (stopLease) mid-helper run kills the real child process so side effects halt and promise never resolves ok:true', async () => {
    const { script, dir } = writeRealSlowHelper();
    const bridge = new ComputerUseBridge(script);
    await bridge.startLease({ projectId: 'p1', targetName: 'ProcTarget', maxMinutes: 5 });
    fs.writeFileSync(path.join(dir, 'slow.txt'), 'slow');
    const effectsFile = path.join(dir, 'effects.log');

    const start = Date.now();
    const p = bridge.executeStep('type', { text: 'real text that would take seconds' }, tmp());
    let resolvedValue: unknown = null;
    p.then((v) => { resolvedValue = v; }, () => undefined);

    await waitUntil(() => lineCount(effectsFile) >= 3, 2000, 'helper side effects started');
    bridge.stopLease();

    await expect(p).rejects.toMatchObject({ code: 'CU_LEASE_INVALIDATED' });
    expect(resolvedValue).toBeNull(); // never resolved with ok:true
    expect(Date.now() - start).toBeLessThan(2500); // aborted fast, did not wait full ~3.5s helper runtime

    const countAtAbort = lineCount(effectsFile);
    expect(countAtAbort).toBeLessThan(20); // proves process was killed mid-loop (never ran all 70 iterations)
    await sleep(600);
    expect(lineCount(effectsFile)).toBe(countAtAbort); // child really killed; no further writes to disk
    expect(bridge.getLease()).toBeNull();
  }, 15000);

  it('Emergency Stop (provider and real Orchestrator.securityEmergencyStop) aborts an in-flight CU step process', async () => {
    // Bridge-level provider check
    const { script, dir } = writeRealSlowHelper();
    const bridge = new ComputerUseBridge(script);
    let emergency = false;
    bridge.setEmergencyStopProvider(() => emergency);
    await bridge.startLease({ projectId: 'p1', targetName: 'ProcTarget', maxMinutes: 5 });
    fs.writeFileSync(path.join(dir, 'slow.txt'), 'slow');
    const eff = path.join(dir, 'effects.log');
    const p1 = bridge.executeStep('type', { text: 'abc' }, tmp());
    p1.catch(() => undefined);
    await waitUntil(() => lineCount(eff) >= 2, 2000, 'effects started before emergency');
    emergency = true;
    await expect(p1).rejects.toMatchObject({ code: 'CU_LEASE_INVALIDATED' });
    expect(bridge.getLease()).toBeNull();
    const countAtBridgeAbort = lineCount(eff);
    expect(countAtBridgeAbort).toBeLessThan(30);
    await sleep(400);
    expect(lineCount(eff)).toBe(countAtBridgeAbort);

    // Full Orchestrator Emergency Stop against its own running CU step with a fresh helper dir and effects log
    const orchHelper = writeRealSlowHelper();
    const eff2 = path.join(orchHelper.dir, 'effects.log');
    const dataDir = tmp();
    const gatewayScript = await ensureTestGatewayBuilt();
    const orch = new Orchestrator({
      appDataDir: dataDir, appVersion: 'test', gatewayScriptPath: gatewayScript,
      ptyHelperPath: null, cuHelperPath: orchHelper.script,
    });
    await orch.init({ autoProbeEngine: false, startRoutines: false });
    try {
      const p = await orch.projectCreate({ path: tmp() });
      await orch.cuStartLease({ projectId: p.id, targetName: 'ProcTarget', maxMinutes: 5, confirmed: true });
      fs.writeFileSync(path.join(orchHelper.dir, 'slow.txt'), 'slow');
      const p2 = orch.cuStep({ action: 'type', text: 'emergency stop me' });
      p2.catch(() => undefined);
      await waitUntil(() => lineCount(eff2) >= 2, 3000, 'orchestrator CU helper side effects running');
      const beforeStop = lineCount(eff2);
      await orch.securityEmergencyStop({ reason: 'in-flight CU test' });
      await expect(p2).rejects.toThrow(/lease|Emergency|invalidated/i);
      expect(orch.cu.getLease()).toBeNull();
      const atStop = lineCount(eff2);
      expect(atStop).toBeLessThan(30);
      await sleep(500);
      expect(lineCount(eff2)).toBe(atStop); // Emergency Stop killed the real child process, side effects halted
    } finally {
      await orch.close();
    }
  }, 20000);

  it('Lease expiry mid-run aborts helper and never reports success', async () => {
    const { script, dir } = writeRealSlowHelper();
    const bridge = new ComputerUseBridge(script);
    await bridge.startLease({ projectId: 'p1', targetName: 'ProcTarget', maxMinutes: 0.005 }); // 300ms expiry
    fs.writeFileSync(path.join(dir, 'slow.txt'), 'slow');
    const eff = path.join(dir, 'effects.log');
    const p = bridge.executeStep('type', { text: 'expiring' }, tmp());
    p.catch(() => undefined);
    await expect(p).rejects.toMatchObject({ code: 'CU_LEASE_INVALIDATED' });
    const c = lineCount(eff);
    expect(c).toBeLessThan(30); // aborted well before 70-iteration loop finished
    await sleep(400);
    expect(lineCount(eff)).toBe(c);
    expect(bridge.getLease()).toBeNull();
  }, 10000);

  it('Replacing lease mid-screenshot aborts old screenshot and never writes old window bounds into new lease', async () => {
    const { script, dir } = writeRealSlowHelper();
    const bridge = new ComputerUseBridge(script);
    const l1 = await bridge.startLease({ projectId: 'p1', targetName: 'ProcTarget', maxMinutes: 5 });
    expect(l1.windowId).toBe(777);

    fs.writeFileSync(path.join(dir, 'slow.txt'), 'slow');
    const pOld = bridge.executeStep('screenshot', {}, tmp());
    pOld.catch(() => undefined);
    await sleep(120); // old screenshot child running for 0.5s

    // New lease resolves synchronously in fast path? slow.txt only affects screenshot, so resolve-target fast -> new windowId 778, bounds x=300.
    const l2 = await bridge.startLease({ projectId: 'p1', targetName: 'SecondWindow', maxMinutes: 5 });
    expect(l2.windowId).toBe(778);
    expect(l2.bounds.x).toBe(300);

    await expect(pOld).rejects.toMatchObject({ code: 'CU_LEASE_INVALIDATED' });
    const cur = bridge.getLease();
    expect(cur).not.toBeNull();
    expect(cur!.windowId).toBe(778);
    expect(cur!.bounds.x).toBe(300); // NOT overwritten with old window-info bounds (123)
    expect(cur!.bounds.y).toBe(200); // NOT overwritten with 456
  }, 10000);

  it('Re-check after async permission status prevents launching helper when Stop happened during status()', async () => {
    const { script, dir } = writeRealSlowHelper();
    const bridge = new ComputerUseBridge(script);
    await bridge.startLease({ projectId: 'p1', targetName: 'ProcTarget', maxMinutes: 5 });
    fs.writeFileSync(path.join(dir, 'permdelay.txt'), '0.3'); // status() sleeps 300ms

    const p = bridge.executeStep('click', { x: 200, y: 300 }, tmp());
    await sleep(50); // inside status() await
    bridge.stopLease();
    await expect(p).rejects.toMatchObject({ code: 'CU_LEASE_INVALIDATED' });
    await sleep(400);
    expect(lineCount(path.join(dir, 'effects.log'))).toBe(0); // helper action NEVER even spawned
  }, 10000);

  it('runCuHelper AbortSignal kills a real sleeping OS process promptly and real Swift helper rejects unknown window', async () => {
    const ac = new AbortController();
    const t0 = Date.now();
    const p = runCuHelper('/bin/sleep', ['10'], 20000, { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    const r = await p;
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.code).not.toBe(0);

    const swiftHelper = path.resolve(process.cwd(), 'resources/native/kb-cu-helper');
    if (fs.existsSync(swiftHelper)) {
      const sr = await runCuHelper(swiftHelper, ['click', '--window-id', '987654321', '--pid', '1', '--expected-bounds', '0,0,100,100', '--x', '50', '--y', '50'], 5000);
      expect(sr.code).not.toBe(0);
    }
  }, 10000);
});

async function waitUntil(pred: () => boolean, ms: number, label: string): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await sleep(25);
  }
  throw new AppError('TEST_TIMEOUT', `Timed out waiting for ${label}`);
}
