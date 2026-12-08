import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord, TimelineItem } from '@/core/types';
import { CLIP_STORE } from './clipDb';
import { callStorage } from './frameClient';
import { migrateLegacyData, type MigrationCounts } from './legacy/migration';
import type { ScreenshotInput } from './localStore';
import type { ContentRef } from './recordRules';
import { openContent } from '@/core/sync/messages';

export type { ScreenshotInput } from './localStore';

/**
 * Typed persistence API for notes, screenshots, summaries and key points, used
 * by the panel. Since 4.1.0 the data lives in `ClipInsightsDB` in the extension
 * origin and every call goes through the storage frame
 * (docs/adr/0002-extension-origin-storage-frame.md).
 */

let platformId: string | null = null;
let migration: Promise<MigrationCounts> = Promise.resolve({ copied: 0, skipped: 0, unusable: 0 });

/**
 * Called when the panel mounts: sets the platform that new records belong to
 * and copies anything left in the old youtube.com database. Returns the
 * migration, which rejects if it could not finish (old data then stays put).
 */
export function prepareStorage(platform: string): Promise<MigrationCounts> {
  platformId = platform;
  migration = migrateLegacyData(platform);
  return migration;
}

/** The migration started by the latest `prepareStorage`, for the panel to report. */
export function storageMigration(): Promise<MigrationCounts> {
  return migration;
}

function ref(contentId: string): ContentRef {
  if (!platformId) throw new Error('Storage used before prepareStorage()');
  return { platform: platformId, contentId };
}

/**
 * Reads and writes wait for the migration so the panel shows migrated items.
 * A failed migration is reported by the panel and does not block storage.
 */
async function afterMigration(): Promise<void> {
  await migration.catch(() => undefined);
}

// --- Notes ---------------------------------------------------------------

export async function saveNote(text: string, videoTimestamp: number, contentId: string): Promise<NoteRecord> {
  await afterMigration();
  return callStorage('saveNote', { ...ref(contentId), text, videoTimestamp: Number(videoTimestamp) });
}

export async function deleteNote(id: number): Promise<void> {
  await afterMigration();
  return callStorage('deleteNote', { id });
}

export async function updateNote(id: number, patch: Pick<NoteRecord, 'text'>): Promise<void> {
  await afterMigration();
  return callStorage('updateNote', { id, text: patch.text });
}

// --- Screenshots ---------------------------------------------------------

export async function saveScreenshot(
  { blob, width, height }: ScreenshotInput,
  videoTimestamp: number,
  contentId: string,
): Promise<ScreenshotRecord> {
  await afterMigration();
  return callStorage('saveScreenshot', { ...ref(contentId), blob, width, height, videoTimestamp: Number(videoTimestamp) });
}

export async function deleteScreenshotById(id: number): Promise<void> {
  await afterMigration();
  return callStorage('deleteScreenshot', { id });
}

// --- Summary / Key points ------------------------------------------------

export async function saveSummary(text: string, contentId: string): Promise<void> {
  await afterMigration();
  return callStorage('saveInsight', { ...ref(contentId), kind: CLIP_STORE.summaries, text });
}

export async function getSummary(contentId: string): Promise<SummaryRecord | null> {
  await afterMigration();
  return callStorage('getInsight', { ...ref(contentId), kind: CLIP_STORE.summaries });
}

export async function saveKeypoints(text: string, contentId: string): Promise<void> {
  await afterMigration();
  return callStorage('saveInsight', { ...ref(contentId), kind: CLIP_STORE.keypoints, text });
}

export async function getKeypoints(contentId: string): Promise<KeypointsRecord | null> {
  await afterMigration();
  return callStorage('getInsight', { ...ref(contentId), kind: CLIP_STORE.keypoints });
}

/** Delete the cached summary and key points for a content item (regenerate/clear). */
export async function deleteInsights(contentId: string): Promise<void> {
  await afterMigration();
  return callStorage('deleteInsights', ref(contentId));
}

// --- Aggregate views -----------------------------------------------------

/** Merged notes + screenshots for a content item, sorted by timestamp. */
export async function getTimeline(contentId: string): Promise<TimelineItem[]> {
  await afterMigration();
  return callStorage('getTimeline', ref(contentId));
}

/** Delete every record (notes, screenshots, summary, key points) for a content item. */
export async function deleteAllForContent(contentId: string): Promise<void> {
  await afterMigration();
  return callStorage('deleteAllForContent', ref(contentId));
}

// --- Sync ------------------------------------------------------------------

type ChangeListener = (contentId: string) => void;
const changeListeners = new Set<ChangeListener>();
const refreshing = new Map<string, Promise<boolean>>();

/** Be told when a server refresh changed a content item's records. Returns the unsubscribe. */
export function onRemoteChange(listener: ChangeListener): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/**
 * Ask the service worker to bring a content item up to date: record the visit,
 * merge the server's copy (paid plans) and download missing screenshot images.
 * Listeners hear about it when something changed. Never rejects.
 */
export function refreshFromServer(contentId: string): Promise<boolean> {
  const running = refreshing.get(contentId);
  if (running) return running;
  const run = (async () => {
    await afterMigration();
    const { platform } = ref(contentId);
    const { changed } = await openContent(platform, contentId);
    if (changed) changeListeners.forEach((listener) => listener(contentId));
    return changed;
  })()
    .catch((error: unknown) => {
      console.error('Clip Insights: could not refresh from the server', error);
      return false;
    })
    .finally(() => refreshing.delete(contentId));
  refreshing.set(contentId, run);
  return run;
}

// --- Retention -------------------------------------------------------------

/**
 * Ask the storage frame to purge expired local records, when the browser is
 * idle. The frame runs it at most once a day (ARCHITECTURE.md#notes-screenshots-and-storage),
 * so calling this on every panel mount is cheap.
 */
export function schedulePurge(): void {
  const run = () => {
    afterMigration()
      .then(() => callStorage('purgeIfDue', {}))
      .catch((error: unknown) => console.error('Clip Insights: retention purge failed', error));
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 10_000 });
  else setTimeout(run, 2_000);
}
