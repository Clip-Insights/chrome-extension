import { describe, expect, it } from 'vitest';
import { dataUrlToBlob, legacyKey, mapLegacyRow, type MapContext, TARGET_STORE } from './mapping';

const NOW = 1_800_000_000_000;
let n = 0;
const ctx: MapContext = { platform: 'youtube', now: NOW, newClientId: () => `uuid-${(n += 1)}` };
const URL_A = 'https://www.youtube.com/watch?v=a';

describe('legacyKey', () => {
  it('combines the old id and createdAt', () => {
    expect(legacyKey({ id: 7, createdAt: 123 })).toBe('7:123');
    expect(legacyKey({ id: 7 })).toBe('7:');
    expect(legacyKey({ id: 7, createdAt: 'x' })).toBe('7:');
  });
});

describe('mapLegacyRow', () => {
  it('maps a note with sync fields: fresh clientId, updatedAt = createdAt, local', () => {
    const record = mapLegacyRow('textNotes', { id: 3, videoUrl: URL_A, createdAt: 1000, text: 'hello', videoTimestamp: 12.5 }, ctx);
    expect(record).toEqual({
      platform: 'youtube',
      contentId: URL_A,
      createdAt: 1000,
      updatedAt: 1000,
      lastAccessedAt: 1000,
      syncStatus: 'local',
      deleted: false,
      clientId: expect.stringMatching(/^uuid-/),
      legacyKey: '3:1000',
      text: 'hello',
      videoTimestamp: 12.5,
    });
  });

  it('gives every copy its own clientId', () => {
    const a = mapLegacyRow('textNotes', { id: 1, videoUrl: URL_A, createdAt: 1, text: 'a' }, ctx);
    const b = mapLegacyRow('textNotes', { id: 2, videoUrl: URL_A, createdAt: 1, text: 'a' }, ctx);
    expect(a && 'clientId' in a && b && 'clientId' in b && a.clientId !== b.clientId).toBe(true);
  });

  it('uses now for a missing createdAt and 0 for a missing timestamp', () => {
    const record = mapLegacyRow('textNotes', { id: 1, videoUrl: URL_A, text: 'a' }, ctx);
    expect(record).toMatchObject({ createdAt: NOW, updatedAt: NOW, videoTimestamp: 0, legacyKey: '1:' });
  });

  it('skips rows without a content key or text', () => {
    expect(mapLegacyRow('textNotes', { id: 1, text: 'a', createdAt: 1 }, ctx)).toBeNull();
    expect(mapLegacyRow('textNotes', { id: 1, videoUrl: '', text: 'a', createdAt: 1 }, ctx)).toBeNull();
    expect(mapLegacyRow('textNotes', { id: 1, videoUrl: URL_A, createdAt: 1 }, ctx)).toBeNull();
    expect(mapLegacyRow('summaries', { id: 1, videoUrl: URL_A, createdAt: 1, text: 5 }, ctx)).toBeNull();
  });

  it('stores a converted screenshot as a Blob with its size and drops the data URL', () => {
    const blob = new Blob(['jpeg'], { type: 'image/jpeg' });
    const record = mapLegacyRow(
      'screenshots',
      { id: 4, videoUrl: URL_A, createdAt: 5, url: 'data:image/jpeg;base64,AA==', videoTimestamp: 3 },
      ctx,
      { blob, width: 320, height: 180 },
    );
    expect(record).toMatchObject({ blob, width: 320, height: 180, blobEvicted: false, videoTimestamp: 3, legacyKey: '4:5' });
    expect(record).not.toHaveProperty('url');
  });

  it("keeps a 4.0.6 screenshot's own size", () => {
    const blob = new Blob(['jpeg'], { type: 'image/jpeg' });
    const record = mapLegacyRow('screenshots', { id: 1, videoUrl: URL_A, createdAt: 5, blob, width: 640, height: 360 }, ctx, { blob });
    expect(record).toMatchObject({ blob, width: 640, height: 360 });
  });

  it('keeps the data URL when it could not be converted, without a size', () => {
    const record = mapLegacyRow('screenshots', { id: 1, videoUrl: URL_A, createdAt: 5, url: 'data:broken' }, ctx);
    expect(record).toMatchObject({ url: 'data:broken' });
    expect(record).not.toHaveProperty('blob');
    expect(record).not.toHaveProperty('width');
  });

  it('skips a screenshot with no image at all', () => {
    expect(mapLegacyRow('screenshots', { id: 1, videoUrl: URL_A, createdAt: 5 }, ctx)).toBeNull();
  });

  it('maps summaries and key points without clientId, and stringifies array key points', () => {
    const summary = mapLegacyRow('summaries', { id: 1, videoUrl: URL_A, createdAt: 9, text: 'sum' }, ctx);
    expect(summary).toMatchObject({ text: 'sum', updatedAt: 9, syncStatus: 'local' });
    expect(summary).not.toHaveProperty('clientId');
    const keypoints = mapLegacyRow('keypoints', { id: 2, videoUrl: URL_A, createdAt: 9, text: ['a', 'b'] }, ctx);
    expect(keypoints).toMatchObject({ text: '["a","b"]' });
  });

  it('targets the matching new store', () => {
    expect(TARGET_STORE).toEqual({ textNotes: 'notes', screenshots: 'screenshots', summaries: 'summaries', keypoints: 'keypoints' });
  });
});

describe('dataUrlToBlob', () => {
  it('decodes a base64 JPEG data URL', async () => {
    const blob = dataUrlToBlob('data:image/jpeg;base64,/9j/AA==');
    expect(blob?.type).toBe('image/jpeg');
    expect([...new Uint8Array(await blob!.arrayBuffer())]).toEqual([0xff, 0xd8, 0xff, 0x00]);
  });

  it('decodes a percent-encoded data URL', async () => {
    const blob = dataUrlToBlob('data:text/plain,hi%20there');
    expect(await blob?.text()).toBe('hi there');
  });

  it('returns null for invalid input', () => {
    expect(dataUrlToBlob('https://example.com/a.jpg')).toBeNull();
    expect(dataUrlToBlob('data:image/jpeg;base64,***')).toBeNull();
    expect(dataUrlToBlob('data:no-comma')).toBeNull();
  });
});
