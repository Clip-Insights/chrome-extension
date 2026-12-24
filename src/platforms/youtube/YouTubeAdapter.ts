import type { PlatformAdapter, TranscriptResult, VideoContext } from '@/core/platform/types';
import { fetchYouTubeTranscript } from './transcript';

const INJECTION_SELECTOR = '#secondary-inner.style-scope.ytd-watch-flexy';
const INJECTION_FALLBACK_SELECTOR = '#related.style-scope.ytd-watch-flexy';
const TITLE_SELECTOR = 'h1.ytd-watch-metadata yt-formatted-string, h1.ytd-watch-metadata, #title h1';

export class YouTubeAdapter implements PlatformAdapter {
  readonly id = 'youtube';

  matches(url: URL): boolean {
    return url.hostname.endsWith('youtube.com');
  }

  isContentPage(): boolean {
    const url = new URL(window.location.href);
    return url.pathname === '/watch' && url.searchParams.has('v');
  }

  getVideoContext(): VideoContext {
    const videoId = new URL(window.location.href).searchParams.get('v') ?? '';
    const contentUrl = `https://www.youtube.com/watch?v=${videoId}`;
    return { contentId: contentUrl, contentUrl };
  }

  getTitle(): string {
    const fromDom = document.querySelector(TITLE_SELECTOR)?.textContent?.trim();
    return fromDom || document.title;
  }

  getVideoElement(): HTMLVideoElement | null {
    return document.querySelector('video');
  }

  getInjectionTarget(): Element | null {
    return document.querySelector(INJECTION_SELECTOR) ?? document.querySelector(INJECTION_FALLBACK_SELECTOR);
  }

  getTranscript(ctx: VideoContext): Promise<TranscriptResult> {
    return fetchYouTubeTranscript(ctx.contentUrl);
  }

  watchNavigation(onChange: () => void): () => void {
    let lastUrl = window.location.href;

    const check = () => {
      if (window.location.href === lastUrl) return;
      lastUrl = window.location.href;
      onChange();
    };

    const observer = new MutationObserver(check);
    observer.observe(document.body, { childList: true, subtree: true });
    const intervalId = window.setInterval(check, 1000);

    return () => {
      observer.disconnect();
      window.clearInterval(intervalId);
    };
  }
}
