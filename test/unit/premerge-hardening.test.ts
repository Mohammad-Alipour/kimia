import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError, MCP_SECRET_MASK, ProjectPolicySchema } from '@kimi-bot/protocol';
import { AppDatabase, RepositoryStore } from '@kimi-bot/storage';
import {
  findPlaintextMcpSecrets,
  publicMcpTransport,
  resolveMcpTransportSecrets,
  sealMcpTransportForStorage,
  verifyPostApprovalExecution,
  classifyBrowserTypeApproval,
} from '@kimi-bot/core';
import type { SecretCipher } from '@kimi-bot/core';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-pm-unit-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function makeCipher(): SecretCipher {
  return {
    kind: 'premerge-unit-cipher',
    isAvailable: () => true,
    encrypt(plain: string) { return 'C1:' + Buffer.from(plain, 'utf8').toString('base64'); },
    decrypt(ct: string) { return Buffer.from(ct.slice(3), 'base64').toString('utf8'); },
  };
}

function makeStore() {
  const db = new AppDatabase(':memory:');
  const store = new RepositoryStore(db);
  const p = store.createProject({ name: 'P', policy: ProjectPolicySchema.parse({}) });
  return { db, store, projectId: p.id };
}

describe('Pre-merge item 1: MCP API key rotation, replacement, deletion and atomic rollback', () => {
  it('rotates/replaces a key deleting old blob, deletes on empty KEY= and preserves unchanged masked secret', () => {
    const { db, store } = makeStore();
    const cipher = makeCipher();
    const t1 = sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: ['a.js'], env: { API_TOKEN: 'secret-one-111', DB_PASSWORD: 'db-pass-222', MODE: 'dev' } },
      previous: null, store, cipher,
    });
    expect(db.all('SELECT ref FROM secret_blobs')).toHaveLength(2);

    // Replace/rotate only API_TOKEN; DB_PASSWORD masked stays unchanged.
    const t2 = sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: ['a.js'], env: { API_TOKEN: 'secret-two-333', DB_PASSWORD: MCP_SECRET_MASK, MODE: 'prod' } },
      previous: t1, store, cipher,
    });
    expect(Object.keys(t2.env).sort()).toEqual(['API_TOKEN', 'DB_PASSWORD', 'MODE']);
    const resolved2 = resolveMcpTransportSecrets(t2, store, cipher) as Extract<typeof t2, { type: 'stdio' }>;
    expect(resolved2.env.API_TOKEN).toBe('secret-two-333');
    expect(resolved2.env.DB_PASSWORD).toBe('db-pass-222');
    expect(resolved2.env.MODE).toBe('prod');
    // Exactly 2 live blobs (old API_TOKEN blob deleted, DB_PASSWORD blob reused).
    expect(db.all('SELECT ref FROM secret_blobs')).toHaveLength(2);
    expect(t2.env.DB_PASSWORD).toBe(t1.env.DB_PASSWORD);
    expect(t2.env.API_TOKEN).not.toBe(t1.env.API_TOKEN);

    // Empty KEY= deletes that secret entry and its blob; removing line also deletes.
    const t3 = sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: ['a.js'], env: { DB_PASSWORD: MCP_SECRET_MASK, MODE: 'prod', API_TOKEN: '' } },
      previous: t2, store, cipher,
    });
    expect(t3.env).not.toHaveProperty('API_TOKEN');
    expect(db.all('SELECT ref FROM secret_blobs')).toHaveLength(1);
    const pub3 = publicMcpTransport(t3);
    expect(pub3.env.DB_PASSWORD).toBe(MCP_SECRET_MASK);

    // Also sensitive keys in HTTP headers behave identically.
    const h1 = sealMcpTransportForStorage({
      transport: { type: 'http', url: 'https://mcp.example.com', headers: { Authorization: 'Bearer old-token-abc', 'X-Env': 'prod' } },
      previous: null, store, cipher,
    });
    const h2 = sealMcpTransportForStorage({
      transport: { type: 'http', url: 'https://mcp.example.com', headers: { Authorization: 'Bearer new-token-xyz', 'X-Env': 'prod' } },
      previous: h1, store, cipher,
    });
    expect(JSON.stringify(h2)).not.toContain('old-token-abc');
    expect(findPlaintextMcpSecrets(h2)).toHaveLength(0);

    // Legacy plaintext secret passed back masked from Edit modal is sealed into encryption rather than throwing.
    const legacyPrev = { type: 'stdio' as const, command: 'node', args: [], env: { API_TOKEN: 'legacy-plain-abc' } };
    const sealedLegacy = sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: [], env: { API_TOKEN: MCP_SECRET_MASK } },
      previous: legacyPrev, store, cipher,
    });
    expect(sealedLegacy.env.API_TOKEN).toMatch(/^secret-ref:/);
    const decLegacy = resolveMcpTransportSecrets(sealedLegacy, store, cipher);
    expect(decLegacy.type === 'stdio' && decLegacy.env.API_TOKEN).toBe('legacy-plain-abc');
    db.close();
  });

  it('rolls back all blob writes and deletions atomically if sealing fails midway', () => {
    const { db, store } = makeStore();
    const cipher = makeCipher();
    const t1 = sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: [], env: { API_TOKEN: 'keep-me-safe-1', OTHER_TOKEN: 'keep-me-safe-2' } },
      previous: null, store, cipher,
    });
    const blobsBefore = db.all('SELECT ref, ciphertext FROM secret_blobs');
    expect(blobsBefore).toHaveLength(2);

    // First key rotates API_TOKEN (would insert new blob), second key uses MASK on nonexistent key -> throws.
    expect(() => sealMcpTransportForStorage({
      transport: { type: 'stdio', command: 'node', args: [], env: { OTHER_TOKEN: 'rotated-value-3', BRAND_NEW_TOKEN: MCP_SECRET_MASK } },
      previous: t1, store, cipher,
    })).toThrow(/No previously stored secret/);

    const blobsAfter = db.all('SELECT ref, ciphertext FROM secret_blobs');
    expect(blobsAfter).toEqual(blobsBefore);
    const resolved = resolveMcpTransportSecrets(t1, store, cipher) as Extract<typeof t1, { type: 'stdio' }>;
    expect(resolved.env.API_TOKEN).toBe('keep-me-safe-1');
    expect(resolved.env.OTHER_TOKEN).toBe('keep-me-safe-2');
    db.close();
  });
});

