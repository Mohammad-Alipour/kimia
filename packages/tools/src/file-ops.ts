import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '@kimi-bot/protocol';
import { assertWithinScope } from './paths.js';

export const MAX_WRITE_INPUT_BYTES = 1_000_000; // 1 MB UTF-8 bytes for write_file input / edit_file newText
export const MAX_EDIT_EXISTING_BYTES = 2_000_000; // 2 MB max existing file bytes read for edit_file
export const MAX_EDIT_RESULT_BYTES = 2_000_000; // 2 MB max resulting file bytes after edit_file
export const MAX_ACP_WRITE_INPUT_BYTES = 4 * 1024 * 1024; // 4 MB max ACP fs/write_text_file content bytes
export const HASH_CHUNK_BYTES = 64 * 1024;

export function isBinaryContent(buf: Buffer): boolean {
  return buf.includes(0);
}

/** Stream SHA-256 hash in fixed 64KB buffer chunks (no whole-file Buffer allocation). */
export function hashFileSha256Sync(filePath: string, opts?: { maxBytes?: number }): string {
  const st = fs.statSync(filePath);
  if (opts?.maxBytes !== undefined && st.size > opts.maxBytes) {
    throw new AppError('FILE_TOO_LARGE', `File exceeds ${opts.maxBytes} byte limit for hashing`);
  }
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
  const hash = crypto.createHash('sha256');
  try {
    let position = 0;
    while (true) {
      const read = fs.readSync(fd, buf, 0, buf.length, position);
      if (read <= 0) break;
      hash.update(read === buf.length ? buf : buf.subarray(0, read));
      position += read;
    }
    return hash.digest('hex');
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore close error */ }
  }
}

export function snapshotFileVersionSync(filePath: string): { exists: boolean; sha256: string | null; size: number } {
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, sha256: null, size: 0 };
    throw err;
  }
  if (lst.isSymbolicLink()) throw new AppError('PATH_SYMLINK_UNSUPPORTED', 'Symbolic link target is not supported for file writes');
  if (!lst.isFile()) throw new AppError('PATH_NOT_REGULAR', 'Target path is not a regular file');
  return { exists: true, sha256: hashFileSha256Sync(filePath), size: lst.size };
}

export function writeFileStagedAtomic(
  target: string,
  data: string | Buffer,
  opts?: {
    expectedExists?: boolean;
    expectedSha256?: string | null;
    allowedRoot?: string;
    defaultMode?: number;
    beforeRename?: (tempPath: string) => void;
  },
): number {
  const rawAbs = path.resolve(target);
  try {
    const rawLst = fs.lstatSync(rawAbs);
    if (rawLst.isSymbolicLink()) throw new AppError('PATH_SYMLINK_UNSUPPORTED', 'Refusing to write to a symbolic link target path');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const scopeChecked = opts?.allowedRoot ? assertWithinScope(rawAbs, [opts.allowedRoot]) : rawAbs;
  const finalTarget = scopeChecked;
  const parentDir = path.dirname(finalTarget);
  if (!fs.existsSync(parentDir)) fs.mkdirSync(parentDir, { recursive: true, mode: 0o755 });
  const checkedParent = opts?.allowedRoot ? assertWithinScope(parentDir, [opts.allowedRoot]) : parentDir;
  if (checkedParent !== parentDir) {
    throw new AppError('SCOPE_VIOLATION', 'Target parent directory resolved outside allowed root');
  }

  const assertNoSymlinkOrSpecial = () => {
    try {
      const lst = fs.lstatSync(finalTarget);
      if (lst.isSymbolicLink()) throw new AppError('PATH_SYMLINK_UNSUPPORTED', 'Refusing to write through or replace a symbolic link target');
      if (!lst.isFile()) throw new AppError('PATH_NOT_REGULAR', 'Refusing to write to non-regular target');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
  };

  const checkVersion = () => {
    assertNoSymlinkOrSpecial();
    if (opts?.expectedExists === undefined) return;
    const cur = snapshotFileVersionSync(finalTarget);
    const mismatch = cur.exists !== opts.expectedExists || (cur.exists && opts.expectedSha256 !== undefined && cur.sha256 !== opts.expectedSha256);
    if (mismatch) throw new AppError('FILE_VERSION_CONFLICT', 'Target file changed since approval; refusing to overwrite concurrent edits');
  };

  checkVersion();
  const existingMode = (() => {
    try { return fs.lstatSync(finalTarget).mode & 0o777; } catch { return opts?.defaultMode ?? 0o644; }
  })();
  const tmp = path.join(parentDir, `.kb-write-${process.pid}-${crypto.randomUUID()}.tmp`);
  const byteLength = Buffer.isBuffer(data) ? data.byteLength : Buffer.byteLength(data, 'utf8');
  let fd: number | null = null;
  let renamed = false;
  try {
    fd = fs.openSync(tmp, 'wx', existingMode);
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.chmodSync(tmp, existingMode);

    // Optional deterministic test hook simulating external write between staging and rename.
    opts?.beforeRename?.(tmp);
    checkVersion(); // revalidate target identity, link state and content version immediately before publish
    if (opts?.allowedRoot) assertWithinScope(finalTarget, [opts.allowedRoot]);
    fs.renameSync(tmp, finalTarget);
    renamed = true;
    return byteLength;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    if (!renamed) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore temp cleanup */ }
    }
  }
}
