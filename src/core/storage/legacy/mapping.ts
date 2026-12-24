import type { KeypointsRecord, NoteRecord, ScreenshotRecord, SummaryRecord } from '@/core/types';
import { CLIP_STORE, type ClipStoreName } from '../clipDb';
import type { ImportRecord } from '../localStore';
import { LEGACY_STORE, type LegacyRow, type LegacyStoreName } from './types';

export const TARGET_STORE: Record<LegacyStoreName, ClipStoreName> = {
  [LEGACY_STORE.textNotes]: CLIP_STORE.notes,
  [LEGACY_STORE.screenshots]: CLIP_STORE.screenshots,
  [LEGACY_STORE.summaries]: CLIP_STORE.summaries,
  [LEGACY_STORE.keypoints]: CLIP_STORE.keypoints,
};

export interface MapContext {
  platform: string;
  now: number;
  newClientId: () => string;
}

export interface MigratedImage {
  blob: Blob;
  width?: number;
  height?: number;
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isPositive = (value: unknown): value is number => isFiniteNumber(value) && value > 0;

export function legacyKey(row: LegacyRow): string {
  return `${row.id}:${isFiniteNumber(row.createdAt) ? row.createdAt : ''}`;
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match) return null;
  const [, mime, base64, payload] = match;
  const type = mime || 'text/plain';
  try {
    if (!base64) return new Blob([decodeURIComponent(payload)], { type });
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type });
  } catch {
    return null;
  }
}

export function mapLegacyRow(
  store: LegacyStoreName,
  row: LegacyRow,
  ctx: MapContext,
  image?: MigratedImage,
): ImportRecord | null {
  if (typeof row.videoUrl !== 'string' || row.videoUrl === '') return null;
  const createdAt = isFiniteNumber(row.createdAt) ? row.createdAt : ctx.now;
  const base = {
    platform: ctx.platform,
    contentId: row.videoUrl,
    createdAt,
    updatedAt: createdAt,
    syncStatus: 'local' as const,
    deleted: false,
    lastAccessedAt: createdAt,
  };
  const videoTimestamp = isFiniteNumber(row.videoTimestamp) ? row.videoTimestamp : 0;

  switch (store) {
    case LEGACY_STORE.textNotes: {
      if (typeof row.text !== 'string') return null;
      const note: Omit<NoteRecord, 'id'> = {
        ...base,
        clientId: ctx.newClientId(),
        legacyKey: legacyKey(row),
        text: row.text,
        videoTimestamp,
      };
      return note;
    }
    case LEGACY_STORE.screenshots: {
      const legacyUrl = typeof row.url === 'string' && row.url !== '' ? row.url : undefined;
      if (!image && !legacyUrl) return null;
      const width = isPositive(row.width) ? row.width : image?.width;
      const height = isPositive(row.height) ? row.height : image?.height;
      const shot: Omit<ScreenshotRecord, 'id'> = {
        ...base,
        clientId: ctx.newClientId(),
        legacyKey: legacyKey(row),
        ...(image ? { blob: image.blob } : { url: legacyUrl }),
        ...(isPositive(width) && isPositive(height) ? { width, height } : {}),
        blobEvicted: false,
        videoTimestamp,
      };
      return shot;
    }
    case LEGACY_STORE.summaries:
    case LEGACY_STORE.keypoints: {
      const text = typeof row.text === 'string' ? row.text : Array.isArray(row.text) ? JSON.stringify(row.text) : null;
      if (text === null) return null;
      const insight: Omit<SummaryRecord | KeypointsRecord, 'id'> = { ...base, text };
      return insight;
    }
  }
}
