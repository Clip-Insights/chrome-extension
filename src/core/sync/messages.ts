/**
 * `chrome.runtime` messages between the panel / storage frame and the service
 * worker that runs sync. Pure data plus small senders; no DOM APIs.
 */

/** A local write left something to upload: drain the outbox soon. */
export const SYNC_KICK = 'clipinsights:sync-kick';
/** The user signed in or out: re-check the sync mode now. */
export const SYNC_AUTH_CHANGED = 'clipinsights:sync-auth-changed';
/** The panel opened a content item: record the visit, restore evicted items,
 * download missing screenshot images, and pull. Answered with `OpenContentResult`. */
export const SYNC_OPEN_CONTENT = 'clipinsights:sync-open-content';

export interface OpenContentRequest {
  type: typeof SYNC_OPEN_CONTENT;
  platform: string;
  contentId: string;
}

export interface OpenContentResult {
  /** Local records of this content changed; the panel should reload them. */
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

/** Fire-and-forget message to the service worker; a sleeping or updating worker is not an error. */
function send(message: object): void {
  try {
    chrome.runtime.sendMessage(message).catch(() => undefined);
  } catch {
    // Extension context invalidated (the extension was updated under this tab).
  }
}

export const kickSync = (): void => send({ type: SYNC_KICK });
export const notifyAuthChanged = (): void => send({ type: SYNC_AUTH_CHANGED });

/** Ask the worker to bring this content up to date. Resolves `{changed: false}` on any failure. */
export async function openContent(platform: string, contentId: string): Promise<OpenContentResult> {
  const request: OpenContentRequest = { type: SYNC_OPEN_CONTENT, platform, contentId };
  try {
    const response: unknown = await chrome.runtime.sendMessage(request);
    return { changed: isObject(response) && response.changed === true };
  } catch {
    return { changed: false };
  }
}
