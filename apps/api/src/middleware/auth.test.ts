import argon2 from 'argon2';
import { describe, expect, it } from 'vitest';
import { hashToken, signCsrfToken, verifyCsrfToken } from '../middleware/auth.js';

describe('auth & CSRF primitives', () => {
  it('hashes and verifies passwords with Argon2id', async () => {
    const hash = await argon2.hash('correct-horse-battery-staple', {
      type: argon2.argon2id,
    });
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await argon2.verify(hash, 'correct-horse-battery-staple')).toBe(true);
    expect(await argon2.verify(hash, 'wrong-password')).toBe(false);
  });

  it('hashes session tokens deterministically without storing plaintext', () => {
    const raw = 'raw-session-token-123';
    const hashed = hashToken(raw);
    expect(hashed).not.toBe(raw);
    expect(hashed).toHaveLength(64);
    expect(hashToken(raw)).toBe(hashed);
  });

  it('signs and verifies session-bound CSRF tokens', () => {
    const secret = 'csrf-secret-value';
    const token = signCsrfToken('session-abc', secret);
    expect(verifyCsrfToken(token, secret, 'session-abc')).toBe(true);
    expect(verifyCsrfToken(token, secret, 'session-other')).toBe(false);
    expect(verifyCsrfToken(`${token}tampered`, secret, 'session-abc')).toBe(false);
  });
});
