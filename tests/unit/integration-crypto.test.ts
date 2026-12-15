import { mkdtempSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadOrCreateIntegrationKey, openSecret, publicKeyPem, sealSecret } from '../../src/server/kernel/config/integration-crypto.js';

describe('integration secret sealing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feedrafter-key-'));
  it('creates an owner-only key once and opens only what was sealed to it', () => {
    const path = join(dir, 'key.pem');
    const key = loadOrCreateIntegrationKey(path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(publicKeyPem(loadOrCreateIntegrationKey(path))).toBe(publicKeyPem(key));
    const sealed = sealSecret(publicKeyPem(key), 'pässwort');
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain('pässwort');
    expect(sealSecret(publicKeyPem(key), 'pässwort')).not.toBe(sealed);
    expect(openSecret(key, sealed)).toBe('pässwort');
    expect(openSecret(loadOrCreateIntegrationKey(join(dir, 'other.pem')), sealed)).toBeNull();
    const parts = sealed.split('.');
    parts[4] = Buffer.from('x').toString('base64url');
    expect(openSecret(key, parts.join('.'))).toBeNull();
    expect(openSecret(key, 'klartext')).toBeNull();
  });
  it('refuses a key file others can read or a relative path', () => {
    const path = join(dir, 'open.pem');
    writeFileSync(path, 'x'); chmodSync(path, 0o644);
    expect(() => loadOrCreateIntegrationKey(path)).toThrow();
    expect(() => loadOrCreateIntegrationKey('relative.pem')).toThrow();
  });
});
