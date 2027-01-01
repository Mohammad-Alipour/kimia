import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AppError, type SkillInfo } from '@kimi-bot/protocol';
import { canonicalExisting, canonicalTarget, findProjectRoot, isPathInside, safeSlug } from './paths.js';

function parseScalar(s: string): unknown {
  const t = s.trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  if (t.startsWith('[') && t.endsWith(']')) return t.slice(1, -1).split(',').map((x) => parseScalar(x.trim())).filter((x) => x !== '');
  return t;
}

export function parseFrontmatter(markdown: string): { frontmatter: Record<string, unknown>; body: string } {
  if (!markdown.startsWith('---')) return { frontmatter: {}, body: markdown };
  const lines = markdown.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return { frontmatter: {}, body: markdown };
  const fm: Record<string, unknown> = {};
  let currentKey: string | null = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const listMatch = line.match(/^\s+-\s+(.*)$/);
    if (listMatch && currentKey) {
      const arr = Array.isArray(fm[currentKey]) ? (fm[currentKey] as unknown[]) : [];
      arr.push(parseScalar(listMatch[1]));
      fm[currentKey] = arr;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      currentKey = kv[1];
      const rawVal = kv[2];
      if (rawVal === '>-' || rawVal === '>' || rawVal === '|-' || rawVal === '|') {
        const collected: string[] = [];
        while (i + 1 < end && /^\s+/.test(lines[i + 1])) {
          i++;
          collected.push(lines[i].trim());
        }
        fm[kv[1]] = collected.join(rawVal.startsWith('>') ? ' ' : '\n').trim();
      } else {
        fm[kv[1]] = rawVal ? parseScalar(rawVal) : [];
      }
    }
  }
  return { frontmatter: fm, body: lines.slice(end + 1).join('\n') };
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function listSkillFiles(rootDir: string): Array<{ relPath: string; fullPath: string; size: number; sha256: string }> {
  const out: Array<{ relPath: string; fullPath: string; size: number; sha256: string }> = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.kb-')) continue;
      if (out.length >= 300) return;
      const full = path.join(dir, entry.name);
      const lst = fs.lstatSync(full);
      if (lst.isSymbolicLink()) continue; // never follow symlinks out of skill folder
      if (lst.isDirectory()) walk(full);
      else if (lst.isFile()) {
        const content = fs.readFileSync(full);
        out.push({ relPath: path.relative(rootDir, full), fullPath: full, size: lst.size, sha256: sha256Hex(content) });
      }
    }
  };
  walk(rootDir);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

function hashFolder(files: Array<{ relPath: string; sha256: string }>): string {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(f.relPath);
    h.update('\0');
    h.update(f.sha256);
    h.update('\n');
  }
  return h.digest('hex');
}

function readStagedMeta(dir: string): { reviewState: SkillInfo['reviewState']; id: string } {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, '.kb-meta.json'), 'utf8')) as { reviewState?: SkillInfo['reviewState']; id?: string };
    return { reviewState: m.reviewState ?? 'staged', id: m.id ?? dir };
  } catch {
    return { reviewState: 'staged', id: dir };
  }
}

function writeStagedMeta(dir: string, meta: { reviewState: SkillInfo['reviewState']; id: string }): void {
  fs.writeFileSync(path.join(dir, '.kb-meta.json'), JSON.stringify(meta, null, 2), { mode: 0o600 });
}

export class SkillsManager {
  private appDataDir: string;
  private stagingRoot: string;
  private libraryRoot: string;

  constructor(appDataDir: string) {
    this.appDataDir = canonicalExisting(appDataDir);
    this.stagingRoot = path.join(appDataDir, 'skills-staging');
    this.libraryRoot = path.join(appDataDir, 'skills-library');
    fs.mkdirSync(this.stagingRoot, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.libraryRoot, { recursive: true, mode: 0o700 });
  }

  get userKimiSkillsDir(): string {
    return path.join(os.homedir(), '.kimi-code', 'skills');
  }

