import type { TimelineItem } from '@/core/types';

export function countOfType(items: TimelineItem[], type: TimelineItem['type']): number {
  return items.reduce((n, item) => (item.type === type ? n + 1 : n), 0);
}
