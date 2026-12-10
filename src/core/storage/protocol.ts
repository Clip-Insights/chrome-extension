import type { NoteRecord, ScreenshotRecord, SummaryRecord, TimelineItem } from '@/core/types';
import { CLIP_STORE, type ClipStoreName, INSIGHT_STORES } from './clipDb';
import type { ImportRecord, ImportResult, ScreenshotInput } from './localStore';
import type { ContentRef } from './recordRules';
import type { RetentionCounts } from './retention';

/**
 * Message protocol between the panel (content script) and the storage frame
 * (docs/adr/0002-extension-origin-storage-frame.md). Pure: no Chrome or DOM APIs.
 *
 * Handshake:
 * 1. The content script loads the frame and posts `CONNECT` to its window,
 *    transferring one end of a `MessageChannel`.
 * 2. Its first message on that port is `HELLO` with the per-session nonce from
 *    the service worker. The frame checks it against its own copy and answers
 *    `READY`, or closes the port without a word.
 * 3. Requests and responses then travel on the port. Blobs pass by structured clone.
 */

/** `chrome.runtime` message asking the service worker for the session nonce. */
export const NONCE_REQUEST = 'clipinsights:storage-nonce';
export const FRAME_CONNECT = 'clipinsights:storage-connect';
export const FRAME_HELLO = 'clipinsights:storage-hello';
export const FRAME_READY = 'clipinsights:storage-ready';

/** Path of the storage frame page inside the extension. */
export const STORAGE_FRAME_PATH = 'src/storage-frame/index.html';

export type InsightKind = typeof CLIP_STORE.summaries | typeof CLIP_STORE.keypoints;

export interface StorageOps {
  getTimeline: { args: ContentRef; result: TimelineItem[] };
  saveNote: { args: ContentRef & { text: string; videoTimestamp: number }; result: NoteRecord };
  updateNote: { args: { id: number; text: string }; result: void };
  deleteNote: { args: { id: number }; result: void };
  saveScreenshot: { args: ContentRef & ScreenshotInput & { videoTimestamp: number }; result: ScreenshotRecord };
  deleteScreenshot: { args: { id: number }; result: void };
  deleteAllForContent: { args: ContentRef; result: void };
  saveInsight: { args: ContentRef & { kind: InsightKind; text: string }; result: void };
  getInsight: { args: ContentRef & { kind: InsightKind }; result: SummaryRecord | null };
  deleteInsights: { args: ContentRef; result: void };
  importRecords: { args: { store: ClipStoreName; records: ImportRecord[] }; result: ImportResult };
  purgeIfDue: { args: Record<string, never>; result: RetentionCounts | null };
}

export type StorageOp = keyof StorageOps;
export type OpArgs<K extends StorageOp> = StorageOps[K]['args'];
export type OpResult<K extends StorageOp> = StorageOps[K]['result'];

export interface StorageRequest<K extends StorageOp = StorageOp> {
  id: number;
  op: K;
  args: OpArgs<K>;
}

export interface WireError {
  name: string;
  message: string;
}

export type StorageResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: WireError };

// --- Validation --------------------------------------------------------------

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isNonEmptyString = (value: unknown): value is string => isString(value) && value.length > 0;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isId = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;
const isBlob = (value: unknown): value is Blob => typeof Blob !== 'undefined' && value instanceof Blob;
const isOptional = (value: unknown, check: (v: unknown) => boolean): boolean => value === undefined || check(value);

const isContentRef = (a: Fields): boolean => isNonEmptyString(a.platform) && isNonEmptyString(a.contentId);
const isInsightKind = (value: unknown): value is InsightKind => INSIGHT_STORES.includes(value as ClipStoreName);
const isStoreName = (value: unknown): value is ClipStoreName =>
  Object.values(CLIP_STORE).includes(value as ClipStoreName);

const SYNC_STATUSES = ['local', 'pending', 'synced', 'error'];

function hasSyncFields(r: Fields): boolean {
  return (
    isContentRef(r) &&
    isFiniteNumber(r.createdAt) &&
    isFiniteNumber(r.updatedAt) &&
    isFiniteNumber(r.lastAccessedAt) &&
    SYNC_STATUSES.includes(r.syncStatus as string) &&
    typeof r.deleted === 'boolean' &&
    isOptional(r.legacyKey, isString) &&
    r.id === undefined
  );
}

