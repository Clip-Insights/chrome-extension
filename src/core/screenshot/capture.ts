export interface CapturedFrame {
  /** JPEG of the current frame. */
  blob: Blob;
  /** Playback position (seconds) at capture time. */
  time: number;
  width: number;
  height: number;
}

/** Longest-edge cap (px) for stored frames. Full 1080p/4K frames bloat IndexedDB
 * fast (a handful can exhaust the quota and silently block further writes); a
 * 1280px JPEG stays sharp on the panel and in the PDF at a fraction of the size. */
const MAX_DIMENSION = 1280;

/**
 * Capture the current frame of a video element as a JPEG Blob. Runs in the
 * content script's isolated world; YouTube media is same-origin (MSE blob URLs)
 * so the canvas is not tainted. (v3 routed this through the background SW
 * unnecessarily — see ARCHITECTURE.md#notes-screenshots-and-storage.)
 *
 * The frame is downscaled so its longest edge is at most `MAX_DIMENSION`, which
 * keeps stored screenshots small and bounds total storage growth. Encoding uses
 * the async `toBlob` so the JPEG encode does not stall the page's main thread,
 * and a Blob is ~25% smaller than the equivalent base64 data URL.
 */
export function captureFrame(video: HTMLVideoElement, quality = 0.6): Promise<CapturedFrame> {
  // Read the playback position before the async encode so it matches the frame.
  const time = video.currentTime;
  const { videoWidth, videoHeight } = video;
  const scale = Math.min(1, MAX_DIMENSION / Math.max(videoWidth, videoHeight || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(videoWidth * scale);
  canvas.height = Math.round(videoHeight * scale);
  canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve({ blob, time, width: canvas.width, height: canvas.height });
        else reject(new Error('Frame encoding failed'));
      },
      'image/jpeg',
      quality,
    );
  });
}
