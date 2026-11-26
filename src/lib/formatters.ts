export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return 'Unknown size';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 100 || unitIndex === 0 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return '--:--';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatSavedDate(timestamp: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

export function getProxiedThumbnailUrl(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  return `/api/thumbnail?url=${encodeURIComponent(rawUrl)}`;
}

export async function fetchThumbnailAsDataUrl(rawUrl: string | null): Promise<string | null> {
  const proxied = getProxiedThumbnailUrl(rawUrl);
  if (!proxied) return null;
  try {
    const res = await fetch(proxied);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function captureVideoPosterFromBlob(blob: Blob): Promise<string | null> {
  if (!blob.type.startsWith('video/')) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute('src');
      video.load();
    };

    const timer = window.setTimeout(() => {
      cleanup();
      resolve(null);
    }, 5000);

    video.onloadeddata = () => {
      try {
        const seekTime = Number.isFinite(video.duration) && video.duration > 1.5 ? 1.2 : 0.1;
        video.currentTime = seekTime;
      } catch {
        window.clearTimeout(timer);
        cleanup();
        resolve(null);
      }
    };

    video.onseeked = () => {
      try {
        const width = Math.min(640, video.videoWidth || 640);
        const height = Math.round((width / (video.videoWidth || 16)) * (video.videoHeight || 9));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(video, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          window.clearTimeout(timer);
          cleanup();
          resolve(dataUrl);
          return;
        }
      } catch {
        // Ignore canvas errors
      }
      window.clearTimeout(timer);
      cleanup();
      resolve(null);
    };

    video.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      resolve(null);
    };

    video.src = objectUrl;
  });
}
