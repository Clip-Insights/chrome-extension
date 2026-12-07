import { useEffect, useState } from 'react';
import type { ScreenshotRecord } from '@/core/types';
import { formatHMS } from '@/core/time';
import { CloseIcon } from '@/ui/icons';

/** Image source for a screenshot: an object URL for Blob records (revoked on
 * unmount), or the legacy data URL for records saved by older versions. */
function useScreenshotSrc(screenshot: ScreenshotRecord): string | undefined {
  const { blob, url } = screenshot;
  const [objectUrl, setObjectUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return;
    const next = URL.createObjectURL(blob);
    setObjectUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return blob ? objectUrl : url;
}

interface ScreenshotItemProps {
  screenshot: ScreenshotRecord;
  onDelete: (id: number) => Promise<void>;
  onSeek: (seconds: number) => void;
  /** Fired when the image finishes decoding (used to keep new items scrolled into view). */
  onImageLoad?: () => void;
}

export function ScreenshotItem({ screenshot, onDelete, onSeek, onImageLoad }: ScreenshotItemProps) {
  const src = useScreenshotSrc(screenshot);
  return (
    <div className="clipinsights__screenshot-note">
      <div className="clipinsights__note-actions">
        <button
          className="clipinsights__delete-btn"
          onClick={() => screenshot.id !== undefined && void onDelete(screenshot.id)}
        >
          <CloseIcon />
          <span className="clipinsights__btnTooltip">Delete</span>
        </button>
      </div>
      <img
        className="clipinsights__screenshot"
        src={src}
        // Known dimensions reserve the image's height before it decodes, so
        // off-screen images can lazy-load and the list doesn't jump.
        width={screenshot.width}
        height={screenshot.height}
        loading="lazy"
        decoding="async"
        alt="Captured frame"
        onLoad={onImageLoad}
      />
      <button
        className="clipinsights__timestamp"
        onClick={() => onSeek(screenshot.videoTimestamp)}
        aria-label="Jump video to this time"
      >
        {formatHMS(screenshot.videoTimestamp)}
      </button>
    </div>
  );
}
