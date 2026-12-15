import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

/**
 * Integration secrets saved in the settings are sealed to the worker's X25519 public key (ephemeral X25519,
 * HKDF-SHA256, AES-256-GCM). The web process only has the public key, so it can store secrets but never read them.
 * Format: `v1.<ephemeral spki>.<iv>.<tag>.<ciphertext>`, each base64url.
 */
const INFO = 'feedrafter integration secret v1';
const der = (key: KeyObject) => key.export({ type: 'spki', format: 'der' });
const derive = (shared: Buffer, ephemeral: Buffer, recipient: Buffer) => Buffer.from(hkdfSync('sha256', shared, Buffer.concat([ephemeral, recipient]), INFO, 32));

export function sealSecret(publicKeyPem: string, plaintext: string): string {
  const recipient = createPublicKey(publicKeyPem);
  if (recipient.asymmetricKeyType !== 'x25519') throw new Error('Invalid integration public key');
  const ephemeral = generateKeyPairSync('x25519');
  const ephemeralDer = der(ephemeral.publicKey);
  const key = derive(diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient }), ephemeralDer, der(recipient));
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', ephemeralDer, iv, cipher.getAuthTag(), body].map(part => typeof part === 'string' ? part : part.toString('base64url')).join('.');
}

/** The plaintext, or null when the value is not sealed to this key (another key, tampered, malformed). */
export function openSecret(privateKey: KeyObject, sealed: string): string | null {
  const parts = sealed.split('.');
  if (parts.length !== 5 || parts[0] !== 'v1') return null;
  try {
    const [ephemeralDer, iv, tag, body] = parts.slice(1).map(part => Buffer.from(part, 'base64url')) as [Buffer, Buffer, Buffer, Buffer];
    const ephemeral = createPublicKey({ key: ephemeralDer, format: 'der', type: 'spki' });
    const key = derive(diffieHellman({ privateKey, publicKey: ephemeral }), ephemeralDer, der(createPublicKey(privateKey)));
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch { return null; }
}

/**
 * The worker's private key from `path` (PKCS#8 PEM, owner-only file), created on first use.
 * Refuses a file that others can read or that is not a regular file.
 */
export function loadOrCreateIntegrationKey(path: string): KeyObject {
  if (!isAbsolute(path)) throw new Error('Invalid integration key path');
  let stat;
  try { stat = lstatSync(path); } catch (error) {
    if ((error as { code?: unknown }).code !== 'ENOENT') throw error;
    const { privateKey } = generateKeyPairSync('x25519');
    writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    return privateKey;
  }
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 4096) throw new Error('Invalid integration key file');
  const key = createPrivateKey(readFileSync(path, 'utf8'));
  if (key.asymmetricKeyType !== 'x25519') throw new Error('Invalid integration key file');
  return key;
}

export const publicKeyPem = (privateKey: KeyObject) => createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
