import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord, TimelineItem } from '@/core/types';
import { CLIP_STORE } from './clipDb';
import { callStorage } from './frameClient';
import { migrateLegacyData, type MigrationCounts } from './legacy/migration';
import type { ScreenshotInput } from './localStore';
import type { ContentRef } from './recordRules';
import { openContent } from '@/core/sync/messages';

let platformId: string | null = null;
let migration: Promise<MigrationCounts> = Promise.resolve({ copied: 0, skipped: 0, unusable: 0 });

export function prepareStorage(platform: string): Promise<MigrationCounts> {
  platformId = platform;
  migration = migrateLegacyData(platform);
  return migration;
}

export function storageMigration(): Promise<MigrationCounts> {
  return migration;
}

function ref(contentId: string): ContentRef {
  if (!platformId) throw new Error('Storage used before prepareStorage()');
  return { platform: platformId, contentId };
}

async function afterMigration(): Promise<void> {
  await migration.catch(() => undefined);
}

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

export async function deleteInsights(contentId: string): Promise<void> {
  await afterMigration();
  return callStorage('deleteInsights', ref(contentId));
}

export async function getTimeline(contentId: string): Promise<TimelineItem[]> {
  await afterMigration();
  return callStorage('getTimeline', ref(contentId));
}

export async function deleteAllForContent(contentId: string): Promise<void> {
  await afterMigration();
  return callStorage('deleteAllForContent', ref(contentId));
}

type ChangeListener = (contentId: string) => void;
const changeListeners = new Set<ChangeListener>();
const refreshing = new Map<string, Promise<boolean>>();

export function onRemoteChange(listener: ChangeListener): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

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

export function schedulePurge(): void {
  const run = () => {
    afterMigration()
      .then(() => callStorage('purgeIfDue', {}))
      .catch((error: unknown) => console.error('Clip Insights: retention purge failed', error));
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 10_000 });
  else setTimeout(run, 2_000);
}
