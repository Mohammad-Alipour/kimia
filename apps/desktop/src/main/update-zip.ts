import { execFileSync } from 'node:child_process';
import fsNode from 'node:fs';
import { createRequire } from 'node:module';

// Electron patches fs for .asar archives; writing a destination file literally named 'app.asar' gets intercepted
// and fails with 'Invalid package'. original-fs is Electron's official unpatched fs; fallback to node:fs outside Electron.
const fs: typeof fsNode = (() => {
  try { return createRequire(import.meta.url)('original-fs') as typeof fsNode; } catch { return fsNode; }
})();
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import yauzl from 'yauzl';
import { AppError } from '@kimi-bot/protocol';

const MAX_ENTRIES = 200_000;
const MAX_TOTAL_UNCOMPRESSED = 6 * 1024 * 1024 * 1024; // 6 GiB cap (zip-bomb guard)
const MAX_SYMLINK_TEXT = 4096;

export function assertSafeZipEntryName(rawName: string): void {
  if (typeof rawName !== 'string' || !rawName || rawName.length > 1024) {
    throw new AppError('ZIP_ENTRY_INVALID', 'ZIP entry name is empty or too long');
  }
  if (rawName.includes('\0') || rawName.includes('\\') || rawName.startsWith('/')) {
    throw new AppError('ZIP_PATH_TRAVERSAL', `Unsafe ZIP entry path characters: ${rawName.slice(0, 80)}`);
  }
  if (/^[A-Za-z]:/.test(rawName)) {
    throw new AppError('ZIP_PATH_TRAVERSAL', 'Drive-letter path rejected in ZIP');
  }
  const parts = rawName.split('/');
  if (parts.some((p) => p === '..')) {
    throw new AppError('ZIP_PATH_TRAVERSAL', `Parent directory traversal rejected in ZIP: ${rawName.slice(0, 80)}`);
  }
  const clean = parts.filter((p) => p !== '.' && p !== '').join('/');
  if (clean.startsWith('..')) throw new AppError('ZIP_PATH_TRAVERSAL', 'Escaped root rejected');
}

function unixModeOf(entry: yauzl.Entry): number {
  return (entry.externalFileAttributes >>> 16) & 0xffff;
}

function fileTypeOf(entry: yauzl.Entry): number {
  return unixModeOf(entry) & 0o170000;
}

interface ValidatedEntry {
  fileName: string;
  kind: 'file' | 'dir' | 'symlink';
  mode: number;
  symlinkTarget?: string;
}

function openZip(zipPath: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, decodeStrings: true, strictFileNames: true, validateEntrySizes: true }, (err, zf) => {
      if (err || !zf) reject(new AppError('ZIP_INVALID', `Could not open ZIP archive: ${String(err?.message ?? 'invalid archive').slice(0, 120)}`));
      else resolve(zf);
    });
  });
}

