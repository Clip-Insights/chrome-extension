import { requestStorageNonce } from '@/core/storage/nonce';
import {
  FRAME_READY,
  isAuthenticHello,
  isConnectMessage,
  parseRequest,
  type StorageResponse,
  toWireError,
} from '@/core/storage/protocol';
import { runRequest } from './handlers';

/**
 * Storage frame: a hidden extension page embedded by the panel. It opens
 * `ClipInsightsDB` in the extension origin and serves the panel's requests over
 * an authenticated `MessagePort` (docs/adr/0002-extension-origin-storage-frame.md).
 *
 * Any page script can post to this window, so a port is served only after its
 * first message carries the session nonce, which only extension contexts can get.
 */

/** A port that has not authenticated within this time is closed. */
const HELLO_TIMEOUT_MS = 10_000;

const nonce = requestStorageNonce();
nonce.catch((error: unknown) => console.error('Clip Insights storage frame: no session nonce', error));

async function serve(port: MessagePort, data: unknown): Promise<void> {
  const request = parseRequest(data);
  if (!request) {
    // Answer malformed requests that carry an id, so the caller fails fast
    // instead of waiting for its timeout.
    const id = (data as { id?: unknown } | null)?.id;
    if (Number.isInteger(id)) {
      const response: StorageResponse = { id: id as number, ok: false, error: { name: 'TypeError', message: 'Malformed storage request' } };
      port.postMessage(response);
    }
    return;
  }
  let response: StorageResponse;
  try {
    response = { id: request.id, ok: true, result: await runRequest(request.op, request.args) };
  } catch (error) {
    console.error(`Clip Insights storage frame: ${request.op} failed`, error);
    response = { id: request.id, ok: false, error: toWireError(error) };
  }
  port.postMessage(response);
}

function acceptPort(port: MessagePort): void {
  const timer = setTimeout(() => port.close(), HELLO_TIMEOUT_MS);
  port.onmessage = (first) => {
    clearTimeout(timer);
    // Only the first message may authenticate; ignore anything until it has.
    port.onmessage = null;
    nonce.then(
      (expected) => {
        if (!isAuthenticHello(first.data, expected)) {
          port.close();
          return;
        }
        port.onmessage = (event) => void serve(port, event.data);
        port.postMessage({ type: FRAME_READY });
      },
      () => port.close(),
    );
  };
}

window.addEventListener('message', (event) => {
  if (!isConnectMessage(event.data)) return;
  const [port] = event.ports;
  if (port) acceptPort(port);
});
