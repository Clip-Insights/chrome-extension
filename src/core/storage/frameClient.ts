import { requestStorageNonce } from './nonce';
import {
  FRAME_CONNECT,
  FRAME_HELLO,
  isReadyMessage,
  type OpArgs,
  type OpResult,
  parseResponse,
  STORAGE_FRAME_PATH,
  type StorageOp,
  type StorageRequest,
  type WireError,
} from './protocol';

/**
 * Content-script side of the storage frame (docs/adr/0002-extension-origin-storage-frame.md).
 * Creates the hidden frame on first use, authenticates a `MessagePort` to it and
 * sends typed requests with timeouts. One frame per tab; it survives SPA
 * navigations and is recreated if it disappears or stops answering.
 */

const CONNECT_TIMEOUT_MS = 15_000;
export const REQUEST_TIMEOUT_MS = 20_000;

/** The frame could not be reached: not loaded, not authenticated, or not answering. */
export class StorageUnavailableError extends Error {
  override name = 'StorageUnavailableError';
}

/** The frame answered with an error (e.g. `QuotaExceededError`, `VersionError`). */
export class StorageRequestError extends Error {
  constructor(
    readonly op: StorageOp,
    error: WireError,
  ) {
    super(`${op}: ${error.message}`);
    this.name = error.name;
  }
}

interface Pending {
  op: StorageOp;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Connection {
  frame: HTMLIFrameElement;
  port: MessagePort;
  pending: Map<number, Pending>;
  closed: boolean;
}

let connecting: Promise<Connection> | null = null;
/** The connection `connecting` resolved to, so a stale one never clears a newer one. */
let active: Connection | null = null;
let nextId = 1;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StorageUnavailableError(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function createFrame(): { frame: HTMLIFrameElement; loaded: Promise<void> } {
  const frame = document.createElement('iframe');
  // `use_dynamic_url` makes this a per-session URL that a page cannot guess.
  frame.src = chrome.runtime.getURL(STORAGE_FRAME_PATH);
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'display:none !important';
  const loaded = new Promise<void>((resolve) => frame.addEventListener('load', () => resolve(), { once: true }));
  (document.body ?? document.documentElement).appendChild(frame);
  return { frame, loaded };
}

function dispatch(conn: Connection, data: unknown): void {
  const response = parseResponse(data);
  if (!response) return;
  const entry = conn.pending.get(response.id);
  if (!entry) return;
  conn.pending.delete(response.id);
  clearTimeout(entry.timer);
  if (response.ok) entry.resolve(response.result);
  else entry.reject(new StorageRequestError(entry.op, response.error));
}

async function connect(): Promise<Connection> {
  const { frame, loaded } = createFrame();
  try {
    const [nonce] = await withTimeout(
      Promise.all([requestStorageNonce(), loaded]),
      CONNECT_TIMEOUT_MS,
      'The storage frame did not load',
    );
    const target = frame.contentWindow;
    if (!target) throw new StorageUnavailableError('The storage frame has no window');

    const channel = new MessageChannel();
    const ready = new Promise<void>((resolve) => {
      channel.port1.onmessage = (event) => {
        if (isReadyMessage(event.data)) resolve();
      };
    });
    // The frame runs in the extension's own origin (not the per-session dynamic
    // host), so the port only ever reaches our page.
    target.postMessage({ type: FRAME_CONNECT }, `chrome-extension://${chrome.runtime.id}`, [channel.port2]);
    channel.port1.postMessage({ type: FRAME_HELLO, nonce });
    await withTimeout(ready, CONNECT_TIMEOUT_MS, 'The storage frame did not accept the connection');

    const conn: Connection = { frame, port: channel.port1, pending: new Map(), closed: false };
    channel.port1.onmessage = (event) => dispatch(conn, event.data);
    active = conn;
    return conn;
  } catch (error) {
    frame.remove();
    throw error;
  }
}

/** Drop a dead connection so the next call builds a new frame. */
function discard(conn: Connection, reason: string): void {
  if (conn.closed) return;
  conn.closed = true;
  conn.port.close();
  conn.frame.remove();
  for (const entry of conn.pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(new StorageUnavailableError(reason));
  }
  conn.pending.clear();
  if (active === conn) {
    active = null;
    connecting = null;
  }
}

async function getConnection(): Promise<Connection> {
  if (connecting) {
    const conn = await connecting;
    // YouTube re-renders parts of the page; if our frame went with it, start over.
    if (conn.frame.isConnected && !conn.closed) return conn;
    discard(conn, 'The storage frame was removed from the page');
  }
  connecting ??= connect().catch((error: unknown) => {
    connecting = null;
    throw error;
  });
  return connecting;
}

/** Send one request to the storage frame and wait for its answer. */
export async function callStorage<K extends StorageOp>(
  op: K,
  args: OpArgs<K>,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<OpResult<K>> {
  const conn = await getConnection();
  const id = nextId;
  nextId += 1;
  const request: StorageRequest<K> = { id, op, args };
  return new Promise<OpResult<K>>((resolve, reject) => {
    const timer = setTimeout(() => {
      conn.pending.delete(id);
      // A frame that doesn't answer is presumed dead; rebuild it next time.
      discard(conn, 'The storage frame stopped answering');
      reject(new StorageUnavailableError(`Storage did not answer "${op}" within ${timeoutMs / 1000} s`));
    }, timeoutMs);
    conn.pending.set(id, { op, resolve: (value) => resolve(value as OpResult<K>), reject, timer });
    conn.port.postMessage(request);
  });
}