function readSmallStream(zf: yauzl.ZipFile, entry: yauzl.Entry, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    zf.openReadStream(entry, (err, rs) => {
      if (err || !rs) {
        reject(err ?? new AppError('ZIP_READ_FAILED', 'Could not read symlink entry'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      rs.on('data', (c: Buffer) => {
        total += c.length;
        if (total > maxBytes) rs.destroy(new AppError('ZIP_ENTRY_INVALID', 'Symlink entry too large'));
        else chunks.push(c);
      });
      rs.on('error', reject);
      rs.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
  });
}

/** Full pre-pass over every entry before touching disk: rejects traversal, absolute paths, escaping symlinks and bombs. */
export async function validateZipArchive(zipPath: string): Promise<ValidatedEntry[]> {
  const zf = await openZip(zipPath);
  return await new Promise<ValidatedEntry[]>((resolve, reject) => {
    const out: ValidatedEntry[] = [];
    let totalBytes = 0;
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      try { zf.close(); } catch { /* ignore */ }
      const msg = String((err as Error)?.message ?? err);
      if (/invalid relative path|invalid characters in|absolute path|\.\.\//i.test(msg)) reject(new AppError('ZIP_PATH_TRAVERSAL', `ZIP path rejected by reader: ${msg.slice(0, 120)}`));
      else reject(err instanceof AppError ? err : new AppError('ZIP_INVALID', `Invalid ZIP archive: ${msg.slice(0, 160)}`));
    };
    zf.on('error', fail);
    zf.on('entry', (entry: yauzl.Entry) => {
      void (async () => {
        try {
          assertSafeZipEntryName(entry.fileName);
          totalBytes += entry.uncompressedSize;
          if (out.length > MAX_ENTRIES || totalBytes > MAX_TOTAL_UNCOMPRESSED) {
            fail(new AppError('ZIP_SIZE_LIMIT', 'ZIP uncompressed size exceeds safety limit'));
            return;
          }
          const t = fileTypeOf(entry);
          const um = unixModeOf(entry);
          if (t === 0o120000 || entry.fileName.endsWith('/') || t === 0o040000) {
            if (t === 0o120000) {
              if (entry.uncompressedSize > MAX_SYMLINK_TEXT) {
                fail(new AppError('ZIP_ENTRY_INVALID', 'Symlink target too long'));
                return;
              }
              const target = (await readSmallStream(zf, entry, MAX_SYMLINK_TEXT)).trim();
              if (!target || target.startsWith('/') || target.includes('\0') || target.includes('\\')) {
                fail(new AppError('ZIP_PATH_TRAVERSAL', 'Absolute or invalid symlink target rejected'));
                return;
              }
              const rel = path.posix.normalize(path.posix.join(path.posix.dirname(entry.fileName), target));
              const top = entry.fileName.split('/')[0]!;
              if (rel === '..' || rel.startsWith('../') || !(rel === top || rel.startsWith(`${top}/`))) {
                fail(new AppError('ZIP_PATH_TRAVERSAL', `Symlink escapes bundle root: ${entry.fileName}`));
                return;
              }
              out.push({ fileName: entry.fileName, kind: 'symlink', mode: 0o755, symlinkTarget: target });
            } else {
              out.push({ fileName: entry.fileName, kind: 'dir', mode: (um & 0o777) || 0o755 });
            }
          } else if (t === 0o100000 || t === 0) {
            out.push({ fileName: entry.fileName, kind: 'file', mode: (um & 0o777) || 0o644 });
          } else {
            fail(new AppError('ZIP_SPECIAL_FILE_REJECTED', 'Special file type rejected in update ZIP'));
            return;
          }
          zf.readEntry();
        } catch (e) {
          fail(e);
        }
      })();
    });
    zf.on('end', () => {
      if (settled) return;
      settled = true;
      zf.close();
      resolve(out);
    });
    zf.readEntry();
  });
}

/** Validates first, then extracts files/dirs first and safe relative symlinks LAST. */
export async function extractZipSafely(zipPath: string, destDir: string): Promise<void> {
  const entries = await validateZipArchive(zipPath);
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const rootResolved = path.resolve(destDir);
  const destFor = (rel: string): string => {
    const abs = path.resolve(rootResolved, rel);
    if (abs !== rootResolved && !abs.startsWith(`${rootResolved}${path.sep}`)) {
      throw new AppError('ZIP_PATH_TRAVERSAL', 'Resolved extraction path escaped destination');
    }
    return abs;
  };

  for (const e of entries) {
    if (e.kind !== 'symlink') {
      const abs = destFor(e.fileName);
      if (e.kind === 'dir') fs.mkdirSync(abs, { recursive: true, mode: 0o755 });
      else fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o755 });
    }
  }

  const zf = await openZip(zipPath);
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const byName = new Map<string, ValidatedEntry>(entries.map((e) => [e.fileName, e]));
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      try { zf.close(); } catch { /* ignore */ }
      const msg = String((err as Error)?.message ?? err);
      if (/invalid relative path|invalid characters in|absolute path/i.test(msg)) reject(new AppError('ZIP_PATH_TRAVERSAL', msg.slice(0, 120)));
      else reject(err instanceof AppError ? err : new AppError('ZIP_INVALID', `ZIP extraction failed: ${msg.slice(0, 160)}`));
    };
    zf.on('error', fail);
    zf.on('end', () => {
      if (settled) return;
      settled = true;
      zf.close();
      resolve();
    });
    zf.on('entry', (entry: yauzl.Entry) => {
      void (async () => {
        try {
          const meta = byName.get(entry.fileName);
          if (!meta || meta.kind === 'symlink') {
            // Symlinks handled in final pass; still consume/close cleanly via readEntry.
            zf.readEntry();
            return;
          }
          if (meta.kind === 'dir') {
            fs.mkdirSync(destFor(meta.fileName), { recursive: true, mode: 0o755 });
            zf.readEntry();
            return;
          }
          const abs = destFor(meta.fileName);
          fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o755 });
          await new Promise<void>((res, rej) => {
            zf.openReadStream(entry, (err, rs) => {
              if (err || !rs) { rej(err ?? new Error('read stream failed')); return; }
              pipeline(rs as Readable, fs.createWriteStream(abs, { mode: 0o600 }))
                .then(() => { try { fs.chmodSync(abs, meta.mode); } catch { /* ignore */ } res(); })
                .catch(rej);
            });
          });
          zf.readEntry();
        } catch (e) {
          fail(e);
        }
      })();
    });
    zf.readEntry();
  });

  for (const e of entries) {
    if (e.kind !== 'symlink' || !e.symlinkTarget) continue;
    const abs = destFor(e.fileName);
    fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o755 });
    fs.rmSync(abs, { force: true });
    fs.symlinkSync(e.symlinkTarget, abs);
  }
}