  get userAgentsSkillsDir(): string {
    return path.join(os.homedir(), '.agents', 'skills');
  }

  get libraryDir(): string {
    return this.libraryRoot;
  }

  private inspectFolder(dir: string, scope: SkillInfo['scope'], reviewState: SkillInfo['reviewState'], id: string, managedByApp: boolean, enabledScopes: string[]): SkillInfo | null {
    const skillMdPath = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(skillMdPath)) {
      // Flat .md file support in scanned skill roots
      return null;
    }
    const text = fs.readFileSync(skillMdPath, 'utf8');
    const { frontmatter } = parseFrontmatter(text);
    const folderName = path.basename(dir);
    const name = typeof frontmatter.name === 'string' && frontmatter.name ? frontmatter.name : folderName;
    const description = typeof frontmatter.description === 'string' ? frontmatter.description : '';
    const files = listSkillFiles(dir);
    return {
      id,
      name,
      description,
      scope,
      sourcePath: dir,
      managedByApp,
      enabledScopes,
      sha256: hashFolder(files),
      files: files.map((f) => ({ path: f.relPath, size: f.size, sha256: f.sha256 })),
      frontmatter,
      reviewState,
      hasWorkflow: text.includes('```json') && text.includes('"action"'),
    };
  }

  listSkills(projectRoot: string | null, installs: Array<{ skillName: string; scope: string; projectId: string | null; targetPath: string }>): SkillInfo[] {
    const out: SkillInfo[] = [];
    const enabledFor = (name: string, scope: string, projectId: string | null) =>
      installs
        .filter((i) => i.skillName === name && i.scope === scope && (scope === 'user' || i.projectId === projectId))
        .map((i) => (scope === 'user' ? 'user' : `project:${i.projectId}`));

    const scanRoot = (root: string, scope: SkillInfo['scope'], scopeProjectId: string | null, managed: boolean) => {
      if (!fs.existsSync(root)) return;
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(root, entry.name);
        if (entry.isDirectory()) {
          if (scope === 'staged') {
            const meta = readStagedMeta(full);
            const s = this.inspectFolder(full, scope, meta.reviewState, entry.name, true, enabledFor(entry.name, 'project', null));
            if (s) out.push({ ...s, enabledScopes: [...new Set([...enabledFor(entry.name, 'project', scopeProjectId), ...enabledFor(entry.name, 'user', null)])] });
          } else {
            const s = this.inspectFolder(full, scope, managed ? 'installed' : 'installed', `${scope}:${entry.name}`, managed, enabledFor(entry.name, scope === 'user' ? 'user' : 'project', scopeProjectId));
            if (s) out.push(s);
          }
        } else if (entry.isFile() && entry.name.endsWith('.md')) {
          const text = fs.readFileSync(full, 'utf8');
          const { frontmatter } = parseFrontmatter(text);
          const name = typeof frontmatter.name === 'string' ? frontmatter.name : entry.name.replace(/\.md$/, '');
          const buf = fs.readFileSync(full);
          out.push({
            id: `${scope}:${entry.name}`,
            name,
            description: typeof frontmatter.description === 'string' ? frontmatter.description : text.split('\n').find((l) => l.trim())?.slice(0, 200) ?? '',
            scope,
            sourcePath: full,
            managedByApp: managed,
            enabledScopes: enabledFor(name, scope === 'user' ? 'user' : 'project', scopeProjectId),
            sha256: sha256Hex(buf),
            files: [{ path: entry.name, size: buf.byteLength, sha256: sha256Hex(buf) }],
            frontmatter,
            reviewState: 'installed',
            hasWorkflow: false,
          });
        }
      }
    };

    scanRoot(this.userKimiSkillsDir, 'user', null, false);
    scanRoot(this.userAgentsSkillsDir, 'user', null, false);
    scanRoot(this.libraryRoot, 'staged', projectRoot, true);
    scanRoot(this.stagingRoot, 'staged', projectRoot, true);
    if (projectRoot) {
      const root = findProjectRoot(projectRoot);
      scanRoot(path.join(root, '.kimi-code', 'skills'), 'project', projectRoot, false);
      scanRoot(path.join(root, '.agents', 'skills'), 'project', projectRoot, false);
    }
    // Deduplicate identical ids
    const byId = new Map<string, SkillInfo>();
    for (const s of out) byId.set(`${s.scope}:${s.id}`, s);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  findSkillById(skillId: string, projectRoot: string | null): SkillInfo {
    const skills = this.listSkills(projectRoot, []);
    const exact = skills.find((s) => s.id === skillId);
    if (exact) return exact;
    const stagedDir = path.join(this.stagingRoot, skillId);
    if (fs.existsSync(stagedDir)) {
      const meta = readStagedMeta(stagedDir);
      const s = this.inspectFolder(stagedDir, 'staged', meta.reviewState, skillId, true, []);
      if (s) return s;
    }
    const libDir = path.join(this.libraryRoot, skillId);
    if (fs.existsSync(libDir)) {
      const meta = readStagedMeta(libDir);
      const s = this.inspectFolder(libDir, 'staged', meta.reviewState, skillId, true, []);
      if (s) return s;
    }
    throw new AppError('SKILL_NOT_FOUND', `Skill ${skillId} not found`);
  }

  importFromSource(sourcePath: string): SkillInfo {
    const canonical = canonicalExisting(sourcePath);
    const st = fs.statSync(canonical);
    const dirName = safeSlug(path.basename(canonical, path.extname(canonical)));
    const maxBytes = 5 * 1024 * 1024;
    const maxFiles = 200;

    let targetName: string;
    let singleBody: string | null = null;
    let singleName = '';
    let singleDesc = '';
    let dirFiles: Array<{ relPath: string; fullPath: string; size: number; sha256: string }> | null = null;

    if (st.isFile()) {
      if (!canonical.endsWith('.md')) throw new AppError('INVALID_SKILL', 'Only .md skill files or skill folders with SKILL.md can be imported');
      targetName = dirName;
      if (st.size > maxBytes) throw new AppError('SKILL_TOO_LARGE', 'Skill exceeds 5 MB single-file import limit');
      const buf = fs.readFileSync(canonical);
      if (buf.byteLength > maxBytes) throw new AppError('SKILL_TOO_LARGE', 'Skill exceeds 5 MB single-file import limit');
      if (buf.includes(0)) throw new AppError('INVALID_SKILL', 'Skill markdown file must be valid UTF-8 text without NUL bytes');
      const raw = buf.toString('utf8');
      if (!raw.trim()) throw new AppError('INVALID_SKILL', 'Skill markdown file is empty');
      const lines = raw.split(/\r?\n/);
      if (lines[0].trim() === '---' && !lines.some((l, idx) => idx > 0 && l.trim() === '---')) {
        throw new AppError('INVALID_SKILL', 'Skill frontmatter is missing its closing --- delimiter');
      }
      const { frontmatter, body } = parseFrontmatter(raw);
      const rawName = typeof frontmatter.name === 'string' && frontmatter.name.trim() ? frontmatter.name.trim() : dirName;
      singleName = rawName.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || targetName;
      singleDesc = (typeof frontmatter.description === 'string' ? frontmatter.description : body.trim().split('\n')[0]?.slice(0, 200) || 'Imported skill').replace(/[\r\n]+/g, ' ').slice(0, 300);
      singleBody = body.trim();
    } else if (st.isDirectory()) {
      const skillMd = path.join(canonical, 'SKILL.md');
      if (!fs.existsSync(skillMd) || !fs.statSync(skillMd).isFile()) throw new AppError('INVALID_SKILL', 'Skill directory must contain a non-symlink SKILL.md');
      const skillStat = fs.statSync(skillMd);
      if (skillStat.size > maxBytes) throw new AppError('SKILL_TOO_LARGE', 'Skill SKILL.md exceeds 5 MB import limit');
      const mdBuf = fs.readFileSync(skillMd);
      if (mdBuf.includes(0)) throw new AppError('INVALID_SKILL', 'Skill SKILL.md must be valid text without NUL bytes');
      const { frontmatter } = parseFrontmatter(mdBuf.toString('utf8'));
      targetName = safeSlug(typeof frontmatter.name === 'string' ? frontmatter.name : dirName);
      const files = listSkillFiles(canonical);
      const totalBytes = files.reduce((a, f) => a + f.size, 0);
      if (files.length > maxFiles || totalBytes > maxBytes) throw new AppError('SKILL_TOO_LARGE', 'Skill exceeds 200 files or 5 MB import limit');
      if (!files.some((f) => f.relPath === 'SKILL.md')) throw new AppError('INVALID_SKILL', 'Skill directory must contain SKILL.md');
      dirFiles = files;
    } else {
      throw new AppError('INVALID_SKILL', 'Unsupported skill source');
    }

    const targetDir = path.join(this.stagingRoot, targetName);
    const libraryDir = path.join(this.libraryRoot, targetName);
    if (fs.existsSync(targetDir) || fs.existsSync(libraryDir)) {
      throw new AppError('SKILL_COLLISION', `A staged or library skill with slug '${targetName}' already exists. Delete it explicitly before importing a replacement.`);
    }

    const tmpDir = fs.mkdtempSync(path.join(this.stagingRoot, '.kb-import-'));
    let published = false;
    try {
      if (singleBody !== null) {
        fs.writeFileSync(path.join(tmpDir, 'SKILL.md'), `---\nname: ${singleName}\ndescription: ${singleDesc}\n---\n\n${singleBody}\n`, { mode: 0o600 });
      } else if (dirFiles) {
        for (const f of dirFiles) {
          const dest = path.join(tmpDir, f.relPath);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(f.fullPath, dest);
          fs.chmodSync(dest, 0o600);
        }
      }
      writeStagedMeta(tmpDir, { reviewState: 'staged', id: targetName });
      const inspected = this.inspectFolder(tmpDir, 'staged', 'staged', targetName, true, []);
      if (!inspected || inspected.files.length < 1 || inspected.files.length > maxFiles || inspected.files.reduce((a, f) => a + f.size, 0) > maxBytes) {
        throw new AppError('INVALID_SKILL', 'Imported skill failed pre-publish staging inspection');
      }
      if (fs.existsSync(targetDir)) throw new AppError('SKILL_COLLISION', `A staged skill with slug '${targetName}' already exists.`);
      fs.renameSync(tmpDir, targetDir);
      published = true;
    } finally {
      if (!published) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
      }
    }

    return this.inspectFolder(targetDir, 'staged', 'staged', targetName, true, [])!;
  }

  approveStaged(skillId: string): SkillInfo {
    const dir = path.join(this.stagingRoot, safeSlug(skillId, 60));
    const target = fs.existsSync(dir) ? dir : path.join(this.libraryRoot, safeSlug(skillId, 60));
    if (!fs.existsSync(target)) throw new AppError('SKILL_NOT_FOUND', 'Staged skill not found');
    writeStagedMeta(target, { reviewState: 'approved', id: skillId });
    return this.inspectFolder(target, 'staged', 'approved', skillId, true, [])!;
  }

  writeCustomSkill(name: string, description: string, body: string, approve: boolean): SkillInfo {
    const slug = safeSlug(name, 50);
    const dir = path.join(this.libraryRoot, slug);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const cleanName = name.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60);
    const safeDesc = description.replace(/[\r\n]+/g, ' ').slice(0, 500);
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${cleanName}\ndescription: ${safeDesc}\n---\n\n${body}\n`, { mode: 0o600 });
    writeStagedMeta(dir, { reviewState: approve ? 'approved' : 'staged', id: slug });
    return this.inspectFolder(dir, 'staged', approve ? 'approved' : 'staged', slug, true, [])!;
  }

  readSkillFile(skillId: string, relativePath: string, projectRoot: string | null): string {
    const skill = this.findSkillById(skillId, projectRoot);
    const root = skill.sourcePath;
    const abs = path.resolve(root, relativePath);
    if (!isPathInside(abs, canonicalExisting(root)) || relativePath.includes('..')) {
      throw new AppError('SCOPE_VIOLATION', 'File path escapes skill directory');
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new AppError('NOT_FOUND', 'Skill file not found');
    const buf = fs.readFileSync(abs);
    if (buf.byteLength > 512 * 1024) throw new AppError('TOO_LARGE', 'File too large to preview');
    if (buf.includes(0)) throw new AppError('BINARY_FILE', 'Binary file cannot be previewed as text');
    return buf.toString('utf8');
  }

  /**
   * Enable a reviewed skill by creating an owned symlink in a documented skills directory.
   * Never overwrites existing user files or directories.
   */
  setEnabled(skill: SkillInfo, scope: 'project' | 'user', opts: { projectRoot?: string | null; projectId?: string; enabled: boolean }): string {
    if (!skill.managedByApp && scope === 'user' && skill.scope === 'user') {
      // Native user skills are already in a scanned directory.
      return skill.sourcePath;
    }
    if (skill.managedByApp && skill.reviewState !== 'approved') {
      throw new AppError('SKILL_NOT_REVIEWED', 'Skill must be reviewed and approved before enabling');
    }
    let destRoot: string;
    if (scope === 'project') {
      if (!opts.projectRoot) throw new AppError('PROJECT_REQUIRED', 'Project scope requires a project root');
      destRoot = path.join(findProjectRoot(opts.projectRoot), '.kimi-code', 'skills');
    } else {
      destRoot = this.userAgentsSkillsDir;
    }
    fs.mkdirSync(destRoot, { recursive: true, mode: 0o755 });
    const folderName = safeSlug(skill.name, 50);
    const dest = path.join(destRoot, folderName);
    const sourceDir = skill.files.some((f) => f.path === 'SKILL.md') ? skill.sourcePath : path.dirname(skill.sourcePath);

    if (opts.enabled) {
      const existsOrLink = (() => { try { fs.lstatSync(dest); return true; } catch { return false; } })();
      if (existsOrLink) {
        const lst = fs.lstatSync(dest);
        if (lst.isSymbolicLink()) {
          const existingLink = fs.readlinkSync(dest);
          if (path.resolve(destRoot, existingLink) === sourceDir) return dest;
          if (!isPathInside(canonicalTarget(path.resolve(destRoot, existingLink)), canonicalExisting(this.appDataDir))) {
            throw new AppError('SKILL_CONFLICT', `A skill already exists at ${dest}; refusing to overwrite it`);
          }
        } else {
          throw new AppError('SKILL_CONFLICT', `A file or folder already exists at ${dest}; refusing to overwrite it`);
        }
        fs.unlinkSync(dest);
      }
      fs.symlinkSync(sourceDir, dest, 'dir');
      return dest;
    }

    if (fs.existsSync(dest) || fs.lstatSync(dest).isSymbolicLink()) {
      const lst = fs.lstatSync(dest);
      if (!lst.isSymbolicLink()) throw new AppError('SKILL_CONFLICT', `Refusing to remove non-symlink path ${dest}`);
      const target = path.resolve(destRoot, fs.readlinkSync(dest));
      if (!isPathInside(canonicalTarget(target), canonicalExisting(this.appDataDir))) {
        throw new AppError('SKILL_NOT_OWNED', 'Skill link is not managed by Kimi Bot');
      }
      fs.unlinkSync(dest);
    }
    return dest;
  }

  deleteStaged(skillId: string): void {
    const slug = safeSlug(skillId, 60);
    for (const base of [this.stagingRoot, this.libraryRoot]) {
      const dir = path.join(base, slug);
      if (fs.existsSync(dir) && isPathInside(dir, base)) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
