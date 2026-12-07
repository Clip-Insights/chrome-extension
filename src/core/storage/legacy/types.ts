/**
 * Record shapes of `YouTubeNotesDatabase` (v3 to 4.0.x), kept only to migrate
 * them. Field names and types are frozen by
 * docs/adr/0001-indexeddb-schema-compatibility.md. Rows are typed loosely
 * (`unknown` fields) because they come from older versions and are validated
 * before they are copied.
 */

export const LEGACY_DB_NAME = 'YouTubeNotesDatabase';

export const LEGACY_STORE = {
  textNotes: 'textNotes',
  screenshots: 'screenshots',
  summaries: 'summaries',
  keypoints: 'keypoints',
} as const;

export type LegacyStoreName = (typeof LEGACY_STORE)[keyof typeof LEGACY_STORE];

export const ALL_LEGACY_STORES: readonly LegacyStoreName[] = [
  LEGACY_STORE.textNotes,
  LEGACY_STORE.screenshots,
  LEGACY_STORE.summaries,
  LEGACY_STORE.keypoints,
];

/** A row as stored: every store has an auto-increment `id`, `videoUrl` and `createdAt`. */
export interface LegacyRow {
  id: number;
  videoUrl?: unknown;
  createdAt?: unknown;
  text?: unknown;
  videoTimestamp?: unknown;
  /** Screenshots, 4.0.6: JPEG Blob and its size. */
  blob?: unknown;
  width?: unknown;
  height?: unknown;
  /** Screenshots, before 4.0.6: JPEG data URL. */
  url?: unknown;
}
