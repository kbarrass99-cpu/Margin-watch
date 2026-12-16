import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key-not-real';
const { decryptToken, encryptToken } = await import('./tokenCrypto.ts');

test('tokens round-trip and are never stored in the clear', () => {
  const sealed = encryptToken('50000601c30atpedfgu3LVvik87');
  assert.ok(sealed.startsWith('v1.'));
  assert.ok(!sealed.includes('50000601c30atpedfgu3LVvik87'));
  assert.equal(decryptToken(sealed), '50000601c30atpedfgu3LVvik87');
  // Same token, different ciphertext each time (random IV).
  assert.notEqual(encryptToken('abc'), encryptToken('abc'));
});

test('a tampered token is rejected', () => {
  const sealed = encryptToken('secret-token');
  const raw = Buffer.from(sealed.slice(3), 'base64');
  raw[raw.length - 1] ^= 1;
  assert.throws(() => decryptToken(`v1.${raw.toString('base64')}`));
});