/** Whether `value` is a record that may be imported into `store`. */
export function isImportRecord(store: ClipStoreName, value: unknown): value is ImportRecord {
  if (!isObject(value) || !hasSyncFields(value)) return false;
  switch (store) {
    case CLIP_STORE.notes:
      return isNonEmptyString(value.clientId) && isNonEmptyString(value.legacyKey) && isString(value.text) && isFiniteNumber(value.videoTimestamp);
    case CLIP_STORE.screenshots:
      return (
        isNonEmptyString(value.clientId) &&
        isNonEmptyString(value.legacyKey) &&
        (isBlob(value.blob) || isNonEmptyString(value.url)) &&
        isOptional(value.width, isFiniteNumber) &&
        isOptional(value.height, isFiniteNumber) &&
        typeof value.blobEvicted === 'boolean' &&
        isFiniteNumber(value.videoTimestamp)
      );
    case CLIP_STORE.summaries:
    case CLIP_STORE.keypoints:
      return isString(value.text);
  }
}

const ARG_CHECKS: { [K in StorageOp]: (a: Fields) => boolean } = {
  getTimeline: isContentRef,
  saveNote: (a) => isContentRef(a) && isString(a.text) && isFiniteNumber(a.videoTimestamp),
  updateNote: (a) => isId(a.id) && isString(a.text),
  deleteNote: (a) => isId(a.id),
  saveScreenshot: (a) =>
    isContentRef(a) && isBlob(a.blob) && isFiniteNumber(a.width) && isFiniteNumber(a.height) && isFiniteNumber(a.videoTimestamp),
  deleteScreenshot: (a) => isId(a.id),
  deleteAllForContent: isContentRef,
  saveInsight: (a) => isContentRef(a) && isInsightKind(a.kind) && isString(a.text),
  getInsight: (a) => isContentRef(a) && isInsightKind(a.kind),
  deleteInsights: isContentRef,
  importRecords: (a) =>
    isStoreName(a.store) && Array.isArray(a.records) && a.records.every((r) => isImportRecord(a.store as ClipStoreName, r)),
  purgeIfDue: () => true,
};

const isStorageOp = (value: unknown): value is StorageOp => isString(value) && Object.prototype.hasOwnProperty.call(ARG_CHECKS, value);

/** Parse an incoming request, or null if it is malformed in any way. */
export function parseRequest(data: unknown): StorageRequest | null {
  if (!isObject(data) || !isId(data.id) || !isStorageOp(data.op) || !isObject(data.args)) return null;
  if (!ARG_CHECKS[data.op](data.args)) return null;
  return data as unknown as StorageRequest;
}

/** Parse an incoming response, or null if it is malformed. */
export function parseResponse(data: unknown): StorageResponse | null {
  if (!isObject(data) || !isId(data.id) || typeof data.ok !== 'boolean') return null;
  if (data.ok) return { id: data.id, ok: true, result: data.result };
  const error = data.error;
  if (!isObject(error) || !isString(error.name) || !isString(error.message)) return null;
  return { id: data.id, ok: false, error: { name: error.name, message: error.message } };
}

/** Errors cross the port as plain data; DOMException names (e.g. QuotaExceededError) are kept. */
export function toWireError(error: unknown): WireError {
  if (error instanceof Error || (isObject(error) && isString(error.name) && isString(error.message))) {
    return { name: (error as WireError).name, message: (error as WireError).message };
  }
  return { name: 'Error', message: String(error) };
}

// --- Handshake ---------------------------------------------------------------

export interface HelloMessage {
  type: typeof FRAME_HELLO;
  nonce: string;
}

/** Nonces are UUIDs; anything much shorter is not one of ours. */
const MIN_NONCE_LENGTH = 32;

export function isValidNonce(value: unknown): value is string {
  return isString(value) && value.length >= MIN_NONCE_LENGTH;
}

/**
 * Whether a port's first message proves it was opened by our content script.
 * Compares in constant time so a page cannot probe the nonce by timing.
 */
export function isAuthenticHello(data: unknown, expectedNonce: string): boolean {
  if (!isObject(data) || data.type !== FRAME_HELLO || !isValidNonce(data.nonce) || !isValidNonce(expectedNonce)) return false;
  const got = data.nonce;
  if (got.length !== expectedNonce.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i += 1) diff |= got.charCodeAt(i) ^ expectedNonce.charCodeAt(i);
  return diff === 0;
}

export function isConnectMessage(data: unknown): boolean {
  return isObject(data) && data.type === FRAME_CONNECT;
}

export function isReadyMessage(data: unknown): boolean {
  return isObject(data) && data.type === FRAME_READY;
}

export function isNonceRequest(data: unknown): boolean {
  return isObject(data) && data.type === NONCE_REQUEST;
}
