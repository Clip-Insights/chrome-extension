interface CapturedFrame {
  blob: Blob;
  time: number;
  width: number;
  height: number;
}

const MAX_DIMENSION = 1280;

export function captureFrame(video: HTMLVideoElement, quality = 0.6): Promise<CapturedFrame> {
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
