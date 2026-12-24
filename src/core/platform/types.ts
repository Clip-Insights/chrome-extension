export interface TranscriptSegment {
  start: number;
  duration: number;
  text: string;
}

export interface TranscriptResult {
  success: boolean;
  data: TranscriptSegment[] | null;
  error: string | null;
}

export interface VideoContext {
  contentId: string;
  contentUrl: string;
}

export interface PlatformAdapter {
  readonly id: string;

  matches(url: URL): boolean;

  isContentPage(): boolean;

  getVideoContext(): VideoContext;

  getTitle(): string;

  getVideoElement(): HTMLVideoElement | null;

  getInjectionTarget(): Element | null;

  getTranscript(ctx: VideoContext): Promise<TranscriptResult>;

  watchNavigation(onChange: () => void): () => void;
}
