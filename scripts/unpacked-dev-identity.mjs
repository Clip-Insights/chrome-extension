import { createHash } from 'node:crypto';

/**
 * Published Chrome Web Store extension ID.
 * Production backend CORS strictly allowlists this ID (never the unpacked dev ID).
 */
export const PUBLISHED_STORE_EXTENSION_ID = 'ccgechmifoecebnimnccgahnoklklilj';

/**
 * Non-secret public X.509 SPKI RSA key used solely to give local/staging unpacked
 * development builds (`npm run dev` / `npm run build:unpacked`) a deterministic
 * Chrome extension ID. The throwaway private key was discarded at generation and
 * is never stored. Store builds (`npm run build` / release archives) MUST omit
 * `manifest.key`.
 */
export const UNPACKED_DEV_MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmPZPQj0lpQSWG4BZM+peMAE9heg6wXNpsl8f0FK3cIEYNo/Y8lqNKY5O1uDWmkxL2euoWRiUZ5wDlm7F4G2alwDwxZ2ArCEMAM6WA50FKkA4SzjgTJaAB27H7XaHg7aezEjfKZWTiQHxsjAesZHCQTpyS08AE8uLknuRxDruuapVJjYXn55jCs7rfqNM3w6sZviSIoND3+cIQeyHhP/BQ/TOTzJ9w4e/jWOm07Cmb2eNQw2T9pScpDsKx6S6iSMv40hhRbvAn5Vp3yQxfweE63K9ZI/VrwYV0P5wRa4zu/Qu7GEvlTtHHjU4CEqjpiL6CYLIiEW2rzI9C2md2nqR2QIDAQAB';

export const UNPACKED_DEV_EXTENSION_ID = 'afdfonkbhihjnemcdjpgeohjhpjginff';

/**
 * Derive Chrome's 32-character a-p extension ID from a base64 DER SPKI manifest `key`.
 */
export function deriveExtensionIdFromManifestKey(base64SpkiKey) {
  const der = Buffer.from(base64SpkiKey, 'base64');
  const digest = createHash('sha256').update(der).digest();
  let id = '';
  for (let i = 0; i < 16; i += 1) {
    const byte = digest[i];
    id += String.fromCharCode(97 + ((byte >> 4) & 0xf));
    id += String.fromCharCode(97 + (byte & 0xf));
  }
  return id;
}
