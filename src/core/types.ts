/**
 * Domain record shapes. Field names (`videoUrl`, `videoTimestamp`) are preserved
 * from v3 so existing users' IndexedDB data keeps working after the upgrade
 * (ARCHITECTURE.md#notes-screenshots-and-storage). `videoUrl` holds the platform-neutral `contentId`.
 */

export interface NoteRecord {
  id?: number;
  text: string;
  videoTimestamp: number;
  videoUrl: string;
  createdAt: number;
}

export interface ScreenshotRecord {
  id?: number;
  /** Added in 4.0.6. JPEG of the captured frame. Stored as a Blob so reads return
   * a cheap on-disk handle instead of a large base64 string. Optional per
   * docs/adr/0001-indexeddb-schema-compatibility.md. */
  blob?: Blob;
  /** Legacy (pre-4.0.6) JPEG data URL. Only present on records saved by older
   * versions; read with `blob` taking precedence. */
  url?: string;
  /** Added in 4.0.6. Pixel size of the stored frame, so the panel can reserve
   * layout space before the image decodes. Absent on legacy records. */
  width?: number;
  height?: number;
  videoTimestamp: number;
  videoUrl: string;
  createdAt: number;
}

export interface SummaryRecord {
  id?: number;
  text: string;
  videoUrl: string;
  createdAt: number;
}

export interface KeypointsRecord {
  id?: number;
  /** Stored as a stringified list or array (normalized on read). */
  text: string;
  videoUrl: string;
  createdAt: number;
}

/** A note or screenshot, tagged for the chronological timeline view. */
export type TimelineItem =
  | { type: 'note'; data: NoteRecord }
  | { type: 'screenshot'; data: ScreenshotRecord };
