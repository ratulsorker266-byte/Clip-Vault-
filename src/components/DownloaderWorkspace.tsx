import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  Film,
  Loader2,
  Moon,
  Music,
  Play,
  Search,
  Sun,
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
import { COPY, type AppLocale } from '../lib/i18n';
import type {
  DownloadJobState,
  QualityOption,
  SavedVideoRecord,
  VideoInspectResult,
} from '../types/video';

interface DownloaderWorkspaceProps {
  locale: AppLocale;
  theme: 'light' | 'dark';
  onChangeTheme: (theme: 'light' | 'dark') => void;
  onVideoSaved: (record: SavedVideoRecord) => void;
  onPlaySavedVideo: (record: SavedVideoRecord) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}

const SAMPLE_VIDEO_URL =
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/720/Big_Buck_Bunny_720_10s_1MB.mp4';

export function DownloaderWorkspace({
  locale,
  theme,
  onChangeTheme,
  onVideoSaved,
  onPlaySavedVideo,
  inputRef,
}: DownloaderWorkspaceProps) {
  const t = COPY[locale];

  const [urlInput, setUrlInput] = useState('');
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectResult, setInspectResult] = useState<VideoInspectResult | null>(null);
  const [selectedQualityId, setSelectedQualityId] = useState<string>('');
  const [autoSaveToDevice, setAutoSaveToDevice] = useState(true);
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);

  const [activeJob, setActiveJob] = useState<DownloadJobState | null>(null);
  const [transferProgress, setTransferProgress] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [completedRecord, setCompletedRecord] = useState<SavedVideoRecord | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const transferAbortRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | null>(null);

  const isDownloading =
    activeJob !== null &&
    activeJob.status !== 'ready' &&
    activeJob.status !== 'error' &&
    activeJob.status !== 'cancelled';

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
      if (transferAbortRef.current) transferAbortRef.current.abort();
    };
  }, []);

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrlInput(text.trim());
        setInspectError(null);
      }
    } catch {
      inputRef.current?.focus();
    }
  };

  const inspectUrl = async (targetUrl: string) => {
    if (isDownloading) return;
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
    setThumbnailFailed(false);
    setPreviewFailed(false);

    try {
      const res = await fetch('/api/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: normalized }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not inspect this video link.');
      }

      const result = data as VideoInspectResult;
      setInspectResult(result);

      const preferred =
        result.qualities.find((q) => q.hasVideo && q.id === 'direct-original') ||
        result.qualities.find((q) => q.hasVideo && q.height === 720) ||
        result.qualities.find((q) => q.hasVideo && q.height <= 1080) ||
        result.qualities[0];
      setSelectedQualityId(preferred ? preferred.id : '');
    } catch (err) {
      setInspectResult(null);
      setInspectError(err instanceof Error ? err.message : 'Unable to analyze this link.');
    } finally {
      setIsInspecting(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void inspectUrl(urlInput);
  };

  const selectedQuality: QualityOption | undefined = inspectResult?.qualities.find(
    (q) => q.id === selectedQualityId,
  );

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

  const fetchCompletedFileAndSave = async (
    job: DownloadJobState,
    meta: VideoInspectResult,
    quality: QualityOption,
  ) => {
    const controller = new AbortController();
    transferAbortRef.current = controller;
    setTransferProgress(0);

    try {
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
                signal: controller.signal,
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
            throw lastErr || new Error('Could not retrieve downloaded video file.');
          }

          chunks.push(chunkBuf);
          offset += chunkBuf.byteLength;
          setTransferProgress(Math.min(100, Math.round((offset / knownTotal) * 100)));

          if (chunkBuf.byteLength === 0) break;
        }
      } else {
        const response = await fetch(fileUrl, {
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          let errMsg = `Could not retrieve downloaded video file (HTTP ${response.status}).`;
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
            setTransferProgress(Math.min(100, Math.round((received / totalBytes) * 100)));
          }
        }
      }

      const blob = new Blob(chunks, { type: job.mimeType || 'video/mp4' });
      setTransferProgress(100);

      let thumbnailDataUrl = await fetchThumbnailAsDataUrl(meta.thumbnailUrl);
      if (!thumbnailDataUrl && blob.type.startsWith('video/')) {
        thumbnailDataUrl = await captureVideoPosterFromBlob(blob);
      }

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

      void fetch(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' }).catch(() => {});

      setActiveJob(null);
      setTransferProgress(null);
      activeJobIdRef.current = null;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setDownloadError(err instanceof Error ? err.message : 'Failed to save downloaded video.');
      setActiveJob(null);
      setTransferProgress(null);
      activeJobIdRef.current = null;
    } finally {
      transferAbortRef.current = null;
    }
  };

  const handleStartDownload = async () => {
    if (!inspectResult || !selectedQuality || isDownloading) return;

    setDownloadError(null);
    setStorageWarning(null);
    setCompletedRecord(null);
    setTransferProgress(null);

    try {
      const startRes = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: inspectResult.sourceUrl,
          formatSelector: selectedQuality.formatSelector,
          ext: selectedQuality.ext,
          title: inspectResult.title,
          strategy: selectedQuality.strategy,
          directUrl: selectedQuality.directUrl,
          targetHeight: selectedQuality.targetHeight,
          durationSeconds: selectedQuality.durationSeconds ?? inspectResult.durationSeconds,
        }),
      });

      const initialJob = await startRes.json();
      if (!startRes.ok) {
        throw new Error(initialJob.error || 'Could not start video download.');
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
            await fetchCompletedFileAndSave(latest, inspectResult, selectedQuality);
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

  const proxiedThumb = inspectResult ? getProxiedThumbnailUrl(inspectResult.thumbnailUrl) : null;
  const proxiedPreviewVideo = inspectResult?.previewVideoUrl
    ? `/api/preview?url=${encodeURIComponent(inspectResult.previewVideoUrl)}`
    : null;

  return (
    <section
      id="downloader"
      className="bg-white dark:bg-black pt-10 pb-16 sm:pt-12 sm:pb-20 transition-colors"
    >
      <div className="mx-auto max-w-[1120px] px-6 sm:px-8">
        {/* Discreet Workspace Appearance Switch */}
        <div className="flex justify-end pb-6">
          <div
            role="group"
            aria-label="Color theme"
            className="inline-flex items-center gap-1 rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-100/80 dark:bg-neutral-950 p-1"
          >
            <button
              type="button"
              onClick={() => onChangeTheme('light')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                theme === 'light'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-500 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Sun className="h-3.5 w-3.5" />
              <span>{locale === 'bn' ? 'লাইট' : 'Day'}</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTheme('dark')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                theme === 'dark'
                  ? 'bg-neutral-800 text-white shadow-xs'
                  : 'text-slate-500 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Moon className="h-3.5 w-3.5" />
              <span>{locale === 'bn' ? 'নাইট' : 'Night'}</span>
            </button>
          </div>
        </div>

        <div className="mx-auto max-w-3xl text-center">
          <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-white leading-[1.12] [text-wrap:balance]">
            {t.heroTitle}
          </h1>
          <p className="mt-4 text-base sm:text-lg text-slate-600 dark:text-neutral-300 leading-relaxed mx-auto max-w-2xl">
            {t.heroSubtitle}
          </p>

          {/* Spacious Command Input Bar */}
          <form onSubmit={handleFormSubmit} className="mt-10 text-left">
            <div className="flex flex-col sm:flex-row items-stretch gap-2.5 rounded-2xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-2.5 shadow-sm focus-within:border-sky-600 dark:focus-within:border-sky-500 focus-within:ring-4 focus-within:ring-sky-600/10 dark:focus-within:ring-sky-500/15 transition-all">
              <div className="relative flex flex-1 items-center">
                <Search className="pointer-events-none ml-3.5 h-4 w-4 text-slate-400 dark:text-neutral-500 shrink-0" />
                <input
                  ref={inputRef}
                  type="text"
                  inputMode="url"
                  disabled={isDownloading}
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    if (inspectError) setInspectError(null);
                  }}
                  placeholder={t.urlPlaceholder}
                  aria-label="Video link URL"
                  className="w-full bg-transparent px-3.5 py-3 text-sm sm:text-base text-slate-900 dark:text-neutral-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500 focus:outline-none disabled:opacity-60"
                />
                {urlInput && !isDownloading && (
                  <button
                    type="button"
                    onClick={() => {
                      setUrlInput('');
                      setInspectError(null);
                    }}
                    aria-label="Clear URL"
                    className="mr-1 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-neutral-800 hover:text-slate-700 dark:hover:text-neutral-200 transition-colors"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={handlePasteClipboard}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 px-4 py-3 text-sm font-medium text-slate-700 dark:text-neutral-200 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <ClipboardPaste className="h-4 w-4 text-slate-500 dark:text-neutral-400" />
                  <span>{t.pasteBtn}</span>
                </button>
                <button
                  type="submit"
                  disabled={isInspecting || isDownloading}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-sky-600 px-6 py-3 text-sm font-semibold text-white hover:bg-sky-700 dark:hover:bg-sky-500 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                >
                  {isInspecting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t.analyzingBtn}</span>
                    </>
                  ) : (
                    <span>{t.analyzeBtn}</span>
                  )}
                </button>
              </div>
            </div>

            {!inspectResult && !isInspecting && (
              <div className="mt-4 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-neutral-400">
                <span>{t.trySample}</span>
                <button
                  type="button"
                  onClick={() => {
                    setUrlInput(SAMPLE_VIDEO_URL);
                    void inspectUrl(SAMPLE_VIDEO_URL);
                  }}
                  className="font-medium text-sky-700 dark:text-sky-400 hover:text-sky-800 dark:hover:text-sky-300 hover:underline underline-offset-4 transition-colors"
                >
                  Big Buck Bunny (720p MP4)
                </button>
              </div>
            )}
          </form>
        </div>

        {/* Error Alert */}
        {inspectError && (
          <div
            role="alert"
            className="mx-auto mt-8 max-w-3xl flex items-start gap-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 px-5 py-4 text-sm text-red-900 dark:text-red-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
            <div className="flex-1">{inspectError}</div>
          </div>
        )}

        {/* Loading Skeleton */}
        {isInspecting && (
          <div className="mt-12 grid grid-cols-1 lg:grid-cols-12 gap-10 rounded-2xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-8">
            <div className="lg:col-span-5">
              <div className="aspect-video w-full animate-pulse rounded-xl bg-slate-100 dark:bg-neutral-900" />
              <div className="mt-5 h-5 w-4/5 animate-pulse rounded bg-slate-100 dark:bg-neutral-900" />
              <div className="mt-2.5 h-4 w-1/2 animate-pulse rounded bg-slate-100 dark:bg-neutral-900" />
            </div>
            <div className="lg:col-span-7 space-y-3.5">
              <div className="h-4 w-40 animate-pulse rounded bg-slate-100 dark:bg-neutral-900" />
              <div className="h-14 w-full animate-pulse rounded-xl bg-slate-100 dark:bg-neutral-900" />
              <div className="h-14 w-full animate-pulse rounded-xl bg-slate-100 dark:bg-neutral-900" />
              <div className="h-14 w-full animate-pulse rounded-xl bg-slate-100 dark:bg-neutral-900" />
            </div>
          </div>
        )}

        {/* Inspected Video & Quality Picker */}
        {!isInspecting && inspectResult && (
          <div className="mt-12 rounded-2xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-6 sm:p-8">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
              <div className="lg:col-span-5">
                <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-slate-200 dark:border-neutral-800 bg-black">
                  {proxiedPreviewVideo && !previewFailed ? (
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

                  {(!proxiedPreviewVideo || previewFailed) && inspectResult.durationSeconds !== null && (
                    <div className="absolute right-3 bottom-3 rounded-md bg-black/85 px-2 py-0.5 font-mono text-xs font-medium text-white tabular-nums">
                      {formatDuration(inspectResult.durationSeconds)}
                    </div>
                  )}
                </div>

                <h2 className="mt-5 font-display text-xl font-semibold text-slate-900 dark:text-white leading-snug">
                  {inspectResult.title}
                </h2>

                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-500 dark:text-neutral-400">
                  <span className="font-medium text-slate-700 dark:text-neutral-200">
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
                <div className="flex items-center justify-between gap-4 pb-3.5">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-neutral-100">
                    {t.selectQuality}
                  </h3>
                  <span className="font-mono text-xs text-slate-500 dark:text-neutral-400 tabular-nums">
                    {inspectResult.qualities.length} {t.optionsCount}
                  </span>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-neutral-800 rounded-xl border border-slate-200 dark:border-neutral-800 overflow-hidden">
                  {inspectResult.qualities.map((quality) => {
                    const isSelected = quality.id === selectedQualityId;
                    return (
                      <button
                        key={quality.id}
                        type="button"
                        disabled={isDownloading}
                        onClick={() => setSelectedQualityId(quality.id)}
                        className={`flex w-full items-center justify-between gap-4 px-4 py-3.5 text-left transition-colors ${
                          isSelected
                            ? 'bg-sky-50/80 dark:bg-sky-950/40 text-slate-900 dark:text-white'
                            : 'bg-white dark:bg-neutral-950 text-slate-700 dark:text-neutral-300 hover:bg-slate-50 dark:hover:bg-neutral-900'
                        } disabled:opacity-60`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              isSelected
                                ? 'border-sky-600 bg-sky-600 dark:border-sky-500 dark:bg-sky-500'
                                : 'border-slate-300 dark:border-neutral-700 bg-white dark:bg-black'
                            }`}
                          >
                            {isSelected && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                          </span>

                          <div className="flex items-center gap-2.5 min-w-0">
                            {quality.hasVideo ? (
                              <Film
                                className={`h-4 w-4 shrink-0 ${
                                  isSelected
                                    ? 'text-sky-600 dark:text-sky-400'
                                    : 'text-slate-400 dark:text-neutral-500'
                                }`}
                              />
                            ) : (
                              <Music
                                className={`h-4 w-4 shrink-0 ${
                                  isSelected
                                    ? 'text-sky-600 dark:text-sky-400'
                                    : 'text-slate-400 dark:text-neutral-500'
                                }`}
                              />
                            )}
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-slate-900 dark:text-neutral-100 truncate">
                                {quality.label}
                              </div>
                              <div className="text-xs text-slate-500 dark:text-neutral-400 flex items-center gap-1.5">
                                <span className="font-mono uppercase">{quality.ext}</span>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {quality.hasVideo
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

                        <div className="font-mono text-xs font-medium text-slate-600 dark:text-neutral-300 tabular-nums whitespace-nowrap shrink-0">
                          {formatBytes(quality.filesizeBytes)}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <label className="mt-5 flex items-center gap-2.5 text-sm text-slate-600 dark:text-neutral-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoSaveToDevice}
                    onChange={(e) => setAutoSaveToDevice(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 dark:border-neutral-700 bg-white dark:bg-black text-sky-600 focus:ring-sky-600"
                  />
                  <span>{t.autoSaveLabel}</span>
                </label>

                {isDownloading && activeJob && (
                  <div className="mt-6 rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-black p-4">
                    <div className="flex items-center justify-between gap-4 text-sm">
                      <span className="font-medium text-slate-900 dark:text-neutral-100">
                        {transferProgress !== null
                          ? t.statusSavingGallery
                          : activeJob.status === 'merging'
                            ? t.statusFinalizing
                            : activeJob.status === 'preparing'
                              ? t.statusConnecting
                              : t.statusDownloading}
                      </span>
                      <span className="font-mono text-xs font-semibold text-sky-700 dark:text-sky-400 tabular-nums">
                        {transferProgress !== null ? transferProgress : activeJob.progress}%
                      </span>
                    </div>

                    <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-neutral-800">
                      <div
                        className="h-full bg-sky-600 dark:bg-sky-500 transition-all duration-200"
                        style={{
                          width: `${transferProgress !== null ? transferProgress : Math.max(4, activeJob.progress)}%`,
                        }}
                      />
                    </div>

                    <div className="mt-3 flex items-center justify-between text-xs text-slate-500 dark:text-neutral-400">
                      <span className="font-mono tabular-nums">
                        {activeJob.speedText || t.statusProcessing}
                        {activeJob.etaText ? ` · ETA ${activeJob.etaText}` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={handleCancelDownload}
                        className="font-medium text-slate-600 dark:text-neutral-300 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                      >
                        {t.cancelBtn}
                      </button>
                    </div>
                  </div>
                )}

                {downloadError && (
                  <div
                    role="alert"
                    className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-800 dark:text-red-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                    <span>{downloadError}</span>
                  </div>
                )}

                {storageWarning && (
                  <div
                    role="status"
                    className="mt-5 flex items-start gap-2.5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>{storageWarning}</span>
                  </div>
                )}

                {completedRecord && !isDownloading && (
                  <div className="mt-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-3.5">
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
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-black px-3 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/70 dark:hover:bg-emerald-950 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>{t.saveToDevice}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onPlaySavedVideo(completedRecord)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{t.playNow}</span>
                      </button>
                    </div>
                  </div>
                )}

                {!isDownloading && (
                  <div className="mt-6">
                    <button
                      type="button"
                      disabled={!selectedQuality}
                      onClick={handleStartDownload}
                      className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-sky-600 px-7 py-3.5 text-sm font-semibold text-white hover:bg-slate-800 dark:hover:bg-sky-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Download className="h-4 w-4" />
                      <span>
                        {t.downloadBtnPrefix}{' '}
                        {selectedQuality
                          ? `${selectedQuality.resolution} (${selectedQuality.ext.toUpperCase()})`
                          : ''}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
