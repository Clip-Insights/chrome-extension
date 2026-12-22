import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import account from '../../../contracts/http/account.json';
import { createFakeChrome } from '@/core/storage/testing/fakeChrome';
import { googleLogin } from './session';
import { getToken } from './tokenStore';

vi.mock('@/core/api/env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  GOOGLE_EXTENSION_CLIENT_ID: 'client-id',
}));
vi.mock('@/core/auth/googleLogin', () => ({ getGoogleIdToken: async () => 'google-id-token' }));

const chromeEnv = createFakeChrome();
const sample = account.operations.find((op) => op.id === 'google_login') as unknown as {
  success: { status: number; body: unknown };
  error: Record<string, { status: number; body: { error: string } }>;
  invalid_type: Record<string, { status: number; body: unknown }>;
};

function serve({ status, body }: { status: number; body: unknown }): void {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
  chromeEnv.reset();
  vi.stubGlobal('chrome', chromeEnv.chrome);
});

afterEach(() => vi.unstubAllGlobals());

describe('Google login through the session', () => {
  it('stores both tokens', async () => {
    serve(sample.success);
    expect(await googleLogin()).toEqual({ ok: true, message: 'Signed in' });
    expect(await getToken('access')).toBe('<jwt>');
    expect(await getToken('refresh')).toBe('<jwt>');
  });

  it('shows the server guidance when Google sign-in is refused', async () => {
    serve(sample.error.google_unreachable);
    expect(await googleLogin()).toEqual({ ok: false, message: sample.error.google_unreachable.body.error });
  });

  it.each(['null_token', 'missing_access'])('stores nothing for %s and hides the technical reason', async (name) => {
    serve(sample.invalid_type[name]);
    expect(await googleLogin()).toEqual({ ok: false, message: 'Google sign-in failed. Please try again.' });
    expect(await getToken('access')).toBeNull();
    expect(await getToken('refresh')).toBeNull();
  });
});
