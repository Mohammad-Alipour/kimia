import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .filter((f) => !f.startsWith('docs/validation/evidence/'));

const PATTERNS = [
  { name: 'github-token', re: /\b(ghp|gho|ghs|ghr)_[A-Za-z0-9]{24,}\b/ },
  { name: 'openai-style-secret-key', re: /\bsk-[A-Za-z0-9_-]{28,}\b/ },
  { name: 'aws-access-key-id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private-key-block', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'slack-token', re: /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/ },
];

const SKIP_EXT = new Set(['.png', '.icns', '.ico', '.gif', '.jpg', '.jpeg', '.zip', '.dmg']);
const hits = [];
for (const rel of files) {
  if (SKIP_EXT.has(path.extname(rel).toLowerCase())) continue;
  const full = path.join(root, rel);
  if (!fs.existsSync(full) || fs.statSync(full).size > 5 * 1024 * 1024) continue;
  const content = fs.readFileSync(full, 'utf8');
  for (const p of PATTERNS) {
    const m = content.match(p.re);
    if (m) hits.push({ file: rel, pattern: p.name, matchPrefix: m[0].slice(0, 8) + '…' });
  }
}

if (hits.length > 0) {
  console.error('Secret scan FAILED — potential credentials in repository files:');
  for (const h of hits) console.error(` - [${h.pattern}] ${h.file} (${h.matchPrefix})`);
  process.exit(1);
}
console.log(`Secret scan PASS (${files.length} files checked, 0 credential patterns found)`);
