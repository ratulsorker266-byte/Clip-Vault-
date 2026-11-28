import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileText,
  Film,
  Folder,
  Globe,
  History,
  Image as ImageIcon,
  Layers,
  ListPlus,
  Loader2,
  Music,
  Play,
  Plus,
  QrCode,
  RotateCcw,
  Scissors,
  Search,
  Square,
  Subtitles,
  X,
} from 'lucide-react';
import {
  captureVideoPosterFromBlob,
  fetchThumbnailAsDataUrl,
  formatBytes,
  formatDuration,
  getProxiedThumbnailUrl,
} from '../lib/formatters';
import { saveVideoToGallery, triggerBrowserFileDownload } from '../lib/galleryDb';
import { COPY } from '../lib/i18n';
import type {
  BatchQueueItem,
  DownloadJobState,
  PlaylistEntry,
  QualityOption,
  RecentInspectItem,
  SavedVideoRecord,
  ScannedPageAsset,
  VideoInspectResult,
} from '../types/video';

interface DownloaderWorkspaceProps {
  onVideoSaved: (record: SavedVideoRecord) => void;
  onPlaySavedVideo: (record: SavedVideoRecord) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  externalInspectRequest?: { url: string; nonce: number } | null;
  authNotice?: string | null;
  authError?: string | null;
  onDismissAuthNotice?: () => void;
  onDismissAuthError?: () => void;
}

const SAMPLE_VIDEO_URL =
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4';

const RECENT_LINKS_STORAGE_KEY = 'clipvault_recent_links_v1';
const PRESET_FOLDERS = ['Work', 'Music', 'Tutorials', 'Clips'] as const;

const EASE_OUT_EXPO = [0.22, 1, 0.36, 1] as const;

function loadRecentLinks(): RecentInspectItem[] {
  try {
    const raw = localStorage.getItem(RECENT_LINKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentInspectItem[];
    return Array.isArray(parsed) ? parsed.slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveRecentLinks(items: RecentInspectItem[]): void {
  try {
    localStorage.setItem(RECENT_LINKS_STORAGE_KEY, JSON.stringify(items.slice(0, 6)));
  } catch {
    // Ignore storage quota errors
  }
}

function readBlobAsDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      resolve(typeof reader.result === 'string' ? reader.result : null);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

function parseTimeInput(raw: string): { seconds: number | null; valid: boolean } {
  const cleaned = raw.trim();
  if (!cleaned) return { seconds: null, valid: true };
  if (/^\d+$/.test(cleaned)) {
    const val = Number.parseInt(cleaned, 10);
    return Number.isFinite(val) && val >= 0 ? { seconds: val, valid: true } : { seconds: null, valid: false };
  }
  const parts = cleaned.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) {
    return { seconds: null, valid: false };
  }
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (parts.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return { seconds: null, valid: false };
    return { seconds: m * 60 + s, valid: true };
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return { seconds: null, valid: false };
  return { seconds: h * 3600 + m * 60 + s, valid: true };
}

function extractUrlsFromText(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s,]+/gi) || [];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const m of matches) {
    const clean = m.replace(/[)>\].,;]+$/, '');
    if (!seen.has(clean)) {
      seen.add(clean);
      unique.push(clean);
    }
  }
  return unique;
}

function looksLikePlaylistUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return /[?&]list=/i.test(trimmed) || /\/(?:playlist|sets)(?:\/|\?|$)/i.test(trimmed);
}