export function getMachOArchs(binPath: string): string[] {
  const out = execFileSync('lipo', ['-archs', binPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  return out.split(/\s+/).filter(Boolean);
}

/** Maps Node/process architecture names to Mach-O `lipo -archs` names (x64 -> x86_64). */
export function toLipoArch(expectedArch: string): string {
  return expectedArch === 'x64' ? 'x86_64' : expectedArch;
}

function readPlistValue(infoPlist: string, key: string): string {
  return execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, infoPlist], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Verifies bundle identity, version, CPU architecture of main binary and native helpers, and ad-hoc/Deep signature integrity. */
export function validateMacAppBundle(appPath: string, expectedArch: 'arm64' | 'x64', expectedVersion?: string): { bundleId: string; version: string; archs: string[] } {
  if (!appPath.endsWith('.app') || !fs.existsSync(path.join(appPath, 'Contents', 'Info.plist'))) {
    throw new AppError('ZIP_INVALID', 'Staged package does not contain a valid Kimia.app bundle');
  }
  const infoPlist = path.join(appPath, 'Contents', 'Info.plist');
  const bundleId = readPlistValue(infoPlist, 'CFBundleIdentifier');
  if (bundleId !== 'ai.kimibot.desktop') throw new AppError('BUNDLE_ID_MISMATCH', 'Bundle identifier mismatch in staged app');

  const version = readPlistValue(infoPlist, 'CFBundleShortVersionString');
  if (expectedVersion && version !== expectedVersion) throw new AppError('BUNDLE_VERSION_MISMATCH', 'Staged bundle version does not match signed manifest');

  const lipoArch = toLipoArch(expectedArch);
  const exe = path.join(appPath, 'Contents', 'MacOS', 'Kimia');
  if (!fs.existsSync(exe)) throw new AppError('ARCH_MISMATCH', 'Main executable missing in staged bundle');
  const archs = getMachOArchs(exe);
  if (!archs.includes(lipoArch)) throw new AppError('ARCH_MISMATCH', `App binary architectures (${archs.join(',')}) do not include ${expectedArch} (${lipoArch})`);

  for (const helper of ['kb-pty', 'kb-cu-helper']) {
    const hp = path.join(appPath, 'Contents', 'Resources', 'native', helper);
    if (fs.existsSync(hp)) {
      const ha = getMachOArchs(hp);
      if (!ha.includes(lipoArch)) throw new AppError('ARCH_MISMATCH', `Helper ${helper} lacks ${expectedArch} (${lipoArch}) architecture`);
    }
  }

  try {
    fs.chmodSync(exe, 0o755);
  } catch { /* ignore */ }

  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  return { bundleId, version, archs };
}
