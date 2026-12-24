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

const HELLO_TIMEOUT_MS = 10_000;

const nonce = requestStorageNonce();
nonce.catch((error: unknown) => console.error('Clip Insights storage frame: no session nonce', error));

async function serve(port: MessagePort, data: unknown): Promise<void> {
  const request = parseRequest(data);
  if (!request) {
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
