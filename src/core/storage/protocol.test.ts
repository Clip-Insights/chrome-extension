import { describe, expect, it } from 'vitest';
import {
  FRAME_CONNECT,
  FRAME_HELLO,
  FRAME_READY,
  isAuthenticHello,
  isConnectMessage,
  isImportRecord,
  isNonceRequest,
  isReadyMessage,
  isValidNonce,
  NONCE_REQUEST,
  parseRequest,
  parseResponse,
  toWireError,
} from './protocol';

const NONCE = 'a'.repeat(64);
const ref = { platform: 'youtube', contentId: 'https://www.youtube.com/watch?v=x' };
const sync = { ...ref, createdAt: 1, updatedAt: 1, lastAccessedAt: 1, syncStatus: 'local', deleted: false };

describe('handshake', () => {
  it('accepts a hello with the exact nonce', () => {
    expect(isAuthenticHello({ type: FRAME_HELLO, nonce: NONCE }, NONCE)).toBe(true);
  });

  it('rejects a wrong, missing, short or differently typed nonce', () => {
    expect(isAuthenticHello({ type: FRAME_HELLO, nonce: 'b'.repeat(64) }, NONCE)).toBe(false);
    expect(isAuthenticHello({ type: FRAME_HELLO, nonce: `${NONCE}x` }, NONCE)).toBe(false);
    expect(isAuthenticHello({ type: FRAME_HELLO }, NONCE)).toBe(false);
    expect(isAuthenticHello({ type: FRAME_HELLO, nonce: 42 }, NONCE)).toBe(false);
    // Both sides empty must not count as a match.
    expect(isAuthenticHello({ type: FRAME_HELLO, nonce: '' }, '')).toBe(false);
  });

  it('rejects a request sent as the first message instead of a hello', () => {
    expect(isAuthenticHello({ id: 1, op: 'getTimeline', args: ref, nonce: NONCE }, NONCE)).toBe(false);
    expect(isAuthenticHello(null, NONCE)).toBe(false);
    expect(isAuthenticHello('hello', NONCE)).toBe(false);
  });

  it('only treats 32+ character strings as nonces', () => {
    expect(isValidNonce('x'.repeat(31))).toBe(false);
    expect(isValidNonce('x'.repeat(32))).toBe(true);
    expect(isValidNonce(undefined)).toBe(false);
  });

  it('recognises the control messages', () => {
    expect(isConnectMessage({ type: FRAME_CONNECT })).toBe(true);
    expect(isReadyMessage({ type: FRAME_READY })).toBe(true);
    expect(isNonceRequest({ type: NONCE_REQUEST })).toBe(true);
    expect(isConnectMessage({ type: FRAME_READY })).toBe(false);
    expect(isNonceRequest(undefined)).toBe(false);
  });
});

describe('parseRequest', () => {
  it('accepts well-formed requests', () => {
    expect(parseRequest({ id: 1, op: 'getTimeline', args: ref })).toEqual({ id: 1, op: 'getTimeline', args: ref });
    expect(parseRequest({ id: 2, op: 'saveNote', args: { ...ref, text: '', videoTimestamp: 0 } })).not.toBeNull();
    expect(parseRequest({ id: 3, op: 'deleteNote', args: { id: 7 } })).not.toBeNull();
    expect(parseRequest({ id: 4, op: 'purgeIfDue', args: {} })).not.toBeNull();
    expect(parseRequest({ id: 5, op: 'getInsight', args: { ...ref, kind: 'keypoints' } })).not.toBeNull();
    const blob = new Blob(['x'], { type: 'image/jpeg' });
    expect(
      parseRequest({ id: 6, op: 'saveScreenshot', args: { ...ref, blob, width: 10, height: 5, videoTimestamp: 1.5 } }),
    ).not.toBeNull();
  });

  it('rejects malformed envelopes', () => {
    expect(parseRequest(null)).toBeNull();
    expect(parseRequest({ op: 'getTimeline', args: ref })).toBeNull();
    expect(parseRequest({ id: 0, op: 'getTimeline', args: ref })).toBeNull();
    expect(parseRequest({ id: 1.5, op: 'getTimeline', args: ref })).toBeNull();
    expect(parseRequest({ id: 1, op: 'dropDatabase', args: {} })).toBeNull();
    expect(parseRequest({ id: 1, op: 'toString', args: {} })).toBeNull();
    expect(parseRequest({ id: 1, op: 'getTimeline' })).toBeNull();
    expect(parseRequest({ id: 1, op: 'getTimeline', args: [] })).toBeNull();
  });

  it('rejects bad arguments', () => {
    expect(parseRequest({ id: 1, op: 'getTimeline', args: { platform: 'youtube' } })).toBeNull();
    expect(parseRequest({ id: 1, op: 'getTimeline', args: { ...ref, contentId: '' } })).toBeNull();
    expect(parseRequest({ id: 1, op: 'saveNote', args: { ...ref, text: 1, videoTimestamp: 0 } })).toBeNull();
    expect(parseRequest({ id: 1, op: 'saveNote', args: { ...ref, text: 'a', videoTimestamp: Number.NaN } })).toBeNull();
    expect(parseRequest({ id: 1, op: 'deleteNote', args: { id: -1 } })).toBeNull();
    expect(parseRequest({ id: 1, op: 'getInsight', args: { ...ref, kind: 'notes' } })).toBeNull();
    expect(
      parseRequest({ id: 1, op: 'saveScreenshot', args: { ...ref, blob: 'data:,', width: 1, height: 1, videoTimestamp: 0 } }),
    ).toBeNull();
  });

  it('validates every imported record against its store', () => {
    const note = { ...sync, clientId: 'c1', legacyKey: '1:1', text: 'hi', videoTimestamp: 2 };
    expect(parseRequest({ id: 1, op: 'importRecords', args: { store: 'notes', records: [note] } })).not.toBeNull();
    expect(parseRequest({ id: 1, op: 'importRecords', args: { store: 'notes', records: [note, { ...note, text: 5 }] } })).toBeNull();
    expect(parseRequest({ id: 1, op: 'importRecords', args: { store: 'nope', records: [] } })).toBeNull();
  });
});

