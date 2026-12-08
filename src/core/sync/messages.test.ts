import { describe, expect, it } from 'vitest';
import { isAuthChanged, isOpenContent, isSyncKick, SYNC_AUTH_CHANGED, SYNC_KICK, SYNC_OPEN_CONTENT } from './messages';

describe('sync messages', () => {
  it('recognises its own message types only', () => {
    expect(isSyncKick({ type: SYNC_KICK })).toBe(true);
    expect(isAuthChanged({ type: SYNC_AUTH_CHANGED })).toBe(true);
    expect(isSyncKick({ type: SYNC_AUTH_CHANGED })).toBe(false);
    expect(isSyncKick(null)).toBe(false);
  });

  it('requires a platform and content id to open content', () => {
    expect(isOpenContent({ type: SYNC_OPEN_CONTENT, platform: 'youtube', contentId: 'v' })).toBe(true);
    expect(isOpenContent({ type: SYNC_OPEN_CONTENT, platform: 'youtube', contentId: '' })).toBe(false);
    expect(isOpenContent({ type: SYNC_OPEN_CONTENT, platform: 'youtube' })).toBe(false);
  });
});
