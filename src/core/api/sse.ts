/**
 * Helpers for the backend's SSE chat stream. Pure functions so the parsing
 * rules are unit-testable without a network.
 */

/**
 * Split a streaming buffer into complete `\n\n`-terminated SSE events.
 * The trailing partial event (if any) is returned as `rest` and must be
 * prepended to the next network chunk — events can straddle read boundaries.
 */
export function splitSseEvents(buffer: string): { events: string[]; rest: string } {
  const parts = buffer.split('\n\n');
  const rest = parts.pop() ?? '';
  return { events: parts, rest };
}

/**
 * Exact unquoted error payload emitted by pre-S3 backends.
 * A legitimate model token containing the same words is JSON-encoded
 * (`"Something went wrong"`) and therefore starts with `"`, never matching here.
 */
const LEGACY_RAW_ERROR_PAYLOAD = 'Something went wrong';
const ERROR_PREFIX = 'Error:';

/**
 * Extract the user-facing error message from a raw SSE error control frame,
 * or return `null` for normal tokens. Recognizes both the `Error:`-prefixed
 * wire format and the legacy unquoted `Something went wrong` frame while
 * keeping JSON-encoded model tokens (`"..."`) untouched.
 */
export function parseSseError(content: string): string | null {
  if (content.startsWith('"')) return null;
  if (content.startsWith(ERROR_PREFIX)) {
    const detail = content.slice(ERROR_PREFIX.length).trim();
    return detail || LEGACY_RAW_ERROR_PAYLOAD;
  }
  if (content === LEGACY_RAW_ERROR_PAYLOAD) return LEGACY_RAW_ERROR_PAYLOAD;
  return null;
}

/**
 * Decode one SSE `data:` payload into display text.
 * The backend JSON-encodes tokens so newlines survive the SSE framing; plain
 * payloads (older backend, error sentinels) pass through unchanged.
 */
export function decodeSseToken(content: string): string {
  if (content.startsWith('"')) {
    try {
      return JSON.parse(content) as string;
    } catch {
      // Not valid JSON after all — treat as plain text.
    }
  }
  return content;
}