describe('isImportRecord', () => {
  const blob = new Blob(['x'], { type: 'image/jpeg' });
  const shot = { ...sync, clientId: 'c', legacyKey: '1:1', blob, blobEvicted: false, videoTimestamp: 0 };

  it('accepts a Blob screenshot and a data-URL screenshot', () => {
    expect(isImportRecord('screenshots', shot)).toBe(true);
    const { blob: _blob, ...noBlob } = shot;
    expect(isImportRecord('screenshots', { ...noBlob, url: 'data:image/jpeg;base64,AA==' })).toBe(true);
  });

  it('rejects a screenshot with no image, and records with an id or bad sync fields', () => {
    const { blob: _blob, ...noBlob } = shot;
    expect(isImportRecord('screenshots', noBlob)).toBe(false);
    expect(isImportRecord('screenshots', { ...shot, id: 3 })).toBe(false);
    expect(isImportRecord('screenshots', { ...shot, syncStatus: 'done' })).toBe(false);
    expect(isImportRecord('screenshots', { ...shot, deleted: 'no' })).toBe(false);
  });

  it('requires a legacyKey on notes and screenshots but not on insights', () => {
    const { legacyKey: _key, ...note } = { ...sync, clientId: 'c', legacyKey: 'k', text: '', videoTimestamp: 0 };
    expect(isImportRecord('notes', note)).toBe(false);
    expect(isImportRecord('summaries', { ...sync, text: 'summary' })).toBe(true);
    expect(isImportRecord('keypoints', { ...sync, text: 4 })).toBe(false);
  });
});

describe('parseResponse', () => {
  it('parses success and error responses', () => {
    expect(parseResponse({ id: 1, ok: true, result: [1] })).toEqual({ id: 1, ok: true, result: [1] });
    expect(parseResponse({ id: 2, ok: true })).toEqual({ id: 2, ok: true, result: undefined });
    expect(parseResponse({ id: 3, ok: false, error: { name: 'QuotaExceededError', message: 'full' } })).toEqual({
      id: 3,
      ok: false,
      error: { name: 'QuotaExceededError', message: 'full' },
    });
  });

  it('rejects malformed responses', () => {
    expect(parseResponse({ type: FRAME_READY })).toBeNull();
    expect(parseResponse({ id: 1 })).toBeNull();
    expect(parseResponse({ id: 1, ok: false })).toBeNull();
    expect(parseResponse({ id: 1, ok: false, error: { name: 'E' } })).toBeNull();
  });
});

describe('toWireError', () => {
  it('keeps the name and message of errors and DOMException-like objects', () => {
    expect(toWireError(new TypeError('bad'))).toEqual({ name: 'TypeError', message: 'bad' });
    expect(toWireError({ name: 'QuotaExceededError', message: 'full' })).toEqual({ name: 'QuotaExceededError', message: 'full' });
  });

  it('stringifies anything else', () => {
    expect(toWireError('boom')).toEqual({ name: 'Error', message: 'boom' });
  });
});
