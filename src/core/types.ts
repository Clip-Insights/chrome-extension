export type SyncStatus = 'local' | 'pending' | 'synced' | 'error';

export interface SyncFields {
  platform: string;
  contentId: string;
  createdAt: number;
  updatedAt: number;
  syncStatus: SyncStatus;
  syncError?: string;
  deleted: boolean;
  lastAccessedAt: number;
  legacyKey?: string;
}

export interface NoteRecord extends SyncFields {
  id?: number;
  clientId: string;
  text: string;
  videoTimestamp: number;
}

export interface ScreenshotRecord extends SyncFields {
  id?: number;
  clientId: string;
  blob?: Blob;
  url?: string;
  width?: number;
  height?: number;
  blobEvicted: boolean;
  videoTimestamp: number;
}

export interface SummaryRecord extends SyncFields {
  id?: number;
  text: string;
}

export interface KeypointsRecord extends SyncFields {
  id?: number;
  text: string;
}

export type TimelineItem =
  | { type: 'note'; data: NoteRecord }
  | { type: 'screenshot'; data: ScreenshotRecord };
