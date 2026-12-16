import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

// Encrypts third-party access tokens (e.g. a store owner's AliExpress buyer
// account) before they're stored. The key is derived from the server-only
// Supabase service key, so no new secret is needed; rotating that key means
// owners reconnect their accounts once.

const INFO = 'margincanary-supplier-tokens-v1';

function key(): Buffer {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set');
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), INFO, 32));
}

// AES-256-GCM: "v1." + base64(iv | tag | ciphertext).
export function encryptToken(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
}

export function decryptToken(sealed: string): string {
  if (!sealed.startsWith('v1.')) throw new Error('Unknown token format');
  const raw = Buffer.from(sealed.slice(3), 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
