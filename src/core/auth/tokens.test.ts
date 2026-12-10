import { describe, expect, it } from 'vitest';
import { isTokenExpired, tokenUserId } from './tokens';

function jwt(payload: object): string {
  const encode = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'HS256' })}.${encode(payload)}.sig`;
}

describe('tokenUserId', () => {
  it('reads SimpleJWT\'s user_id claim', () => {
    expect(tokenUserId(jwt({ user_id: 42 }))).toBe('42');
    expect(tokenUserId(jwt({ user_id: 'abc' }))).toBe('abc');
  });

  it('returns null without a usable claim', () => {
    expect(tokenUserId(null)).toBeNull();
    expect(tokenUserId(jwt({}))).toBeNull();
    expect(tokenUserId('not-a-jwt')).toBeNull();
  });
});

describe('isTokenExpired', () => {
  it('treats tokens about to lapse as expired', () => {
    const now = Math.floor(Date.now() / 1000);
    expect(isTokenExpired(jwt({ exp: now + 3600 }))).toBe(false);
    expect(isTokenExpired(jwt({ exp: now + 10 }))).toBe(true);
    expect(isTokenExpired(jwt({}))).toBe(true);
    expect(isTokenExpired(null)).toBe(true);
  });
});
