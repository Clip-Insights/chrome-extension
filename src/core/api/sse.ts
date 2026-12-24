export function splitSseEvents(buffer: string): { events: string[]; rest: string } {
  const parts = buffer.split('\n\n');
  const rest = parts.pop() ?? '';
  return { events: parts, rest };
}

const LEGACY_RAW_ERROR_PAYLOAD = 'Something went wrong';
const ERROR_PREFIX = 'Error:';

export function parseSseError(content: string): string | null {
  if (content.startsWith('"')) return null;
  if (content.startsWith(ERROR_PREFIX)) {
    const detail = content.slice(ERROR_PREFIX.length).trim();
    return detail || LEGACY_RAW_ERROR_PAYLOAD;
  }
  if (content === LEGACY_RAW_ERROR_PAYLOAD) return LEGACY_RAW_ERROR_PAYLOAD;
  return null;
}

export function decodeSseToken(content: string): string {
  if (!content.startsWith('"')) return content;
  try {
    return JSON.parse(content) as string;
  } catch {
    return content;
  }
}
