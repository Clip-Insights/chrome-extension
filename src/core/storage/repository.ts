import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord, TimelineItem } from '@/core/types';
import { CLIP_STORE } from './clipDb';
import { callStorage } from './frameClient';
import type { ScreenshotInput } from './localStore';
import type { ContentRef } from './recordRules';

export type { ScreenshotInput } from './localStore';

/**
 * Typed persistence API for notes, screenshots, summaries and key points, used
 * by the panel. Since 4.1.0 the data lives in `ClipInsightsDB` in the extension
 * origin and every call goes through the storage frame
 * (docs/adr/0002-extension-origin-storage-frame.md).
 */

let platformId: string | null = null;

/** Called when the panel mounts: sets the platform that new records belong to. */
export function prepareStorage(platform: string): Promise<void> {
  platformId = platform;
  return Promise.resolve();
}

function ref(contentId: string): ContentRef {
  if (!platformId) throw new Error('Storage used before prepareStorage()');
  return { platform: platformId, contentId };
}

/** Placeholder for the migration added next; keeps call sites stable. */
async function afterMigration(): Promise<void> {}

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
