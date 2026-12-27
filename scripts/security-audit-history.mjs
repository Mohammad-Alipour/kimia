import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CREDENTIAL_PATTERNS = [
  { name: 'github-token', re: /\b(?:ghp|gho|ghs|ghr)_[A-Za-z0-9]{24,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
  { name: 'api-style-sk-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/g },
  { name: 'aws-access-key-id', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'private-key-block', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g },
  { name: 'slack-token', re: /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/g },
  { name: 'bearer-jwt', re: /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{15,}\b/g },
];

const BINARY_EXT = /\.(?:png|jpg|jpeg|gif|webp|icns|ico|dmg|zip|gz|tgz|woff2?|ttf|otf|pdf|mp4|mov|sqlite|db|node)$/i;

function gitLines(args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.split('\n').filter(Boolean);
}

const objectLines = gitLines(['rev-list', '--objects', '--all']);
const candidates = objectLines
  .map((line) => line.split(' '))
  .filter(([sha, filePath]) => sha && filePath && !BINARY_EXT.test(filePath))
  .map(([sha, filePath]) => ({ sha, filePath }));

const shaInput = candidates.map((c) => c.sha).join('\n') + '\n';
const batchCheck = spawnSync('git', ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], {
  cwd: root, input: shaInput, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
});
const metaBySha = new Map();
for (const line of batchCheck.stdout.split('\n')) {
  const [sha, type, size] = line.split(' ');
  if (sha && type === 'blob' && Number(size) <= 3 * 1024 * 1024) metaBySha.set(sha, Number(size));
}

const hits = [];
const homePathCounts = new Map();
let scannedBlobs = 0;

for (const c of candidates) {
  if (!metaBySha.has(c.sha)) continue;
  scannedBlobs++;
  const content = execFileSync('git', ['cat-file', 'blob', c.sha], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (content.includes('\u0000')) continue;
  for (const p of CREDENTIAL_PATTERNS) {
    const matches = content.match(p.re);
    if (matches && matches.length > 0) {
      hits.push({ pattern: p.name, file: c.filePath, blob: c.sha.slice(0, 12), occurrences: matches.length });
    }
  }
  const homeMatches = content.match(/\/Users\/([A-Za-z0-9._-]+)/g) || [];
  for (const hm of homeMatches) {
    homePathCounts.set(hm, (homePathCounts.get(hm) || 0) + 1);
  }
}

console.log(JSON.stringify({
  summary: {
    uniqueBlobsScanned: scannedBlobs,
    credentialHits: hits.length,
    privateHomePathPrefixes: [...homePathCounts.entries()].map(([prefix, blobOccurrences]) => ({ prefix: prefix + '…', blobOccurrences })),
    gitRefsScanned: gitLines(['for-each-ref', '--format=%(refname)']).length,
  },
  credentialHitsByPatternAndFile: hits,
}, null, 2));

process.exit(hits.length > 0 ? 1 : 0);
