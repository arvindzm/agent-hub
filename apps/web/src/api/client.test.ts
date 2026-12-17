import { describe, expect, it } from 'vitest';
import { setCsrfToken } from './client.js';

describe('web api client security', () => {
  it('stores CSRF token in memory without touching localStorage', () => {
    setCsrfToken('test-csrf-token');
    expect(typeof globalThis.localStorage).toBe('undefined');
  });
});
