export const SYNC_KICK = 'clipinsights:sync-kick';
export const SYNC_AUTH_CHANGED = 'clipinsights:sync-auth-changed';
export const SYNC_OPEN_CONTENT = 'clipinsights:sync-open-content';

interface OpenContentRequest {
  type: typeof SYNC_OPEN_CONTENT;
  platform: string;
  contentId: string;
}

export interface OpenContentResult {
  changed: boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

export function isSyncKick(message: unknown): boolean {
  return isObject(message) && message.type === SYNC_KICK;
}

export function isAuthChanged(message: unknown): boolean {
  return isObject(message) && message.type === SYNC_AUTH_CHANGED;
}

export function isOpenContent(message: unknown): message is OpenContentRequest {
  return (
    isObject(message) &&
    message.type === SYNC_OPEN_CONTENT &&
    typeof message.platform === 'string' &&
    message.platform !== '' &&
    typeof message.contentId === 'string' &&
    message.contentId !== ''
  );
}

function send(message: object): void {
  try {
    chrome.runtime.sendMessage(message).catch(() => undefined);
  } catch {}
}

export const kickSync = (): void => send({ type: SYNC_KICK });
export const notifyAuthChanged = (): void => send({ type: SYNC_AUTH_CHANGED });

export async function openContent(platform: string, contentId: string): Promise<OpenContentResult> {
  const request: OpenContentRequest = { type: SYNC_OPEN_CONTENT, platform, contentId };
  try {
    const response: unknown = await chrome.runtime.sendMessage(request);
    return { changed: isObject(response) && response.changed === true };
  } catch {
    return { changed: false };
  }
}
