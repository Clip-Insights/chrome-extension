import { describe, expect, it } from 'vitest';
import { countOfType } from './timeline';
import type { SyncFields, TimelineItem } from './types';

const sync: SyncFields = {
  platform: 'youtube',
  contentId: 'vid',
  createdAt: 0,
  updatedAt: 0,
  syncStatus: 'local',
  deleted: false,
  lastAccessedAt: 0,
};

const note = (id: number): TimelineItem => ({
  type: 'note',
  data: { ...sync, id, clientId: `n${id}`, text: 'n', videoTimestamp: id },
});
const shot = (id: number): TimelineItem => ({
  type: 'screenshot',
  data: { ...sync, id, clientId: `s${id}`, url: 'data:', blobEvicted: false, videoTimestamp: id },
});

describe('countOfType', () => {
  it('is zero for an empty timeline', () => {
    expect(countOfType([], 'screenshot')).toBe(0);
    expect(countOfType([], 'note')).toBe(0);
  });

  it('counts only the requested type in a mixed timeline', () => {
    const items = [note(1), shot(2), shot(3), note(4), shot(5)];
    expect(countOfType(items, 'screenshot')).toBe(3);
    expect(countOfType(items, 'note')).toBe(2);
  });

  it('reflects deletions, unlike a separately stored counter', () => {
    const items = [shot(1), shot(2)];
    expect(countOfType(items.slice(1), 'screenshot')).toBe(1);
  });
});
