import {
  deleteAllForContent,
  deleteInsights,
  deleteNote,
  deleteScreenshot,
  getInsight,
  getTimeline,
  importRecords,
  saveInsight,
  saveNote,
  saveScreenshot,
  updateNoteText,
} from '@/core/storage/localStore';
import type { OpArgs, OpResult, StorageOp } from '@/core/storage/protocol';
import { purgeIfDue } from '@/core/storage/retention';
import { kickSync } from '@/core/sync/messages';

type Handlers = { [K in StorageOp]: (args: OpArgs<K>) => Promise<OpResult<K>> };

/** Maps each protocol operation to the `ClipInsightsDB` call that serves it. */
export const handlers: Handlers = {
  getTimeline: (a) => getTimeline(a),
  saveNote: (a) => saveNote(a, a.text, a.videoTimestamp),
  updateNote: (a) => updateNoteText(a.id, a.text),
  deleteNote: (a) => deleteNote(a.id),
  saveScreenshot: (a) => saveScreenshot(a, a, a.videoTimestamp),
  deleteScreenshot: (a) => deleteScreenshot(a.id),
  deleteAllForContent: (a) => deleteAllForContent(a),
  saveInsight: (a) => saveInsight(a.kind, a, a.text),
  getInsight: (a) => getInsight(a.kind, a),
  deleteInsights: (a) => deleteInsights(a),
  importRecords: (a) => importRecords(a.store, a.records),
  purgeIfDue: () => purgeIfDue(),
};

/** Operations that change records: the worker may have something to upload afterwards. */
const WRITE_OPS: ReadonlySet<StorageOp> = new Set<StorageOp>([
  'saveNote',
  'updateNote',
  'deleteNote',
  'saveScreenshot',
  'deleteScreenshot',
  'deleteAllForContent',
  'saveInsight',
  'deleteInsights',
  'importRecords',
]);

export async function runRequest<K extends StorageOp>(op: K, args: OpArgs<K>): Promise<OpResult<K>> {
  const result = await (handlers[op] as (args: OpArgs<K>) => Promise<OpResult<K>>)(args);
  if (WRITE_OPS.has(op)) kickSync();
  return result;
}