describe('Pre-merge item 3: Browser approval URL/scope exact binding policy', () => {
  it('browser_type always requires approval even without submit (input/change side effects)', () => {
    expect(classifyBrowserTypeApproval(false).requiresApproval).toBe(true);
    expect(classifyBrowserTypeApproval(undefined).requiresApproval).toBe(true);
    expect(classifyBrowserTypeApproval(true).requiresApproval).toBe(true);
  });

  it('rejects same-origin path/query navigation after approval and scope mismatch, allows fragment-only scroll', () => {
    const tab = { id: 't', projectId: 'p', controller: 'agent' as const, agentId: 'a1', url: 'https://shop.example/checkout?cart=1' };
    const desc = { found: true, tag: 'button', label: 'Pay', formAction: 'https://shop.example/pay' };
    const base = { identity: { agentId: 'a1', projectId: 'p' }, beforeUrl: 'https://shop.example/checkout?cart=1', approvedScope: 'https://shop.example/checkout?cart=1', beforeDesc: desc, afterDesc: desc, emergencyStopped: false };
    expect(verifyPostApprovalExecution({ ...base, tabAfter: tab }).ok).toBe(true);
    expect(verifyPostApprovalExecution({ ...base, tabAfter: { ...tab, url: 'https://shop.example/checkout?cart=2' } }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...base, tabAfter: { ...tab, url: 'https://shop.example/other' } }).ok).toBe(false);
    expect(verifyPostApprovalExecution({ ...base, tabAfter: { ...tab, url: 'https://shop.example/checkout?cart=1#pay' } }).ok).toBe(true);
    expect(verifyPostApprovalExecution({ ...base, approvedScope: 'https://shop.example', tabAfter: tab }).ok).toBe(false);
    expect(AppError).toBeDefined();
  });
});
