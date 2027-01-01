import { afterEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppError } from '@kimi-bot/protocol';
import { canonicalTarget, assertWithinScope } from '../../packages/tools/src/paths.js';
import { executeWorkspaceTool, runToolLoop } from '../../packages/core/src/providers/tool-loop.js';
import type { ToolLoopProvider } from '../../packages/core/src/providers/tool-clients.js';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-p16-unit-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  while (tmpDirs.length) {
    try { fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function loadFileOps() {
  return import('../../packages/tools/src/file-ops.js').catch(() => null);
}

describe('Phase 16 — workspace file tool argument, bound and overlap guards', () => {
  it('rejects omitted write content without erasing file, allows intentional empty content, and rejects overlapping edit matches and binary edits', async () => {
    const root = tmp();
    const appData = tmp();
    const ac = new AbortController();
    const target = path.join(root, 'note.txt');
    fs.writeFileSync(target, 'keep existing content', 'utf8');

    // Omitted content must NOT default to empty string wipe.
    const omitted = await executeWorkspaceTool('write_file', { path: 'note.txt' } as Record<string, unknown>, root, appData, ac.signal);
    expect(omitted.isError).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('keep existing content');

    // Intentional empty content IS valid for write_file.
    const emptyWrite = await executeWorkspaceTool('write_file', { path: 'note.txt', content: '' }, root, appData, ac.signal);
    expect(emptyWrite.isError).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('');

    fs.writeFileSync(target, 'سلام و درود', 'utf8');
    // Missing newText must not default to '' deletion.
    const missingNew = await executeWorkspaceTool('edit_file', { path: 'note.txt', oldText: 'سلام' }, root, appData, ac.signal);
    expect(missingNew.isError).toBe(true);
    expect(fs.readFileSync(target, 'utf8')).toBe('سلام و درود');

    // Intentional empty newText (deletion) allowed when oldText unique.
    const delOk = await executeWorkspaceTool('edit_file', { path: 'note.txt', oldText: 'و درود', newText: '' }, root, appData, ac.signal);
    expect(delOk.isError).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('سلام ');

    // Overlapping matches ('aa' inside 'aaa' occurs at 0 and 1) must be rejected as ambiguous.
    fs.writeFileSync(target, 'aaa', 'utf8');
    const overlap = await executeWorkspaceTool('edit_file', { path: 'note.txt', oldText: 'aa', newText: 'b' }, root, appData, ac.signal);
    expect(overlap.isError).toBe(true);
    expect(overlap.text).toMatch(/unique|overlap|ambiguous|occurrence/i);
    expect(fs.readFileSync(target, 'utf8')).toBe('aaa');

    // Persian UTF-8 round-trip exact.
    fs.writeFileSync(target, 'سلام دنیا 🌟 سلام', 'utf8');
    const faEdit = await executeWorkspaceTool('edit_file', { path: 'note.txt', oldText: '🌟', newText: '✓' }, root, appData, ac.signal);
    expect(faEdit.isError).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe('سلام دنیا ✓ سلام');

    // Binary file with NUL byte must be rejected and left byte-identical.
    const binFile = path.join(root, 'bin.dat');
    const binBuf = Buffer.from([0x61, 0x00, 0x62, 0x63]);
    fs.writeFileSync(binFile, binBuf);
    const binEdit = await executeWorkspaceTool('edit_file', { path: 'bin.dat', oldText: 'b', newText: 'Z' }, root, appData, ac.signal);
    expect(binEdit.isError).toBe(true);
    expect(fs.readFileSync(binFile).equals(binBuf)).toBe(true);
  });

  it('bounds write input bytes, existing edit file bytes and read bytes before mutating disk', async () => {
    const root = tmp();
    const appData = tmp();
    const ac = new AbortController();
    const ops = await loadFileOps();
    expect(ops).toBeTruthy();
    const maxWriteBytes = ops!.MAX_WRITE_INPUT_BYTES as number;
    const maxEditBytes = ops!.MAX_EDIT_EXISTING_BYTES as number;

    const small = path.join(root, 'small.txt');
    fs.writeFileSync(small, 'original');
    const oversizedContent = 'س'.repeat(Math.ceil(maxWriteBytes / 2) + 10); // Persian bytes ~2x char length
    expect(Buffer.byteLength(oversizedContent, 'utf8')).toBeGreaterThan(maxWriteBytes);
    const wRes = await executeWorkspaceTool('write_file', { path: 'small.txt', content: oversizedContent }, root, appData, ac.signal);
    expect(wRes.isError).toBe(true);
    expect(fs.readFileSync(small, 'utf8')).toBe('original');

    const bigExisting = path.join(root, 'big-edit.txt');
    fs.writeFileSync(bigExisting, Buffer.alloc(maxEditBytes + 128, 0x61));
    const bigRes = await executeWorkspaceTool('edit_file', { path: 'big-edit.txt', oldText: 'a', newText: 'b' }, root, appData, ac.signal);
    expect(bigRes.isError).toBe(true);
    expect(bigRes.text).toMatch(/too large|size|limit/i);
    expect(fs.statSync(bigExisting).size).toBe(maxEditBytes + 128);

    // Bounded read_file still works on Persian text and caps maxLines.
    fs.writeFileSync(path.join(root, 'fa.txt'), 'خط یک\nخط دو\nخط سه\n', 'utf8');
    const rRes = await executeWorkspaceTool('read_file', { path: 'fa.txt', startLine: 2, maxLines: 1 }, root, appData, ac.signal);
    expect(rRes.isError).toBe(false);
    expect(rRes.text).toBe('خط دو');
  });

  it('rejects broken symlink write targets escaping workspace and refuses symlink/broken-link targets safely', async () => {
    const root = tmp();
    const outside = tmp();
    const appData = tmp();
    const ac = new AbortController();
    const outsideMissing = path.join(outside, 'not-created-outside.txt');
    const brokenLink = path.join(root, 'broken-link.txt');
    fs.symlinkSync(outsideMissing, brokenLink);

    // canonicalTarget / assertWithinScope must not walk past broken symlink and bless it inside root.
    expect(() => assertWithinScope(brokenLink, [root])).toThrow(AppError);
    expect(() => canonicalTarget(brokenLink)).toThrow(AppError);

    const res = await executeWorkspaceTool('write_file', { path: 'broken-link.txt', content: 'escape attempt' }, root, appData, ac.signal);
    expect(res.isError).toBe(true);
    expect(fs.existsSync(outsideMissing)).toBe(false);

    // Symlink to an existing file also must not be overwritten through write_file/edit_file.
    const realInside = path.join(root, 'real.txt');
    fs.writeFileSync(realInside, 'real');
    const symLink = path.join(root, 'sym.txt');
    fs.symlinkSync(realInside, symLink);
    const sRes = await executeWorkspaceTool('write_file', { path: 'sym.txt', content: 'overwritten' }, root, appData, ac.signal);
    expect(sRes.isError).toBe(true);
    expect(fs.readFileSync(realInside, 'utf8')).toBe('real');
  });

  it('validates strict tool arguments before previewing approval in runToolLoop and binds approval to file version', async () => {
    const root = tmp();
    const appData = tmp();
    const ac = new AbortController();
    let stepCalls = 0;
    const appendToolResult = vi.fn();
    const fakeProvider = {
      step: async () => {
        stepCalls++;
        if (stepCalls === 1) {
          return {
            text: '', usage: null, model: 'fixture',
            toolCalls: [
              { id: 'bad-1', name: 'write_file', argumentsJson: JSON.stringify({ path: 'wipe.txt' }) }, // missing content
              { id: 'bad-json', name: 'write_file', argumentsJson: '{"path":"wipe.txt","content":' }, // malformed JSON
            ],
          };
        }
        return { text: 'Finished', usage: null, model: 'fixture', toolCalls: [] };
      },
      appendToolResult,
    } as unknown as ToolLoopProvider;

    const requestApproval = vi.fn(async () => ({ approved: true }));
    fs.writeFileSync(path.join(root, 'wipe.txt'), 'DO NOT ERASE', 'utf8');

    const out = await runToolLoop({
      provider: fakeProvider, systemPreamble: '', workspaceRoot: root, appDataDir: appData,
      readOnlyPolicy: false, maxSteps: 3, turnId: 't-p16', signal: ac.signal,
      onEvent: () => {}, requestApproval,
    });
    expect(requestApproval).not.toHaveBeenCalled(); // never preview invalid writes for approval
    expect(fs.readFileSync(path.join(root, 'wipe.txt'), 'utf8')).toBe('DO NOT ERASE');
    expect(out.stopReason).toBe('end_turn');
    expect(appendToolResult).toHaveBeenCalledTimes(2);

    // Valid approved write that changes on disk between approval request and execution must NOT overwrite.
    fs.writeFileSync(path.join(root, 'race.txt'), 'VERSION-1', 'utf8');
    stepCalls = 0;
    const provider2 = {
      step: async () => {
        stepCalls++;
        if (stepCalls === 1) {
          return {
            text: '', usage: null, model: 'fixture',
            toolCalls: [{ id: 'w-race', name: 'write_file', argumentsJson: JSON.stringify({ path: 'race.txt', content: 'AGENT-APPROVED-WRITE' }) }],
          };
        }
        return { text: 'Done', usage: null, model: 'fixture', toolCalls: [] };
      },
      appendToolResult,
    } as unknown as ToolLoopProvider;
    const out2 = await runToolLoop({
      provider: provider2, systemPreamble: '', workspaceRoot: root, appDataDir: appData,
      readOnlyPolicy: false, maxSteps: 3, turnId: 't-p16-b', signal: ac.signal,
      onEvent: () => {},
      requestApproval: async () => {
        fs.writeFileSync(path.join(root, 'race.txt'), 'EXTERNAL-EDIT-DURING-APPROVAL', 'utf8');
        return { approved: true };
      },
    });
    expect(fs.readFileSync(path.join(root, 'race.txt'), 'utf8')).toBe('EXTERNAL-EDIT-DURING-APPROVAL');
    void out2;
  });
});

describe('Phase 16 — staged atomic file writer and streaming hash helpers', () => {
  it('writeFileStagedAtomic preserves mode, rejects version conflicts before and during staging, cleans temp files', async () => {
    const ops = await loadFileOps();
    expect(ops).toBeTruthy();
    const dir = tmp();
    const target = path.join(dir, 'staged.txt');
    fs.writeFileSync(target, 'v1-content', { mode: 0o640 });
    const snap = ops!.snapshotFileVersionSync(target);
    expect(snap.exists).toBe(true);
    expect(snap.sha256).toHaveLength(64);

    // Correct expected version writes atomically and preserves mode bits.
    const bytes = ops!.writeFileStagedAtomic(target, 'v2-content', { expectedExists: true, expectedSha256: snap.sha256, allowedRoot: dir });
    expect(bytes).toBe(Buffer.byteLength('v2-content'));
    expect(fs.readFileSync(target, 'utf8')).toBe('v2-content');
    expect(fs.statSync(target).mode & 0o777).toBe(0o640);

    // Expected version stale (file modified since snapshot) -> refuses before touching target.
    const staleSnap = snap.sha256;
    fs.writeFileSync(target, 'external-current');
    expect(() => ops!.writeFileStagedAtomic(target, 'should-not-write', { expectedExists: true, expectedSha256: staleSnap, allowedRoot: dir })).toThrow(/changed|version|concurrent/i);
    expect(fs.readFileSync(target, 'utf8')).toBe('external-current');

    // Concurrent write between temp staging and rename -> caught by pre-rename recheck; temp cleaned up.
    const snap2 = ops!.snapshotFileVersionSync(target);
    expect(() => ops!.writeFileStagedAtomic(target, 'agent-write', {
      expectedExists: true, expectedSha256: snap2.sha256, allowedRoot: dir,
      beforeRename: () => { fs.writeFileSync(target, 'concurrent-during-rename'); },
    })).toThrow(/changed|version|concurrent/i);
    expect(fs.readFileSync(target, 'utf8')).toBe('concurrent-during-rename');
    expect(fs.readdirSync(dir).filter((f) => f.includes('.tmp') || f.includes('.partial'))).toEqual([]);
  });

  it('hashFileSha256Sync hashes large files in bounded chunks with tiny heap allocation and exact digest', async () => {
    const ops = await loadFileOps();
    expect(ops).toBeTruthy();
    const dir = tmp();
    const bigFile = path.join(dir, 'large.bin');
    const sizeMb = 24;
    // Write 24 MB deterministic pattern in 1 MB chunks.
    const chunk = crypto.randomBytes(1024 * 1024);
    const fd = fs.openSync(bigFile, 'w');
    const hasher = crypto.createHash('sha256');
    for (let i = 0; i < sizeMb; i++) {
      fs.writeSync(fd, chunk);
      hasher.update(chunk);
    }
    fs.closeSync(fd);
    const expectedSha = hasher.digest('hex');

    const heap0 = process.memoryUsage().heapUsed;
    const rss0 = process.memoryUsage().rss;
    const t0 = performance.now();
    const got = ops!.hashFileSha256Sync(bigFile);
    const elapsedMs = performance.now() - t0;
    const heapDeltaMb = (process.memoryUsage().heapUsed - heap0) / (1024 * 1024);
    const rssDeltaMb = (process.memoryUsage().rss - rss0) / (1024 * 1024);

    expect(got).toBe(expectedSha);
    expect(heapDeltaMb).toBeLessThan(4);
    console.log(`[P16 hash] ${sizeMb}MB sha256 streaming took ${elapsedMs.toFixed(1)}ms, heapDelta=${heapDeltaMb.toFixed(2)}MB, rssDelta=${rssDeltaMb.toFixed(2)}MB`);
  });
});
