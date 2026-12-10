/**
 * Domain record shapes, as stored in `ClipInsightsDB` (the extension-origin
 * database added in 4.1.0, see docs/adr/0002-extension-origin-storage-frame.md).
 * Records written by older versions live in `YouTubeNotesDatabase` with their
 * own shapes (`core/storage/legacy/types.ts`) and are migrated on panel mount.
 */

/**
 * Where a record stands with the server. 4.1.0 writes only `local`; the sync
 * release adds the others. Retention only ever deletes `local` records.
 */
export type SyncStatus = 'local' | 'pending' | 'synced' | 'error';

/** Fields every record carries for server sync (docs: NOTES_SYNC.md, B1). */
export interface SyncFields {
  /** Platform adapter id, e.g. `'youtube'`. */
  platform: string;
  /** Platform content key; for YouTube the normalized watch URL. */
  contentId: string;
  /** Epoch ms of creation. Retention measures age from it. */
  createdAt: number;
  /** Epoch ms of the user's last change: the last-write-wins clock. */
  updatedAt: number;
  syncStatus: SyncStatus;
  /** Why the server rejected the item (`syncStatus === 'error'`). */
  syncError?: string;
  /** Local tombstone until the server acknowledges the delete. Readers skip it. */
  deleted: boolean;
  /** Epoch ms of the last time the item was opened; drives cache eviction. */
  lastAccessedAt: number;
  /** `<old id>:<createdAt>` of the `YouTubeNotesDatabase` row this was copied
   * from. Makes a repeated migration batch a no-op. Absent on new records. */
  legacyKey?: string;
}

export interface NoteRecord extends SyncFields {
  id?: number;
  /** Stable identity across devices (UUID). The local `id` is per browser. */
  clientId: string;
  text: string;
  videoTimestamp: number;
}

export interface ScreenshotRecord extends SyncFields {
  id?: number;
  clientId: string;
  /** JPEG of the captured frame. Absent when `blobEvicted`, or on a legacy
   * record whose data URL could not be converted. */
  blob?: Blob;
  /** Legacy (pre-4.0.6) JPEG data URL. Only kept when migration could not turn
   * it into a Blob; readers use `blob` first and fall back to it. */
  url?: string;
  /** Pixel size of the stored frame, so the panel can reserve layout space
   * before the image decodes. Absent on some legacy records. */
  width?: number;
  height?: number;
  /** The Blob was dropped from the local cache; the server holds the image. */
  blobEvicted: boolean;
  videoTimestamp: number;
}

export interface SummaryRecord extends SyncFields {
  id?: number;
  text: string;
}

export interface KeypointsRecord extends SyncFields {
  id?: number;
  /** Stored as a stringified list or array (normalized on read). */
  text: string;
}

/** A note or screenshot, tagged for the chronological timeline view. */
export type TimelineItem =
  | { type: 'note'; data: NoteRecord }
  | { type: 'screenshot'; data: ScreenshotRecord };
