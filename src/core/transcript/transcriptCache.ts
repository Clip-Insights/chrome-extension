import type { PlatformAdapter, TranscriptResult, TranscriptSegment, VideoContext } from '@/core/platform/types';

const cache = new Map<string, TranscriptSegment[]>();

function isUsable(result: TranscriptResult): result is TranscriptResult & { data: TranscriptSegment[] } {
  return result.success && Array.isArray(result.data) && result.data.length > 0;
}

export async function getTranscript(adapter: PlatformAdapter, ctx: VideoContext): Promise<TranscriptResult> {
  const cached = cache.get(ctx.contentId);
  if (cached) return { success: true, data: cached, error: null };

  let result = await adapter.getTranscript(ctx);
  if (!isUsable(result)) {
    result = await adapter.getTranscript(ctx);
  }

  if (isUsable(result)) {
    cache.set(ctx.contentId, result.data);
    return result;
  }

  return {
    success: false,
    data: null,
    error: result.error ?? 'No transcript available',
  };
}

export function clearTranscriptCache(): void {
  cache.clear();
}