export function DownloaderWorkspace({
  onVideoSaved,
  onPlaySavedVideo,
  inputRef,
  externalInspectRequest,
  authNotice,
  authError,
  onDismissAuthNotice,
  onDismissAuthError,
}: DownloaderWorkspaceProps) {
  const t = COPY;

  const [urlInput, setUrlInput] = useState('');
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<VideoInspectResult | null>(null);
  const [selectedQualityId, setSelectedQualityId] = useState<string>('');
  const [autoSaveToDevice, setAutoSaveToDevice] = useState(true);
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);

  // Feature #2: Trim / Clip Cutter
  const [trimEnabled, setTrimEnabled] = useState(false);
  const [trimStartInput, setTrimStartInput] = useState('');
  const [trimEndInput, setTrimEndInput] = useState('');

  // Feature #4: Subtitle track selection
  const [selectedSubLang, setSelectedSubLang] = useState('');

  // Feature #3: Batch Queue & Playlist Support
  const [batchQueue, setBatchQueue] = useState<BatchQueueItem[]>([]);
  const [batchFormatPreset, setBatchFormatPreset] = useState<'best' | '1080' | '720' | 'mp3'>('1080');
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [isLoadingPlaylist, setIsLoadingPlaylist] = useState(false);
  const [showBatchDrawer, setShowBatchDrawer] = useState(false);
  const [batchDrawerText, setBatchDrawerText] = useState('');

  // Power Features: Webpage Scanner, Recent Links Quick-Recall, Default Download Folder, Custom Output Title
  const [isScanningPage, setIsScanningPage] = useState(false);
  const [scanPageResult, setScanPageResult] = useState<{
    pageTitle: string;
    assets: ScannedPageAsset[];
  } | null>(null);
  const [scanKindFilter, setScanKindFilter] = useState<'all' | 'video' | 'audio' | 'pdf'>('all');
  const [recentLinks, setRecentLinks] = useState<RecentInspectItem[]>(() => loadRecentLinks());
  const [targetFolder, setTargetFolder] = useState('');
  const [isCustomFolderMode, setIsCustomFolderMode] = useState(false);
  const [customOutputTitle, setCustomOutputTitle] = useState('');
  const [showQrCode, setShowQrCode] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const [activeJob, setActiveJob] = useState<DownloadJobState | null>(null);
  const [transferProgress, setTransferProgress] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [completedRecord, setCompletedRecord] = useState<SavedVideoRecord | null>(null);
  const [completedPdf, setCompletedPdf] = useState<{
    filename: string;
    fileSize: number;
  } | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const transferAbortRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const lastExternalNonceRef = useRef<number>(0);
  const batchStopRequestedRef = useRef(false);
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchQueueRef = useRef<BatchQueueItem[]>([]);

  useEffect(() => {
    batchQueueRef.current = batchQueue;
  }, [batchQueue]);

  const isDownloading =
    activeJob !== null &&
    activeJob.status !== 'ready' &&
    activeJob.status !== 'error' &&
    activeJob.status !== 'cancelled';

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
      if (transferAbortRef.current) transferAbortRef.current.abort();
      if (batchAbortRef.current) batchAbortRef.current.abort();
      batchStopRequestedRef.current = true;
    };
  }, []);

  const addUrlsToBatchQueue = (items: Array<{ url: string; title?: string }>) => {
    setBatchQueue((prev) => {
      const existingUrls = new Set(prev.map((q) => q.url));
      const additions: BatchQueueItem[] = [];
      for (const item of items) {
        const cleanUrl = item.url.trim();
        if (!cleanUrl || existingUrls.has(cleanUrl)) continue;
        existingUrls.add(cleanUrl);
        additions.push({
          id: crypto.randomUUID(),
          url: cleanUrl,
          title: item.title?.trim() || cleanUrl,
          status: 'queued',
          progress: 0,
        });
      }
      return additions.length > 0 ? [...prev, ...additions] : prev;
    });
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const trimmed = text.trim();
        const multiUrls = extractUrlsFromText(trimmed);
        if (multiUrls.length > 1) {
          addUrlsToBatchQueue(multiUrls.map((u) => ({ url: u })));
          setUrlInput(multiUrls[0]);
          setInspectError(null);
          return;
        }
        setUrlInput(trimmed);
        setInspectError(null);
      }
    } catch {
      inputRef.current?.focus();
    }
  };

  const inspectUrl = async (targetUrl: string) => {
    if (isDownloading) return;
    const multiUrls = extractUrlsFromText(targetUrl);
    if (multiUrls.length > 1) {
      addUrlsToBatchQueue(multiUrls.map((u) => ({ url: u })));
      setUrlInput('');
      setInspectError(null);
      return;
    }

    let normalized = targetUrl.trim();
    if (!normalized) {
      setInspectError(t.emptyUrlError);
      return;
    }

    if (!/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(normalized) && normalized.includes('.')) {
      normalized = `https://${normalized}`;
      setUrlInput(normalized);
    }

    setIsInspecting(true);
    setInspectError(null);
    setDownloadError(null);
    setStorageWarning(null);
    setCompletedRecord(null);
    setCompletedPdf(null);
    setThumbnailFailed(false);
    setPreviewFailed(false);
    setTrimEnabled(false);
    setTrimStartInput('');
    setTrimEndInput('');
    setCustomOutputTitle('');
    setShowQrCode(false);
    setQrDataUrl(null);

    try {
      const res = await fetch('/api/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: normalized }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not inspect this link.');
      }

      const result = data as VideoInspectResult;
      setInspectResult(result);
      setCustomOutputTitle(result.title || '');
      setSelectedSubLang(result.subtitles?.[0]?.lang || '');

      const preferred =
        result.qualities.find((q) => q.id === 'direct-pdf') ||
        result.qualities.find((q) => q.hasVideo && q.id === 'direct-original') ||
        result.qualities.find((q) => q.hasVideo && q.height === 720) ||
        result.qualities.find((q) => q.hasVideo && q.ext.toLowerCase() !== 'gif' && q.height <= 1080) ||
        result.qualities[0];
      setSelectedQualityId(preferred ? preferred.id : '');

      setRecentLinks((prev) => {
        const entry: RecentInspectItem = {
          url: result.sourceUrl,
          title: result.title,
          platform: result.platform,
        };
        const next = [entry, ...prev.filter((item) => item.url !== result.sourceUrl)].slice(0, 6);
        saveRecentLinks(next);
        return next;
      });
    } catch (err) {
      setInspectResult(null);
      setInspectError(err instanceof Error ? err.message : 'Unable to analyze this link.');
    } finally {
      setIsInspecting(false);
    }
  };

  const handleScanPage = async () => {
    if (isScanningPage || isInspecting || isDownloading) return;
    let normalized = urlInput.trim();
    if (!normalized) {
      setInspectError(t.emptyUrlError);
      return;
    }
    if (!/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(normalized) && normalized.includes('.')) {
      normalized = `https://${normalized}`;
      setUrlInput(normalized);
    }

    setIsScanningPage(true);
    setInspectError(null);
    setScanPageResult(null);
    setScanKindFilter('all');

    try {
      const res = await fetch('/api/scan-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: normalized }),
      });
      const data = (await res.json()) as {
        pageTitle?: string;
        assets?: ScannedPageAsset[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Could not scan this webpage.');
      }
      const assets = Array.isArray(data.assets) ? data.assets : [];
      if (assets.length === 0) {
        setInspectError('No downloadable videos, audio files, or PDFs were found on this page.');
      } else {
        setScanPageResult({
          pageTitle: data.pageTitle || normalized,
          assets,
        });
      }
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Unable to scan this webpage.');
    } finally {
      setIsScanningPage(false);
    }
  };

  useEffect(() => {
    if (!externalInspectRequest || externalInspectRequest.nonce === lastExternalNonceRef.current) {
      return;
    }
    lastExternalNonceRef.current = externalInspectRequest.nonce;
    setUrlInput(externalInspectRequest.url);
    void inspectUrl(externalInspectRequest.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalInspectRequest]);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void inspectUrl(urlInput);
  };

  const selectedQuality: QualityOption | undefined = inspectResult?.qualities.find(
    (q) => q.id === selectedQualityId,
  );

  const isPdfResult =
    inspectResult?.kind === 'pdf' || selectedQuality?.ext.toLowerCase() === 'pdf';

  const trimValidation = useMemo(() => {
    if (!trimEnabled || isPdfResult) {
      return { valid: true, trimStartSeconds: null as number | null, trimEndSeconds: null as number | null, error: null as string | null };
    }
    const startParsed = parseTimeInput(trimStartInput);
    const endParsed = parseTimeInput(trimEndInput);
    if (!startParsed.valid || !endParsed.valid) {
      return { valid: false, trimStartSeconds: null, trimEndSeconds: null, error: t.trimInvalidError };
    }
    const startSec = startParsed.seconds ?? 0;
    const endSec = endParsed.seconds;
    if (endSec !== null && endSec <= startSec) {
      return { valid: false, trimStartSeconds: null, trimEndSeconds: null, error: t.trimInvalidError };
    }
    if (
      inspectResult?.durationSeconds &&
      inspectResult.durationSeconds > 0 &&
      startSec >= inspectResult.durationSeconds
    ) {
      return { valid: false, trimStartSeconds: null, trimEndSeconds: null, error: t.trimInvalidError };
    }
    const hasTrim = startSec > 0 || endSec !== null;
    return {
      valid: true,
      trimStartSeconds: hasTrim ? startSec : null,
      trimEndSeconds: hasTrim ? endSec : null,
      error: null,
    };
  }, [trimEnabled, isPdfResult, trimStartInput, trimEndInput, inspectResult?.durationSeconds, t.trimInvalidError]);

  const handleLoadPlaylist = async () => {
    if (isLoadingPlaylist || isBatchRunning) return;
    let normalized = urlInput.trim();
    if (!normalized) return;
    if (!/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(normalized) && normalized.includes('.')) {
      normalized = `https://${normalized}`;
    }

    setIsLoadingPlaylist(true);
    setInspectError(null);
    try {
      const res = await fetch('/api/playlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: normalized }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not load playlist entries.');
      }
      const entries = Array.isArray(data.entries) ? (data.entries as PlaylistEntry[]) : [];
      addUrlsToBatchQueue(entries.map((e) => ({ url: e.url, title: e.title })));
    } catch (err) {
      setInspectError(err instanceof Error ? err.message : 'Unable to load playlist.');
    } finally {
      setIsLoadingPlaylist(false);
    }
  };

  const handleCancelDownload = async () => {
    if (pollTimerRef.current) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (transferAbortRef.current) {
      transferAbortRef.current.abort();
      transferAbortRef.current = null;
    }
    const jobId = activeJobIdRef.current;
    activeJobIdRef.current = null;
    setActiveJob(null);
    setTransferProgress(null);

    if (jobId) {
      try {
        await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
      } catch {
        // Ignore cancel errors
      }
    }
  };

  const downloadJobBlob = async (
    job: DownloadJobState,
    isPdfFile: boolean,
    signal: AbortSignal,
    onProgress: (pct: number) => void,
  ): Promise<Blob> => {
    const fileUrl = `/api/jobs/${encodeURIComponent(job.id)}/file`;
    const knownTotal = typeof job.fileSize === 'number' && job.fileSize > 0 ? job.fileSize : 0;
    const CHUNK_SIZE = 4 * 1024 * 1024;
    const chunks: BlobPart[] = [];

    if (knownTotal > CHUNK_SIZE) {
      let offset = 0;
      while (offset < knownTotal) {
        const end = Math.min(offset + CHUNK_SIZE - 1, knownTotal - 1);
        let chunkBuf: ArrayBuffer | null = null;
        let lastErr: Error | null = null;

        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const res = await fetch(fileUrl, {
              signal,
              headers: {
                Range: `bytes=${offset}-${end}`,
              },
            });

            if (!res.ok) {
              let errMsg = `HTTP ${res.status}`;
              try {
                const errJson = (await res.json()) as { error?: string };
                if (errJson.error) errMsg = errJson.error;
              } catch {
                // Ignore JSON parse error
              }
              throw new Error(errMsg);
            }

            chunkBuf = await res.arrayBuffer();
            break;
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') {
              throw err;
            }
            lastErr = err instanceof Error ? err : new Error('Chunk transfer failed');
            await new Promise((r) => setTimeout(r, 400));
          }
        }

        if (!chunkBuf) {
          throw lastErr || new Error('Could not retrieve downloaded file.');
        }

        chunks.push(chunkBuf);
        offset += chunkBuf.byteLength;
        onProgress(Math.min(100, Math.round((offset / knownTotal) * 100)));

        if (chunkBuf.byteLength === 0) break;
      }
    } else {
      const response = await fetch(fileUrl, { signal });

      if (!response.ok || !response.body) {
        let errMsg = `Could not retrieve downloaded file (HTTP ${response.status}).`;
        try {
          const errJson = (await response.json()) as { error?: string };
          if (errJson.error) errMsg = errJson.error;
        } catch {
          // Ignore JSON parse error
        }
        throw new Error(errMsg);
      }

      const totalHeader = response.headers.get('content-length');
      const totalBytes = totalHeader ? Number.parseInt(totalHeader, 10) : knownTotal;
      const reader = response.body.getReader();
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        if (totalBytes > 0) {
          onProgress(Math.min(100, Math.round((received / totalBytes) * 100)));
        }
      }
    }

    return new Blob(chunks, {
      type: job.mimeType || (isPdfFile ? 'application/pdf' : 'video/mp4'),
    });
  };

  const fetchCompletedFileAndSave = async (
    job: DownloadJobState,
    meta: VideoInspectResult,
    quality: QualityOption,
  ) => {
    const controller = new AbortController();
    transferAbortRef.current = controller;
    setTransferProgress(0);

    try {
      const isPdfFile = meta.kind === 'pdf' || quality.ext.toLowerCase() === 'pdf';
      const blob = await downloadJobBlob(job, isPdfFile, controller.signal, (pct) => {
        setTransferProgress(pct);
      });
      setTransferProgress(100);

      if (isPdfFile) {
        triggerBrowserFileDownload(blob, job.filename);
        setCompletedPdf({
          filename: job.filename,
          fileSize: blob.size,
        });
      } else {
        let thumbnailDataUrl = await fetchThumbnailAsDataUrl(meta.thumbnailUrl);
        if (!thumbnailDataUrl && blob.type.startsWith('video/')) {
          thumbnailDataUrl = await captureVideoPosterFromBlob(blob);
        } else if (
          !thumbnailDataUrl &&
          (blob.type === 'image/gif' || quality.ext.toLowerCase() === 'gif') &&
          blob.size <= 3_000_000
        ) {
          thumbnailDataUrl = await readBlobAsDataUrl(blob);
        }

        const cleanFolder = targetFolder.trim().slice(0, 40);
        const record: SavedVideoRecord = {
          id: crypto.randomUUID(),
          title: meta.title,
          author: meta.author,
          platform: meta.platform,
          sourceUrl: meta.sourceUrl,
          qualityLabel: quality.label,
          resolution: quality.resolution,
          height: quality.height,
          format: quality.ext.toUpperCase(),
          mimeType: blob.type || job.mimeType || 'video/mp4',
          fileSize: blob.size,
          durationSeconds: meta.durationSeconds,
          thumbnailDataUrl,
          blob,
          filename: job.filename,
          downloadedAt: Date.now(),
          ...(cleanFolder ? { folder: cleanFolder } : {}),
        };

        let savedToGallery = false;
        try {
          await saveVideoToGallery(record);
          onVideoSaved(record);
          setCompletedRecord(record);
          savedToGallery = true;
        } catch {
          setStorageWarning(
            'Browser gallery storage is full, so this file was saved to your device Downloads folder only.',
          );
        }

        if (autoSaveToDevice || !savedToGallery) {
          triggerBrowserFileDownload(blob, job.filename);
        }
      }

      void fetch(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' }).catch(() => {});

      setActiveJob(null);
      setTransferProgress(null);
      activeJobIdRef.current = null;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setDownloadError(err instanceof Error ? err.message : 'Failed to save downloaded file.');
      setActiveJob(null);
      setTransferProgress(null);
      activeJobIdRef.current = null;
    } finally {
      transferAbortRef.current = null;
    }
  };

  const handleStartDownload = async () => {
    if (!inspectResult || !selectedQuality || isDownloading || !trimValidation.valid) return;

    setDownloadError(null);
    setStorageWarning(null);
    setCompletedRecord(null);
    setCompletedPdf(null);
    setTransferProgress(null);

    const effectiveTitle = (customOutputTitle.trim() || inspectResult.title).slice(0, 200);
    const metaWithTitle: VideoInspectResult = {
      ...inspectResult,
      title: effectiveTitle,
    };

    try {
      const startRes = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: inspectResult.sourceUrl,
          formatSelector: selectedQuality.formatSelector,
          ext: selectedQuality.ext,
          title: effectiveTitle,
          strategy: selectedQuality.strategy,
          directUrl: selectedQuality.directUrl,
          targetHeight: selectedQuality.targetHeight,
          durationSeconds: selectedQuality.durationSeconds ?? inspectResult.durationSeconds,
          ...(trimValidation.trimStartSeconds !== null
            ? { trimStartSeconds: trimValidation.trimStartSeconds }
            : {}),
          ...(trimValidation.trimEndSeconds !== null
            ? { trimEndSeconds: trimValidation.trimEndSeconds }
            : {}),
        }),
      });

      const initialJob = await startRes.json();
      if (!startRes.ok) {
        throw new Error(initialJob.error || 'Could not start download.');
      }

      const jobState = initialJob as DownloadJobState;
      activeJobIdRef.current = jobState.id;
      setActiveJob(jobState);

      const poll = async () => {
        if (activeJobIdRef.current !== jobState.id) return;

        try {
          const statusRes = await fetch(`/api/jobs/${encodeURIComponent(jobState.id)}`);
          const latest = (await statusRes.json()) as DownloadJobState;

          if (!statusRes.ok) {
            throw new Error((latest as unknown as { error?: string }).error || 'Download status lost.');
          }

          if (activeJobIdRef.current !== jobState.id) return;
          setActiveJob(latest);

          if (latest.status === 'ready') {
            await fetchCompletedFileAndSave(latest, metaWithTitle, selectedQuality);
            return;
          }

          if (latest.status === 'error') {
            setDownloadError(latest.error || 'Download failed on the source server.');
            setActiveJob(null);
            activeJobIdRef.current = null;
            return;
          }

          if (latest.status === 'cancelled') {
            setActiveJob(null);
            activeJobIdRef.current = null;
            return;
          }

          pollTimerRef.current = window.setTimeout(poll, 450);
        } catch (err) {
          setDownloadError(err instanceof Error ? err.message : 'Lost connection while downloading.');
          setActiveJob(null);
          activeJobIdRef.current = null;
        }
      };

      pollTimerRef.current = window.setTimeout(poll, 350);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Could not start download.');
      setActiveJob(null);
      activeJobIdRef.current = null;
    }
  };

  const updateBatchItem = (id: string, patch: Partial<BatchQueueItem>) => {
    setBatchQueue((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const handleStopBatchQueue = () => {
    batchStopRequestedRef.current = true;
    if (batchAbortRef.current) {
      batchAbortRef.current.abort();
      batchAbortRef.current = null;
    }
    setIsBatchRunning(false);
  };

  const handleStartBatchQueue = async () => {
    if (isBatchRunning || isDownloading) return;
    const pendingIds = batchQueueRef.current
      .filter((item) => item.status === 'queued' || item.status === 'error')
      .map((item) => item.id);
    if (pendingIds.length === 0) return;

    batchStopRequestedRef.current = false;
    setIsBatchRunning(true);

    for (const itemId of pendingIds) {
      if (batchStopRequestedRef.current) break;
      const currentItem = batchQueueRef.current.find((q) => q.id === itemId);
      if (!currentItem) continue;

      const controller = new AbortController();
      batchAbortRef.current = controller;

      try {
        updateBatchItem(itemId, { status: 'inspecting', progress: 0, error: undefined });
        const inspectRes = await fetch('/api/inspect', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: currentItem.url }),
        });
        const inspectData = await inspectRes.json();
        if (!inspectRes.ok) {
          throw new Error(inspectData.error || 'Could not inspect this link.');
        }

        const meta = inspectData as VideoInspectResult;
        const videoQualities = meta.qualities.filter(
          (q) => q.hasVideo && q.ext.toLowerCase() !== 'gif',
        );
        const pdfQuality = meta.qualities.find((q) => q.id === 'direct-pdf');
        let chosen: QualityOption | undefined = pdfQuality;

        if (!chosen) {
          if (batchFormatPreset === 'mp3') {
            chosen =
              meta.qualities.find((q) => !q.hasVideo && q.ext.toLowerCase() === 'mp3') ||
              meta.qualities.find((q) => !q.hasVideo);
          } else if (batchFormatPreset === '720') {
            chosen =
              videoQualities.find((q) => q.height <= 720) ||
              videoQualities[videoQualities.length - 1];
          } else if (batchFormatPreset === '1080') {
            chosen = videoQualities.find((q) => q.height <= 1080) || videoQualities[0];
          } else {
            chosen = videoQualities[0];
          }
        }
        if (!chosen) {
          chosen = videoQualities[0] || meta.qualities[0];
        }

        if (!chosen) {
          throw new Error('No downloadable quality found.');
        }

        updateBatchItem(itemId, {
          title: meta.title || currentItem.title,
          resolution: chosen.resolution,
          status: 'downloading',
          progress: 5,
        });

        const jobRes = await fetch('/api/jobs', {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: meta.sourceUrl,
            formatSelector: chosen.formatSelector,
            ext: chosen.ext,
            title: meta.title,
            strategy: chosen.strategy,
            directUrl: chosen.directUrl,
            targetHeight: chosen.targetHeight,
            durationSeconds: chosen.durationSeconds ?? meta.durationSeconds,
          }),
        });
        const jobData = await jobRes.json();
        if (!jobRes.ok) {
          throw new Error(jobData.error || 'Failed to start download job.');
        }

        let job = jobData as DownloadJobState;
        while (job.status !== 'ready') {
          if (batchStopRequestedRef.current) {
            void fetch(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' }).catch(() => {});
            throw new DOMException('Stopped by user', 'AbortError');
          }
          if (job.status === 'error' || job.status === 'cancelled') {
            throw new Error(job.error || 'Download failed.');
          }
          updateBatchItem(itemId, { progress: Math.min(85, Math.round(job.progress * 0.85)) });
          await new Promise((r) => setTimeout(r, 500));
          const pollRes = await fetch(`/api/jobs/${encodeURIComponent(job.id)}`, {
            signal: controller.signal,
          });
          job = (await pollRes.json()) as DownloadJobState;
        }

        const isPdfItem = meta.kind === 'pdf' || chosen.ext.toLowerCase() === 'pdf';
        const blob = await downloadJobBlob(job, isPdfItem, controller.signal, (pct) => {
          updateBatchItem(itemId, { progress: 85 + Math.round(pct * 0.15) });
        });

        if (isPdfItem) {
          triggerBrowserFileDownload(blob, job.filename);
        } else {
          let thumbnailDataUrl = await fetchThumbnailAsDataUrl(meta.thumbnailUrl);
          if (!thumbnailDataUrl && blob.type.startsWith('video/')) {
            thumbnailDataUrl = await captureVideoPosterFromBlob(blob);
          } else if (
            !thumbnailDataUrl &&
            (blob.type === 'image/gif' || chosen.ext.toLowerCase() === 'gif') &&
            blob.size <= 3_000_000
          ) {
            thumbnailDataUrl = await readBlobAsDataUrl(blob);
          }

          const cleanFolder = targetFolder.trim().slice(0, 40);
          const record: SavedVideoRecord = {
            id: crypto.randomUUID(),
            title: meta.title,
            author: meta.author,
            platform: meta.platform,
            sourceUrl: meta.sourceUrl,
            qualityLabel: chosen.label,
            resolution: chosen.resolution,
            height: chosen.height,
            format: chosen.ext.toUpperCase(),
            mimeType: blob.type || job.mimeType || 'video/mp4',
            fileSize: blob.size,
            durationSeconds: meta.durationSeconds,
            thumbnailDataUrl,
            blob,
            filename: job.filename,
            downloadedAt: Date.now(),
            ...(cleanFolder ? { folder: cleanFolder } : {}),
          };

          let savedLocal = false;
          try {
            await saveVideoToGallery(record);
            onVideoSaved(record);
            savedLocal = true;
          } catch {
            savedLocal = false;
          }

          if (autoSaveToDevice || !savedLocal) {
            triggerBrowserFileDownload(blob, job.filename);
          }
        }

        void fetch(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' }).catch(() => {});
        updateBatchItem(itemId, { status: 'ready', progress: 100 });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          updateBatchItem(itemId, { status: 'queued', progress: 0 });
          break;
        }
        updateBatchItem(itemId, {
          status: 'error',
          error: err instanceof Error ? err.message : 'Download failed',
        });
      } finally {
        batchAbortRef.current = null;
      }
    }

    setIsBatchRunning(false);
  };

  const proxiedThumb = inspectResult ? getProxiedThumbnailUrl(inspectResult.thumbnailUrl) : null;
  const proxiedPreviewVideo = inspectResult?.previewVideoUrl
    ? `/api/preview?url=${encodeURIComponent(inspectResult.previewVideoUrl)}`
    : null;
  const showPlaylistHint = looksLikePlaylistUrl(urlInput);
  const activeSubtitleTrack =
    inspectResult?.subtitles?.find((s) => s.lang === selectedSubLang) || inspectResult?.subtitles?.[0];

  return (
    <section
      id="downloader"
      className="relative overflow-hidden border-b border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black transition-colors"
    >
      {/* Architectural grid + subtle violet top glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[460px] [mask-image:radial-gradient(ellipse_80%_65%_at_50%_0%,#000_25%,transparent_100%)] bg-[linear-gradient(to_right,rgba(9,9,11,0.035)_1px,transparent_1px),linear-gradient(to_bottom,rgba(9,9,11,0.035)_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,rgba(255,255,255,0.045)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,0.045)_1px,transparent_1px)] bg-[size:48px_48px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -top-16 h-[380px] bg-[radial-gradient(ellipse_62%_55%_at_50%_0%,rgba(124,58,237,0.08),transparent_72%)] dark:bg-[radial-gradient(ellipse_62%_55%_at_50%_0%,rgba(139,92,246,0.16),transparent_72%)]"
      />

      <div className="relative mx-auto max-w-[1140px] border-x border-zinc-200/80 dark:border-neutral-800/80 px-6 sm:px-10 pt-14 pb-16 sm:pt-20 sm:pb-24">
        <AnimatePresence>
          {authNotice && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
              role="status"
              className="mx-auto mb-8 max-w-3xl flex items-center justify-between gap-3 rounded-md border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/90 dark:bg-emerald-950/40 px-4 py-3 text-sm text-emerald-900 dark:text-emerald-200"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate">{authNotice}</span>
              </div>
              {onDismissAuthNotice && (
                <button
                  type="button"
                  onClick={onDismissAuthNotice}
                  aria-label="Dismiss message"
                  className="rounded-sm p-1 text-emerald-700/70 dark:text-emerald-300/70 hover:text-emerald-900 dark:hover:text-white shrink-0"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </motion.div>
          )}

          {authError && (
            <motion.div
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
              role="alert"
              className="mx-auto mb-8 max-w-3xl flex items-center justify-between gap-3 rounded-md border border-red-300 dark:border-red-900/70 bg-red-50/90 dark:bg-red-950/50 px-4 py-3 text-sm text-red-900 dark:text-red-200"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                <span>{authError}</span>
              </div>
              {onDismissAuthError && (
                <button
                  type="button"
                  onClick={onDismissAuthError}
                  aria-label="Dismiss error"
                  className="rounded-sm p-1 text-red-700/70 dark:text-red-300/70 hover:text-red-900 dark:hover:text-white shrink-0"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Focused Hero & Render-style Command Bar */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: EASE_OUT_EXPO }}
          className="mx-auto max-w-3xl text-center"
        >
          <h1 className="font-display text-4xl sm:text-[3.45rem] font-bold tracking-[-0.035em] text-zinc-950 dark:text-white leading-[1.06] [text-wrap:balance]">
            {t.heroTitle}
          </h1>
          <p className="mt-4 text-base sm:text-lg text-zinc-600 dark:text-neutral-400 leading-relaxed mx-auto max-w-xl">
            {t.heroSubtitle}
          </p>

          <form onSubmit={handleFormSubmit} className="mt-9 text-left">
            <div className="group relative overflow-hidden rounded-md border border-zinc-300 dark:border-neutral-800 bg-white dark:bg-[#060608] p-2 focus-within:border-violet-600 dark:focus-within:border-violet-500 transition-colors">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-violet-500/60 to-transparent opacity-0 group-focus-within:opacity-100 transition-opacity"
              />
              <div className="flex flex-col sm:flex-row items-stretch gap-2">
                <div className="relative flex flex-1 items-center">
                  <Search className="pointer-events-none ml-3 h-4 w-4 text-zinc-400 dark:text-neutral-500 group-focus-within:text-violet-600 dark:group-focus-within:text-violet-400 transition-colors shrink-0" />
                  <input
                    ref={inputRef}
                    type="text"
                    inputMode="url"
                    disabled={isDownloading}
                    value={urlInput}
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData('text') || '';
                      const multiUrls = extractUrlsFromText(pasted);
                      if (multiUrls.length > 1) {
                        e.preventDefault();
                        addUrlsToBatchQueue(multiUrls.map((u) => ({ url: u })));
                        setUrlInput(multiUrls[0]);
                        setInspectError(null);
                      }
                    }}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      if (inspectError) setInspectError(null);
                    }}
                    placeholder={t.urlPlaceholder}
                    aria-label="Video or PDF link URL"
                    className="w-full bg-transparent px-3 py-2.5 font-mono text-xs sm:text-sm text-zinc-950 dark:text-neutral-100 placeholder:font-sans placeholder:text-zinc-400 dark:placeholder:text-neutral-500 focus:outline-none disabled:opacity-60"
                  />
                  {urlInput && !isDownloading && (
                    <button
                      type="button"
                      onClick={() => {
                        setUrlInput('');
                        setInspectError(null);
                      }}
                      aria-label="Clear URL"
                      className="mr-1 rounded-sm p-1.5 text-zinc-400 hover:bg-zinc-100 dark:hover:bg-neutral-800 hover:text-zinc-700 dark:hover:text-neutral-200 transition-colors"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={handlePasteClipboard}
                    className="inline-flex items-center justify-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-3 py-2.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900 active:scale-[0.98] disabled:opacity-50 transition-all whitespace-nowrap shrink-0"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5 text-zinc-500 dark:text-neutral-400" />
                    <span>{t.pasteBtn}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isScanningPage || isInspecting || isDownloading}
                    onClick={handleScanPage}
                    className="inline-flex items-center justify-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-3 py-2.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900 active:scale-[0.98] disabled:opacity-50 transition-all whitespace-nowrap shrink-0"
                  >
                    {isScanningPage ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-600 dark:text-violet-400" />
                        <span>{t.scanningPageBtn}</span>
                      </>
                    ) : (
                      <>
                        <Globe className="h-3.5 w-3.5 text-zinc-500 dark:text-neutral-400" />
                        <span>{t.scanPageBtn}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={isDownloading}
                    onClick={() => setShowBatchDrawer((prev) => !prev)}
                    className={`inline-flex items-center justify-center gap-1.5 rounded-sm border px-3 py-2.5 text-xs font-medium active:scale-[0.98] disabled:opacity-50 transition-all whitespace-nowrap shrink-0 ${
                      showBatchDrawer
                        ? 'border-zinc-950 dark:border-white bg-zinc-950 dark:bg-white text-white dark:text-black'
                        : 'border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900'
                    }`}
                  >
                    <Layers className="h-3.5 w-3.5 opacity-80" />
                    <span>{t.batchPasteBtn}</span>
                  </button>
                  <button
                    type="submit"
                    disabled={isInspecting || isScanningPage || isDownloading}
                    className="inline-flex items-center justify-center gap-2 rounded-sm bg-zinc-950 dark:bg-white px-5 py-2.5 text-xs font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 active:scale-[0.985] disabled:opacity-60 transition-all whitespace-nowrap shrink-0"
                  >
                    {isInspecting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{t.analyzingBtn}</span>
                      </>
                    ) : (
                      <span>{t.analyzeBtn}</span>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {showBatchDrawer && (
              <div className="mt-3 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] p-3.5 text-left">
                <textarea
                  rows={4}
                  value={batchDrawerText}
                  onChange={(e) => setBatchDrawerText(e.target.value)}
                  placeholder={t.batchDrawerPlaceholder}
                  aria-label="Multi-link batch list"
                  className="w-full resize-y rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-black px-3 py-2 font-mono text-xs text-zinc-900 dark:text-neutral-100 placeholder:font-sans placeholder:text-zinc-400 dark:placeholder:text-neutral-500 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                />
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs text-zinc-500 dark:text-neutral-400 tabular-nums">
                    {extractUrlsFromText(batchDrawerText).length} valid link
                    {extractUrlsFromText(batchDrawerText).length === 1 ? '' : 's'} detected
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowBatchDrawer(false);
                        setBatchDrawerText('');
                      }}
                      className="rounded-sm border border-zinc-200 dark:border-neutral-800 px-3 py-1.5 text-xs font-medium text-zinc-600 dark:text-neutral-300 hover:text-zinc-950 dark:hover:text-white transition-colors"
                    >
                      {t.cancelBtn}
                    </button>
                    <button
                      type="button"
                      disabled={extractUrlsFromText(batchDrawerText).length === 0}
                      onClick={() => {
                        const urls = extractUrlsFromText(batchDrawerText);
                        if (urls.length > 0) {
                          addUrlsToBatchQueue(urls.map((u) => ({ url: u })));
                          setBatchDrawerText('');
                          setShowBatchDrawer(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-sm bg-zinc-950 dark:bg-white px-3.5 py-1.5 text-xs font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 disabled:opacity-40 transition-colors"
                    >
                      <ListPlus className="h-3.5 w-3.5" />
                      <span>{t.batchDrawerAddBtn}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showPlaylistHint && !isInspecting && !isDownloading && (
              <div className="mt-3 flex items-center justify-center">
                <button
                  type="button"
                  disabled={isLoadingPlaylist || isBatchRunning}
                  onClick={handleLoadPlaylist}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-3.5 py-1.5 text-xs font-medium text-violet-700 dark:text-violet-400 hover:bg-zinc-100 dark:hover:bg-neutral-900 disabled:opacity-50 transition-colors"
                >
                  {isLoadingPlaylist ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ListPlus className="h-3.5 w-3.5" />
                  )}
                  <span>{isLoadingPlaylist ? t.loadingPlaylistBtn : t.loadPlaylistBtn}</span>
                </button>
              </div>
            )}

            {!inspectResult && !isInspecting && !showPlaylistHint && (
              <div className="mt-4 flex flex-col items-center gap-2.5 text-xs text-zinc-500 dark:text-neutral-400">
                <div className="flex items-center justify-center gap-2">
                  <span>{t.trySample}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setUrlInput(SAMPLE_VIDEO_URL);
                      void inspectUrl(SAMPLE_VIDEO_URL);
                    }}
                    className="font-mono text-xs font-medium text-violet-700 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 hover:underline underline-offset-4 transition-colors"
                  >
                    Big Buck Bunny (720p)
                  </button>
                </div>

                {recentLinks.length > 0 && (
                  <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 max-w-2xl">
                    <span className="inline-flex items-center gap-1 text-zinc-400 dark:text-neutral-500">
                      <History className="h-3 w-3" />
                      <span>{t.recentLinksLabel}</span>
                    </span>
                    {recentLinks.map((item) => (
                      <button
                        key={item.url}
                        type="button"
                        onClick={() => {
                          setUrlInput(item.url);
                          void inspectUrl(item.url);
                        }}
                        title={item.url}
                        className="max-w-[190px] truncate text-zinc-700 dark:text-neutral-300 hover:text-violet-700 dark:hover:text-violet-400 hover:underline underline-offset-4 transition-colors"
                      >
                        {item.title}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        setRecentLinks([]);
                        saveRecentLinks([]);
                      }}
                      className="text-zinc-400 dark:text-neutral-500 hover:text-zinc-700 dark:hover:text-neutral-200 transition-colors"
                    >
                      {t.clearRecentBtn}
                    </button>
                  </div>
                )}
              </div>
            )}
          </form>
        </motion.div>

        {/* Error Alert */}
        <AnimatePresence>
          {inspectError && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
              role="alert"
              className="mx-auto mt-8 max-w-3xl flex items-start gap-3 rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 px-5 py-4 text-sm text-red-900 dark:text-red-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
              <div className="flex-1">{inspectError}</div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Scanned Webpage Media & PDF Assets */}
        {scanPageResult && scanPageResult.assets.length > 0 && (() => {
          const filteredAssets = scanPageResult.assets.filter((asset) =>
            scanKindFilter === 'all' ? true : asset.kind === scanKindFilter,
          );
          const counts = {
            all: scanPageResult.assets.length,
            video: scanPageResult.assets.filter((a) => a.kind === 'video').length,
            audio: scanPageResult.assets.filter((a) => a.kind === 'audio').length,
            pdf: scanPageResult.assets.filter((a) => a.kind === 'pdf').length,
          };

          return (
            <div className="mt-10 overflow-hidden rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 dark:border-neutral-800 px-5 py-3.5">
                <div className="min-w-0 flex items-center gap-2.5">
                  <Globe className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-white whitespace-nowrap">
                    {t.scannedAssetsTitle}
                  </h3>
                  <span className="font-mono text-xs text-zinc-500 dark:text-neutral-400 tabular-nums whitespace-nowrap">
                    · {filteredAssets.length}
                  </span>
                  <span className="hidden sm:inline truncate text-xs text-zinc-400 dark:text-neutral-500">
                    · {scanPageResult.pageTitle}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={filteredAssets.length === 0}
                    onClick={() =>
                      addUrlsToBatchQueue(
                        filteredAssets.map((a) => ({ url: a.url, title: a.title })),
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-sm bg-zinc-950 dark:bg-white px-3 py-1.5 text-xs font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                  >
                    <ListPlus className="h-3.5 w-3.5" />
                    <span>{t.queueAllBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setScanPageResult(null)}
                    aria-label="Close scanned page assets"
                    className="rounded-sm p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-200 dark:border-neutral-800 bg-zinc-50/70 dark:bg-black/60 px-5 py-2">
                {(['all', 'video', 'audio', 'pdf'] as const).map((kindKey) => {
                  const label =
                    kindKey === 'all'
                      ? 'All'
                      : kindKey === 'video'
                        ? 'Videos'
                        : kindKey === 'audio'
                          ? 'Audio'
                          : 'PDFs';
                  const active = scanKindFilter === kindKey;
                  return (
                    <button
                      key={kindKey}
                      type="button"
                      onClick={() => setScanKindFilter(kindKey)}
                      className={`rounded-sm px-2.5 py-1 text-xs font-medium tabular-nums transition-colors ${
                        active
                          ? 'bg-zinc-950 dark:bg-white text-white dark:text-black'
                          : 'text-zinc-600 dark:text-neutral-400 hover:bg-zinc-200/70 dark:hover:bg-neutral-800'
                      }`}
                    >
                      {label} ({counts[kindKey]})
                    </button>
                  );
                })}
              </div>

              <div className="divide-y divide-zinc-200 dark:divide-neutral-800 max-h-80 overflow-y-auto">
                {filteredAssets.length === 0 ? (
                  <div className="px-5 py-6 text-center text-xs text-zinc-500 dark:text-neutral-400">
                    No assets match this category.
                  </div>
                ) : (
                  filteredAssets.map((asset) => (
                    <div
                      key={asset.url}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-5 py-3 text-sm"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          {asset.kind === 'pdf' ? (
                            <FileText className="h-3.5 w-3.5 text-zinc-400 dark:text-neutral-500 shrink-0" />
                          ) : asset.kind === 'audio' ? (
                            <Music className="h-3.5 w-3.5 text-zinc-400 dark:text-neutral-500 shrink-0" />
                          ) : (
                            <Film className="h-3.5 w-3.5 text-zinc-400 dark:text-neutral-500 shrink-0" />
                          )}
                          <span className="truncate font-medium text-zinc-900 dark:text-neutral-100">
                            {asset.title}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-500 dark:text-neutral-400">
                          <span className="font-mono uppercase shrink-0">{asset.ext}</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate font-mono">{asset.url}</span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isInspecting || isDownloading}
                          onClick={() => {
                            setUrlInput(asset.url);
                            void inspectUrl(asset.url);
                          }}
                          className="rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          {t.inspectItemBtn}
                        </button>
                        <button
                          type="button"
                          onClick={() => addUrlsToBatchQueue([{ url: asset.url, title: asset.title }])}
                          className="inline-flex items-center gap-1 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-50 dark:hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Plus className="h-3 w-3" />
                          <span>Queue</span>
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })()}

        {/* Loading Skeleton */}
        <AnimatePresence mode="wait">
          {isInspecting && (
            <motion.div
              key="inspect-skeleton"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.25, ease: EASE_OUT_EXPO }}
              className="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-10 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] p-8"
            >
              <div className="lg:col-span-5">
                <div className="aspect-video w-full animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
                <div className="mt-5 h-5 w-4/5 animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
                <div className="mt-2.5 h-4 w-1/2 animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
              </div>
              <div className="lg:col-span-7 space-y-3">
                <div className="h-4 w-40 animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
                <div className="h-14 w-full animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
                <div className="h-14 w-full animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
                <div className="h-14 w-full animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
              </div>
            </motion.div>
          )}

          {/* Inspected Media or PDF & Render-style Tabular Quality Picker */}
          {!isInspecting && inspectResult && (
            <motion.div
              key={inspectResult.sourceUrl}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, ease: EASE_OUT_EXPO }}
              className="relative mt-12 overflow-hidden rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] p-6 sm:p-8"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-violet-500/60 to-transparent"
              />
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
                <div className="lg:col-span-5">
                  <div className="relative aspect-video w-full overflow-hidden rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-black">
                    {isPdfResult ? (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-zinc-50 via-white to-violet-50/50 dark:from-neutral-950 dark:via-black dark:to-violet-950/25 px-6 text-center">
                        <div className="flex h-12 w-12 items-center justify-center rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-violet-600 dark:text-violet-400">
                          <FileText className="h-6 w-6" />
                        </div>
                        <span className="mt-3 text-xs font-semibold tracking-wide text-zinc-700 dark:text-neutral-200">
                          {t.pdfPreviewLabel}
                        </span>
                        <span className="mt-1 font-mono text-xs text-zinc-500 dark:text-neutral-400 tabular-nums">
                          {inspectResult.author}
                          {selectedQuality?.filesizeBytes
                            ? ` · ${formatBytes(selectedQuality.filesizeBytes)}`
                            : ''}
                        </span>
                      </div>
                    ) : proxiedPreviewVideo && !previewFailed ? (
                      <video
                        src={proxiedPreviewVideo}
                        controls
                        muted
                        playsInline
                        preload="metadata"
                        poster={proxiedThumb && !thumbnailFailed ? proxiedThumb : undefined}
                        onError={() => setPreviewFailed(true)}
                        className="h-full w-full object-contain bg-black"
                      />
                    ) : proxiedThumb && !thumbnailFailed ? (
                      <img
                        src={proxiedThumb}
                        alt={inspectResult.title}
                        referrerPolicy="no-referrer"
                        onError={() => setThumbnailFailed(true)}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-neutral-950 px-6 text-center text-neutral-300">
                        <Film className="h-9 w-9 text-neutral-500" />
                        <span className="mt-2 text-xs font-medium text-neutral-400 line-clamp-1">
                          {inspectResult.platform}
                        </span>
                      </div>
                    )}

                    {!isPdfResult &&
                      (!proxiedPreviewVideo || previewFailed) &&
                      inspectResult.durationSeconds !== null && (
                        <div className="absolute right-2.5 bottom-2.5 rounded-sm bg-black/85 px-2 py-0.5 font-mono text-xs font-medium text-white tabular-nums">
                          {formatDuration(inspectResult.durationSeconds)}
                        </div>
                      )}
                  </div>

                  <h2 className="mt-5 font-display text-xl font-semibold text-zinc-950 dark:text-white leading-snug">
                    {inspectResult.title}
                  </h2>

                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-500 dark:text-neutral-400">
                    <span className="font-medium text-zinc-800 dark:text-neutral-200">
                      {inspectResult.platform}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{inspectResult.author}</span>
                    {inspectResult.durationSeconds !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-xs tabular-nums">
                          {formatDuration(inspectResult.durationSeconds)}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="lg:col-span-7">
                  <div className="flex items-center justify-between gap-4 pb-3">
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-neutral-100">
                      {t.selectQuality}
                    </h3>
                    <span className="font-mono text-xs text-zinc-500 dark:text-neutral-400 tabular-nums">
                      {inspectResult.qualities.length} {t.optionsCount}
                    </span>
                  </div>

                  <div className="divide-y divide-zinc-200 dark:divide-neutral-800 rounded-md border border-zinc-200 dark:border-neutral-800 overflow-hidden">
                    {inspectResult.qualities.map((quality) => {
                      const isSelected = quality.id === selectedQualityId;
                      const isPdfOption = quality.ext.toLowerCase() === 'pdf';
                      return (
                        <button
                          key={quality.id}
                          type="button"
                          disabled={isDownloading}
                          onClick={() => setSelectedQualityId(quality.id)}
                          className={`relative flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors duration-150 ${
                            isSelected
                              ? 'text-zinc-950 dark:text-white'
                              : 'bg-white dark:bg-[#08080A] text-zinc-700 dark:text-neutral-300 hover:bg-zinc-50 dark:hover:bg-neutral-900/70'
                          } disabled:opacity-60`}
                        >
                          {isSelected && (
                            <motion.span
                              layoutId="quality-active-bg"
                              transition={{ type: 'spring', stiffness: 460, damping: 38 }}
                              className="pointer-events-none absolute inset-0 bg-violet-50/90 dark:bg-violet-950/45 ring-1 ring-inset ring-violet-500/80 dark:ring-violet-600/80"
                            />
                          )}
                          <div className="relative z-10 flex items-center gap-3.5 min-w-0">
                            <span
                              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                                isSelected
                                  ? 'border-violet-600 bg-violet-600 dark:border-violet-500 dark:bg-violet-500'
                                  : 'border-zinc-300 dark:border-neutral-700 bg-white dark:bg-black'
                              }`}
                            >
                              {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                            </span>

                            <div className="flex items-center gap-2.5 min-w-0">
                              {isPdfOption ? (
                                <FileText
                                  className={`h-4 w-4 shrink-0 ${
                                    isSelected
                                      ? 'text-violet-600 dark:text-violet-400'
                                      : 'text-zinc-400 dark:text-neutral-500'
                                  }`}
                                />
                              ) : quality.hasVideo ? (
                                <Film
                                  className={`h-4 w-4 shrink-0 ${
                                    isSelected
                                      ? 'text-violet-600 dark:text-violet-400'
                                      : 'text-zinc-400 dark:text-neutral-500'
                                  }`}
                                />
                              ) : (
                                <Music
                                  className={`h-4 w-4 shrink-0 ${
                                    isSelected
                                      ? 'text-violet-600 dark:text-violet-400'
                                      : 'text-zinc-400 dark:text-neutral-500'
                                  }`}
                                />
                              )}
                              <div className="min-w-0">
                                <div className="text-sm font-semibold text-zinc-950 dark:text-neutral-100 truncate">
                                  {quality.label}
                                </div>
                                <div className="text-xs text-zinc-500 dark:text-neutral-400 flex items-center gap-1.5">
                                  <span className="font-mono uppercase">{quality.ext}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {isPdfOption
                                      ? 'Direct Document'
                                      : quality.hasVideo
                                        ? quality.hasAudio
                                          ? 'Video + Audio'
                                          : 'Video Stream'
                                        : 'Audio Track'}
                                  </span>
                                  {quality.fps && quality.fps >= 50 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-mono tabular-nums">{quality.fps} fps</span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="relative z-10 font-mono text-xs font-medium text-zinc-600 dark:text-neutral-300 tabular-nums whitespace-nowrap shrink-0">
                            {formatBytes(quality.filesizeBytes)}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Feature #4: Cover JPG, Subtitle SRT Saver & Phone QR Handoff */}
                  <div className="mt-4 border-t border-zinc-200 dark:border-neutral-800 pt-4">
                    <div className="flex flex-wrap items-center gap-2.5">
                      {!isPdfResult && inspectResult.thumbnailUrl && (
                        <a
                          href={`/api/thumbnail?url=${encodeURIComponent(inspectResult.thumbnailUrl)}&download=1&title=${encodeURIComponent(inspectResult.title)}`}
                          download
                          className="inline-flex items-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0"
                        >
                          <ImageIcon className="h-3.5 w-3.5 text-zinc-500 dark:text-neutral-400" />
                          <span>{t.saveCoverBtn}</span>
                        </a>
                      )}

                      {!isPdfResult &&
                        inspectResult.subtitles &&
                        inspectResult.subtitles.length > 0 &&
                        activeSubtitleTrack && (
                          <div className="inline-flex flex-wrap items-center gap-2">
                            <select
                              value={activeSubtitleTrack.lang}
                              onChange={(e) => setSelectedSubLang(e.target.value)}
                              aria-label="Subtitle language"
                              className="rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                            >
                              {inspectResult.subtitles.map((sub) => (
                                <option key={sub.lang} value={sub.lang}>
                                  {sub.label}
                                </option>
                              ))}
                            </select>
                            <a
                              href={`/api/subtitle?url=${encodeURIComponent(activeSubtitleTrack.url)}&title=${encodeURIComponent(inspectResult.title)}&lang=${encodeURIComponent(activeSubtitleTrack.lang)}`}
                              download
                              className="inline-flex items-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0"
                            >
                              <Subtitles className="h-3.5 w-3.5 text-zinc-500 dark:text-neutral-400" />
                              <span>{t.saveSubtitlesBtn}</span>
                            </a>
                          </div>
                        )}

                      <button
                        type="button"
                        onClick={async () => {
                          if (showQrCode) {
                            setShowQrCode(false);
                            return;
                          }
                          try {
                            const urlToEncode = selectedQuality?.directUrl || inspectResult.sourceUrl;
                            const dataUrl = await QRCode.toDataURL(urlToEncode, {
                              width: 176,
                              margin: 1,
                            });
                            setQrDataUrl(dataUrl);
                            setShowQrCode(true);
                          } catch {
                            // Ignore QR errors
                          }
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-sm border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          showQrCode
                            ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300'
                            : 'border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900'
                        }`}
                      >
                        <QrCode className="h-3.5 w-3.5 opacity-80" />
                        <span>{t.qrHandoffBtn}</span>
                      </button>
                    </div>

                    {showQrCode && qrDataUrl && (
                      <div className="mt-3 flex flex-col sm:flex-row sm:items-center gap-4 rounded-md border border-zinc-200 dark:border-neutral-800 bg-zinc-50/70 dark:bg-black p-3.5">
                        <img
                          src={qrDataUrl}
                          alt="Scan to open link on phone"
                          className="h-28 w-28 rounded-sm border border-zinc-200 bg-white p-1 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-zinc-900 dark:text-white">
                            Scan with your phone camera
                          </div>
                          <p className="mt-1 text-xs text-zinc-500 dark:text-neutral-400 break-all line-clamp-2 font-mono">
                            {selectedQuality?.directUrl || inspectResult.sourceUrl}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowQrCode(false)}
                          aria-label="Close QR handoff"
                          className="self-start rounded-sm p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="mt-5 flex flex-wrap items-center gap-2.5">
                    <span className="text-xs font-medium text-zinc-600 dark:text-neutral-400 whitespace-nowrap">
                      {t.outputTitleLabel}
                    </span>
                    <input
                      type="text"
                      maxLength={200}
                      disabled={isDownloading}
                      value={customOutputTitle}
                      onChange={(e) => setCustomOutputTitle(e.target.value)}
                      placeholder={inspectResult.title}
                      aria-label="Custom output title"
                      className="min-w-[200px] flex-1 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-3 py-1.5 text-xs font-medium text-zinc-900 dark:text-neutral-100 placeholder:text-zinc-400 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none disabled:opacity-50"
                    />
                  </div>

                  {isPdfResult ? (
                    <p className="mt-4 text-sm text-zinc-600 dark:text-neutral-400">
                      {t.pdfDirectNotice}
                    </p>
                  ) : (
                    <div className="mt-5 space-y-3">
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-2.5">
                        <label className="flex items-center gap-2.5 text-sm text-zinc-600 dark:text-neutral-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={autoSaveToDevice}
                            onChange={(e) => setAutoSaveToDevice(e.target.checked)}
                            className="h-4 w-4 rounded-sm border-zinc-300 dark:border-neutral-700 bg-white dark:bg-black text-violet-600 focus:ring-violet-600"
                          />
                          <span>{t.autoSaveLabel}</span>
                        </label>

                        {/* Feature #2: Trim / Clip Cutter toggle */}
                        <label className="flex items-center gap-2 text-sm text-zinc-600 dark:text-neutral-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            disabled={isDownloading}
                            checked={trimEnabled}
                            onChange={(e) => setTrimEnabled(e.target.checked)}
                            className="h-4 w-4 rounded-sm border-zinc-300 dark:border-neutral-700 bg-white dark:bg-black text-violet-600 focus:ring-violet-600"
                          />
                          <Scissors className="h-3.5 w-3.5 text-zinc-500 dark:text-neutral-400" />
                          <span>{t.trimToggleLabel}</span>
                        </label>

                        {/* Default Gallery Folder selector */}
                        <div className="inline-flex items-center gap-2">
                          <Folder className="h-3.5 w-3.5 text-zinc-500 dark:text-neutral-400 shrink-0" />
                          <span className="text-xs font-medium text-zinc-600 dark:text-neutral-400 whitespace-nowrap">
                            {t.saveToFolderLabel}
                          </span>
                          {!isCustomFolderMode ? (
                            <select
                              disabled={isDownloading}
                              value={
                                targetFolder && !(PRESET_FOLDERS as readonly string[]).includes(targetFolder)
                                  ? '__custom__'
                                  : targetFolder
                              }
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === '__custom__') {
                                  setIsCustomFolderMode(true);
                                } else {
                                  setTargetFolder(val);
                                }
                              }}
                              aria-label="Target gallery folder"
                              className="rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2 py-1 text-xs font-medium text-zinc-700 dark:text-neutral-200 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                            >
                              <option value="">{t.noFolderOption}</option>
                              {PRESET_FOLDERS.map((folderName) => (
                                <option key={folderName} value={folderName}>
                                  {folderName}
                                </option>
                              ))}
                              {targetFolder &&
                                !(PRESET_FOLDERS as readonly string[]).includes(targetFolder) && (
                                  <option value="__custom__">{targetFolder}</option>
                                )}
                              <option value="__custom__">+ Custom...</option>
                            </select>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="text"
                                maxLength={40}
                                value={targetFolder}
                                onChange={(e) => setTargetFolder(e.target.value)}
                                placeholder={t.customFolderPlaceholder}
                                aria-label="Custom folder name"
                                className="w-28 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2 py-1 text-xs text-zinc-900 dark:text-neutral-100 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => setIsCustomFolderMode(false)}
                                className="rounded-sm border border-zinc-200 dark:border-neutral-800 px-2 py-1 text-xs font-medium text-zinc-600 dark:text-neutral-300 hover:text-zinc-950 dark:hover:text-white"
                              >
                                OK
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {trimEnabled && (
                        <div className="rounded-md border border-zinc-200 dark:border-neutral-800 bg-zinc-50/70 dark:bg-black px-4 py-3">
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-zinc-600 dark:text-neutral-400">
                                {t.trimStartLabel}
                              </span>
                              <input
                                type="text"
                                disabled={isDownloading}
                                value={trimStartInput}
                                onChange={(e) => setTrimStartInput(e.target.value)}
                                placeholder="0:00"
                                aria-label="Trim start time"
                                className="w-24 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] px-2.5 py-1 font-mono text-xs text-zinc-950 dark:text-neutral-100 tabular-nums focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                              />
                            </div>
                            <span className="text-xs text-zinc-400" aria-hidden="true">
                              –
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-zinc-600 dark:text-neutral-400">
                                {t.trimEndLabel}
                              </span>
                              <input
                                type="text"
                                disabled={isDownloading}
                                value={trimEndInput}
                                onChange={(e) => setTrimEndInput(e.target.value)}
                                placeholder={
                                  inspectResult.durationSeconds
                                    ? formatDuration(inspectResult.durationSeconds)
                                    : '0:30'
                                }
                                aria-label="Trim end time"
                                className="w-24 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] px-2.5 py-1 font-mono text-xs text-zinc-950 dark:text-neutral-100 tabular-nums focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                              />
                            </div>
                            <span className="text-[11px] font-mono text-zinc-400 dark:text-neutral-500">
                              MM:SS
                            </span>
                            {trimValidation.valid &&
                              (trimValidation.trimStartSeconds !== null ||
                                trimValidation.trimEndSeconds !== null) && (
                                <span className="font-mono text-xs font-medium text-violet-700 dark:text-violet-400 tabular-nums">
                                  ·{' '}
                                  {trimValidation.trimEndSeconds !== null
                                    ? `Clip ${formatDuration(
                                        Math.max(
                                          1,
                                          trimValidation.trimEndSeconds -
                                            (trimValidation.trimStartSeconds ?? 0),
                                        ),
                                      )}`
                                    : inspectResult.durationSeconds
                                      ? `Clip ${formatDuration(
                                          Math.max(
                                            1,
                                            inspectResult.durationSeconds -
                                              (trimValidation.trimStartSeconds ?? 0),
                                          ),
                                        )}`
                                      : `From ${formatDuration(trimValidation.trimStartSeconds ?? 0)}`}
                                </span>
                              )}
                          </div>
                          {trimValidation.error && (
                            <p className="mt-2 text-xs text-red-600 dark:text-red-400">
                              {trimValidation.error}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {isDownloading && activeJob && (
                    <div className="mt-6 rounded-md border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-black p-4">
                      <div className="flex items-center justify-between gap-4 text-sm">
                        <span className="font-medium text-zinc-900 dark:text-neutral-100">
                          {transferProgress !== null
                            ? isPdfResult
                              ? t.statusSavingDevice
                              : t.statusSavingGallery
                            : activeJob.status === 'merging'
                              ? t.statusFinalizing
                              : activeJob.status === 'preparing'
                                ? t.statusConnecting
                                : t.statusDownloading}
                        </span>
                        <span className="font-mono text-xs font-semibold text-violet-700 dark:text-violet-400 tabular-nums">
                          {transferProgress !== null ? transferProgress : activeJob.progress}%
                        </span>
                      </div>

                      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-neutral-800">
                        <motion.div
                          className="h-full rounded-full bg-violet-600 dark:bg-violet-500"
                          animate={{
                            width: `${transferProgress !== null ? transferProgress : Math.max(4, activeJob.progress)}%`,
                          }}
                          transition={{ duration: 0.25, ease: 'easeOut' }}
                        />
                      </div>

                      <div className="mt-3 flex items-center justify-between text-xs text-zinc-500 dark:text-neutral-400">
                        <span className="font-mono tabular-nums">
                          {activeJob.speedText || t.statusProcessing}
                          {activeJob.etaText ? ` · ETA ${activeJob.etaText}` : ''}
                        </span>
                        <button
                          type="button"
                          onClick={handleCancelDownload}
                          className="font-medium text-zinc-600 dark:text-neutral-300 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                        >
                          {t.cancelBtn}
                        </button>
                      </div>
                    </div>
                  )}

                  {downloadError && (
                    <div
                      role="alert"
                      className="mt-5 flex items-start gap-2.5 rounded-md border border-red-300 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-800 dark:text-red-200"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                      <span>{downloadError}</span>
                    </div>
                  )}

                  {storageWarning && (
                    <div
                      role="status"
                      className="mt-5 flex items-start gap-2.5 rounded-md border border-amber-300 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>{storageWarning}</span>
                    </div>
                  )}

                  {completedPdf && !isDownloading && (
                    <div className="mt-5 flex items-center gap-2.5 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3.5 text-sm text-emerald-900 dark:text-emerald-200">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>
                        {t.pdfDownloadedPrefix} <strong>{completedPdf.filename}</strong> (
                        {formatBytes(completedPdf.fileSize)}) {t.pdfDownloadedSuffix}
                      </span>
                    </div>
                  )}

                  {completedRecord && !isDownloading && (
                    <div className="mt-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3.5">
                      <div className="flex items-center gap-2.5 text-sm text-emerald-900 dark:text-emerald-200">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span>
                          {t.savedConfirmPrefix} <strong>{completedRecord.qualityLabel}</strong> (
                          {formatBytes(completedRecord.fileSize)}) {t.savedConfirmSuffix}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => triggerBrowserFileDownload(completedRecord.blob, completedRecord.filename)}
                          className="inline-flex items-center gap-1.5 rounded-sm border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-black px-3 py-1.5 text-xs font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/70 dark:hover:bg-emerald-950 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{t.saveToDevice}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onPlaySavedVideo(completedRecord)}
                          className="inline-flex items-center gap-1.5 rounded-sm bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Play className="h-3.5 w-3.5" />
                          <span>{t.playNow}</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {!isDownloading && (
                    <div className="mt-6 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={!selectedQuality || !trimValidation.valid || isBatchRunning}
                        onClick={handleStartDownload}
                        className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-md bg-zinc-950 dark:bg-white px-6 py-3 text-sm font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 active:scale-[0.985] disabled:opacity-50 transition-all whitespace-nowrap shrink-0"
                      >
                        <Download className="h-4 w-4" />
                        <span>
                          {t.downloadBtnPrefix}{' '}
                          {selectedQuality
                            ? isPdfResult
                              ? 'PDF'
                              : `${selectedQuality.resolution} (${selectedQuality.ext.toUpperCase()})`
                            : ''}
                        </span>
                      </button>

                      {!isPdfResult && (
                        <button
                          type="button"
                          onClick={() =>
                            addUrlsToBatchQueue([
                              {
                                url: inspectResult.sourceUrl,
                                title: customOutputTitle.trim() || inspectResult.title,
                              },
                            ])
                          }
                          className="inline-flex w-full sm:w-auto items-center justify-center gap-1.5 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-3 text-xs font-semibold text-zinc-700 dark:text-neutral-200 hover:bg-zinc-50 dark:hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>{t.addToQueueBtn}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Feature #3: Batch Queue Panel */}
        {batchQueue.length > 0 && (
          <div className="mt-10 overflow-hidden rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 dark:border-neutral-800 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-white">
                  {t.batchQueueTitle}
                </h3>
                <span className="font-mono text-xs text-zinc-500 dark:text-neutral-400 tabular-nums">
                  {batchQueue.filter((q) => q.status === 'ready').length}/{batchQueue.length}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  disabled={isBatchRunning}
                  value={batchFormatPreset}
                  onChange={(e) =>
                    setBatchFormatPreset(e.target.value as 'best' | '1080' | '720' | 'mp3')
                  }
                  aria-label="Batch download format"
                  className="rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 disabled:opacity-50 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                >
                  <option value="best">{t.batchPresetBest}</option>
                  <option value="1080">{t.batchPreset1080}</option>
                  <option value="720">{t.batchPreset720}</option>
                  <option value="mp3">{t.batchPresetAudio}</option>
                </select>
                {isBatchRunning ? (
                  <button
                    type="button"
                    onClick={handleStopBatchQueue}
                    className="inline-flex items-center gap-1.5 rounded-sm border border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-3 py-1.5 text-xs font-semibold text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/70 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>{t.stopQueueBtn}</span>
                  </button>
                ) : (
                  <>
                    {batchQueue.some((q) => q.status === 'error') && (
                      <button
                        type="button"
                        disabled={isDownloading}
                        onClick={() => {
                          const resetList = batchQueueRef.current.map((item) =>
                            item.status === 'error'
                              ? { ...item, status: 'queued' as const, progress: 0, error: undefined }
                              : item,
                          );
                          batchQueueRef.current = resetList;
                          setBatchQueue(resetList);
                          void handleStartBatchQueue();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-sm border border-amber-300 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/40 px-3 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-950/70 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>{t.retryFailedBtn}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        isDownloading ||
                        batchQueue.every((q) => q.status === 'ready')
                      }
                      onClick={handleStartBatchQueue}
                      className="inline-flex items-center gap-1.5 rounded-sm bg-zinc-950 dark:bg-white px-3.5 py-1.5 text-xs font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{t.startQueueBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBatchQueue([])}
                      className="rounded-sm border border-zinc-200 dark:border-neutral-800 px-3 py-1.5 text-xs font-medium text-zinc-600 dark:text-neutral-300 hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
                    >
                      {t.clearQueueBtn}
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="divide-y divide-zinc-200 dark:divide-neutral-800">
              {batchQueue.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-4 px-5 py-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-zinc-900 dark:text-neutral-100">
                      {item.title}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500 dark:text-neutral-400">
                      <span className="truncate max-w-sm font-mono">{item.url}</span>
                      {item.resolution && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono">{item.resolution}</span>
                        </>
                      )}
                      {item.error && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-red-600 dark:text-red-400">{item.error}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-xs tabular-nums text-zinc-600 dark:text-neutral-300">
                      {item.status === 'ready'
                        ? 'Saved'
                        : item.status === 'error'
                          ? 'Failed'
                          : item.status === 'inspecting'
                            ? 'Checking...'
                            : item.status === 'downloading'
                              ? `${item.progress}%`
                              : 'Queued'}
                    </span>
                    {item.status !== 'inspecting' && item.status !== 'downloading' && (
                      <button
                        type="button"
                        onClick={() =>
                          setBatchQueue((prev) => prev.filter((q) => q.id !== item.id))
                        }
                        aria-label={`Remove ${item.title} from queue`}
                        className="rounded-sm p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-colors"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
