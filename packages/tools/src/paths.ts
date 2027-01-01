import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '@kimi-bot/protocol';

export function isPathInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function canonicalExisting(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    throw new AppError('PATH_NOT_FOUND', `Path does not exist: ${target}`);
  }
}

/** Resolve a target that may not exist yet by canonicalizing its nearest existing ancestor.
 * Uses lstat so broken symbolic links are never treated as missing path segments to walk past. */
export function canonicalTarget(target: string): string {
  const abs = path.resolve(target);
  let cur = abs;
  const tail: string[] = [];
  while (true) {
    try {
      fs.lstatSync(cur);
      break; // entry exists on disk (including symlinks, even broken ones)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  // realpathSync fails on a broken symlink (PATH_NOT_FOUND AppError) instead of bypassing it.
  const base = canonicalExisting(cur);
  return path.resolve(base, ...tail);
}

export function assertWithinScope(target: string, allowedRoots: string[]): string {
  const canonical = canonicalTarget(target);
  const roots = allowedRoots.map(canonicalExisting);
  for (const r of roots) {
    if (isPathInside(canonical, r)) return canonical;
  }
  throw new AppError('SCOPE_VIOLATION', `Target path is outside authorized workspace scope`, { target: canonical });
}

export function resolveRelativeInRoot(root: string, relativePath: string): string {
  const rootCanonical = canonicalExisting(root);
  if (path.isAbsolute(relativePath)) throw new AppError('SCOPE_VIOLATION', 'Absolute path not allowed here; expected workspace-relative path');
  return assertWithinScope(path.resolve(rootCanonical, relativePath), [rootCanonical]);
}

export function findProjectRoot(cwd: string): string {
  let cur = canonicalExisting(cwd);
  while (true) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return canonicalExisting(cwd);
    cur = parent;
  }
}

export function safeSlug(input: string, maxLen = 48): string {
  const s = input.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, maxLen);
  return s || 'item';
}
