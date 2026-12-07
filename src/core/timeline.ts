import type { TimelineItem } from '@/core/types';

/**
 * How many timeline items of one type exist. Per-video plan limits are checked
 * against the stored items themselves, so the count can never drift from what
 * the user actually has (e.g. after retention deletes old records).
 */
export function countOfType(items: TimelineItem[], type: TimelineItem['type']): number {
  return items.reduce((n, item) => (item.type === type ? n + 1 : n), 0);
}
