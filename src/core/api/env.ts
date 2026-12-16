function requireBuildEnv(name: string, value: string | undefined): string {
  if (import.meta.env.PROD && !value?.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value ?? '';
}

/** Backend base URL, configured at build time (see .env / .env.local). */
export const API_URL: string = requireBuildEnv('VITE_API_URL', import.meta.env.VITE_API_URL);

/** Web app base URL, for sign-up / upgrade links out of the extension. */
export const WEB_APP_URL: string = import.meta.env.VITE_WEB_APP_URL ?? 'https://app.clipinsights.org';

/** Chrome Extension OAuth client ID for Google sign-in. */
export const GOOGLE_EXTENSION_CLIENT_ID: string =
  import.meta.env.VITE_GOOGLE_EXTENSION_CLIENT_ID ?? '';

/** Secret used to obfuscate JWTs at rest. Client-side only (see ARCHITECTURE.md#authentication-and-limits). */
export const TOKEN_SECRET: string = requireBuildEnv(
  'VITE_TOKEN_SECRET',
  import.meta.env.VITE_TOKEN_SECRET,
);
