export interface QualityOption {
  id: string;
  label: string;
  resolution: string;
  height: number;
  ext: string;
  formatSelector: string;
  filesizeBytes: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  fps: number | null;
  strategy: 'ytdlp' | 'direct' | 'ffmpeg';
  directUrl?: string;
  targetHeight?: number;
  durationSeconds?: number | null;
}

export interface VideoInspectResult {
  kind?: 'video' | 'audio' | 'pdf';
  sourceUrl: string;
  title: string;
  author: string;
  platform: string;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  previewVideoUrl: string | null;
  qualities: QualityOption[];
}

export interface DownloadJobState {
  id: string;
  status: 'preparing' | 'downloading' | 'merging' | 'ready' | 'error' | 'cancelled';
  progress: number;
  downloadedBytes: number;
  totalBytes: number | null;
  speedText: string;
  etaText: string;
  filename: string;
  mimeType: string;
  fileSize: number | null;
  error: string | null;
}

export interface SavedVideoRecord {
  id: string;
  title: string;
  author: string;
  platform: string;
  sourceUrl: string;
  qualityLabel: string;
  resolution: string;
  height: number;
  format: string;
  mimeType: string;
  fileSize: number;
  durationSeconds: number | null;
  thumbnailDataUrl: string | null;
  blob: Blob;
  filename: string;
  downloadedAt: number;
}

export interface UserProfileRecord {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  totalDownloads: number;
}

export interface CloudDownloadMeta {
  id: string;
  uid: string;
  title: string;
  author: string;
  platform: string;
  sourceUrl: string;
  qualityLabel: string;
  resolution: string;
  format: string;
  fileSize: number;
  durationSeconds?: number;
  filename: string;
  downloadedAt: number;
}
