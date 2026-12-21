import type { ContentRef } from '@/core/storage/recordRules';
import { readSyncState } from '@/core/sync/state';
import type { OpenContentResult } from '@/core/sync/messages';
import { fetchContent, fetchImageUrl, getObject } from './api';
import {
  applyServerItems,
  getAccess,
  putAccess,
  removeMissingSynced,
  screenshotsWithoutImage,
  snapshotSyncedKeys,
  storeScreenshotImage,
} from './db';
import { exclusive } from './lock';

/**
 * The panel opened a content item. Record the visit (it drives eviction), then,
 * when the account syncs, fetch the content's current server state, merge it
 * by last-write-wins, and download screenshot images this device lacks.
 */

const IMAGE_CONCURRENCY = 3;

async function downloadImages(
  ref: ContentRef,
  known: Map<string, string>,
  expectedUserId?: string | null,
): Promise<boolean> {
  const queue = await screenshotsWithoutImage(ref);
  let stored = false;
  const worker = async () => {
    for (let shot = queue.shift(); shot; shot = queue.shift()) {
      try {
        const url = known.get(shot.clientId) ?? (await fetchImageUrl(shot.clientId, expectedUserId)).image_url;
        if (await storeScreenshotImage(shot.clientId, await getObject(url))) stored = true;
      } catch (error) {
        console.warn(`Clip Insights sync: could not download screenshot ${shot.clientId}`, error);
      }
    }
  };
  await Promise.all(Array.from({ length: IMAGE_CONCURRENCY }, worker));
  return stored;
}

export async function openContent(ref: ContentRef): Promise<OpenContentResult> {
  const now = Date.now();
  const [state, access] = await Promise.all([readSyncState(), getAccess(ref)]);
  // Never opened here, or evicted: the server may hold items this device lacks.
  const evicted = access?.evicted ?? true;
  await putAccess({ platform: ref.platform, contentId: ref.contentId, lastOpenedAt: now, evicted });
  if ((state.mode !== 'enabled' && state.mode !== 'read_only') || now < state.retryAt) return { changed: false };

  let changed = false;
  let imageUrls = new Map<string, string>();
  try {
    const syncedBeforeFetch = await snapshotSyncedKeys(ref);
    const { items } = await fetchContent(ref.platform, ref.contentId, state.owner);
    await exclusive(async () => {
      const applied = await applyServerItems(items, Date.now(), true);
      const removed = await removeMissingSynced(ref, items, syncedBeforeFetch);
      await putAccess({ platform: ref.platform, contentId: ref.contentId, lastOpenedAt: now, evicted: false });
      changed = applied.changed.size > 0 || removed;
      imageUrls = applied.imageUrls;
    });
  } catch (error) {
    console.warn('Clip Insights sync: could not refresh this video from the server', error);
  }
  if (await downloadImages(ref, imageUrls, state.owner)) changed = true;
  return { changed };
}
