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

export interface LegacyRow {
  id: number;
  videoUrl?: unknown;
  createdAt?: unknown;
  text?: unknown;
  videoTimestamp?: unknown;
  blob?: unknown;
  width?: unknown;
  height?: unknown;
  url?: unknown;
}
