import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FlipHorizontal,
  Keyboard,
  Loader2,
  Music,
  PictureInPicture2,
  Repeat,
  RotateCcw,
  RotateCw,
  SkipForward,
  Sliders,
  Trash2,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  captureVideoPosterFromBlob,
  formatBytes,
  formatDuration,
  formatSavedDate,
} from '../lib/formatters';
import { triggerBrowserFileDownload } from '../lib/galleryDb';
import { COPY } from '../lib/i18n';
import type { SavedVideoRecord } from '../types/video';

interface VideoPlayerModalProps {
  record: SavedVideoRecord | null;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  onSaveConverted?: (record: SavedVideoRecord) => Promise<void> | void;
  onClose: () => void;
  onDelete: (id: string) => void;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
type CinemaFilter = 'normal' | 'vivid' | 'cinema' | 'mono';
const CINEMA_FILTERS: CinemaFilter[] = ['normal', 'vivid', 'cinema', 'mono'];
const SLEEP_PRESETS = [0, 15, 30, 60] as const;

function readGifDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

export function VideoPlayerModal({
  record,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  onSaveConverted,
  onClose,
  onDelete,
}: VideoPlayerModalProps) {
  const t = COPY;
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isLooping, setIsLooping] = useState(false);
  const [autoNext, setAutoNext] = useState(true);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showStudioTools, setShowStudioTools] = useState(false);
  const [isConverting, setIsConverting] = useState(false);
  const [convertNotice, setConvertNotice] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [boostAudio, setBoostAudio] = useState(false);
  const [rotationDeg, setRotationDeg] = useState<0 | 90 | 180 | 270>(0);
  const [flipH, setFlipH] = useState(false);
  const [cinemaFilter, setCinemaFilter] = useState<CinemaFilter>('normal');
  const [sleepMinutes, setSleepMinutes] = useState<0 | 15 | 30 | 60>(0);

  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const connectedElRef = useRef<HTMLMediaElement | null>(null);

  const objectUrl = useMemo(() => {
    if (!record) return null;
    return URL.createObjectURL(record.blob);
  }, [record]);

  useEffect(() => {
    setLoopA(null);
    setLoopB(null);
    setRotationDeg(0);
    setFlipH(false);
    setCinemaFilter('normal');
    setConvertNotice(null);
    setConvertError(null);
    connectedElRef.current = null;
  }, [record?.id]);

  useEffect(() => {
    if (!record || sleepMinutes === 0) return;
    const timer = window.setTimeout(() => {
      if (mediaRef.current && !mediaRef.current.paused) {
        mediaRef.current.pause();
      }
      setSleepMinutes(0);
    }, sleepMinutes * 60 * 1000);
    return () => window.clearTimeout(timer);
  }, [record, sleepMinutes]);

  useEffect(() => {
    return () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [objectUrl]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        void audioCtxRef.current.close().catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    if (mediaRef.current) {
      mediaRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, objectUrl]);

  useEffect(() => {
    if (mediaRef.current) {
      mediaRef.current.loop = isLooping;
    }
  }, [isLooping, objectUrl]);

  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    if (!boostAudio) {
      if (gainNodeRef.current) {
        gainNodeRef.current.gain.value = 1;
      }
      return;
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
        connectedElRef.current = null;
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }
      if (connectedElRef.current !== media) {
        const source = ctx.createMediaElementSource(media);
        const gainNode = ctx.createGain();
        gainNode.gain.value = 2.0;
        source.connect(gainNode);
        gainNode.connect(ctx.destination);
        gainNodeRef.current = gainNode;
        connectedElRef.current = media;
      } else if (gainNodeRef.current) {
        gainNodeRef.current.gain.value = 2.0;
      }
    } catch {
      // Ignore unsupported WebAudio environments
    }
  }, [boostAudio, objectUrl]);

  const isAudio = record ? record.height === 0 || record.mimeType.startsWith('audio/') : false;
  const isGif = record
    ? record.mimeType === 'image/gif' || record.format.toUpperCase() === 'GIF'
    : false;
  const isVideo = Boolean(record) && !isAudio && !isGif;
  const supportsPip =
    isVideo && typeof document !== 'undefined' && 'pictureInPictureEnabled' in document;

  const seekBy = useCallback((deltaSec: number) => {
    if (!mediaRef.current) return;
    const next = Math.max(0, mediaRef.current.currentTime + deltaSec);
    mediaRef.current.currentTime = next;
  }, []);

  const togglePictureInPicture = async () => {
    const videoEl = mediaRef.current as HTMLVideoElement | null;
    if (!videoEl || !supportsPip) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (typeof videoEl.requestPictureInPicture === 'function') {
        await videoEl.requestPictureInPicture();
      }
    } catch {
      // Ignore PiP restrictions
    }
  };

  const captureFrameSnapshot = () => {
    const videoEl = mediaRef.current as HTMLVideoElement | null;
    if (!videoEl || !record || !videoEl.videoWidth || !videoEl.videoHeight) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        const cleanTitle = (record.title || 'clipvault-frame').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60);
        const sec = Math.floor(videoEl.currentTime || 0);
        triggerBrowserFileDownload(pngBlob, `${cleanTitle}-${sec}s.png`);
      }, 'image/png');
    } catch {
      // Ignore canvas capture errors
    }
  };

  const handleSetLoopPoint = () => {
    const media = mediaRef.current;
    if (!media) return;
    const nowSec = Math.max(0, media.currentTime);
    if (loopA === null) {
      setLoopA(nowSec);
      setLoopB(null);
    } else if (loopB === null) {
      if (nowSec > loopA + 0.3) {
        setLoopB(nowSec);
        media.currentTime = loopA;
      } else {
        setLoopA(nowSec);
      }
    } else {
      setLoopA(null);
      setLoopB(null);
    }
  };

  const handleTimeUpdate = () => {
    const media = mediaRef.current;
    if (!media || loopA === null || loopB === null) return;
    if (media.currentTime >= loopB || media.currentTime < loopA - 0.5) {
      media.currentTime = loopA;
    }
  };

  const handleMediaEnded = () => {
    if (!isLooping && autoNext && hasNext && onNext) {
      onNext();
    }
  };

  const handleStudioConvert = async (mode: 'mp3' | 'gif' | '480p' | '360p' | 'clip' | 'mute') => {
    if (!record || isConverting) return;
    setIsConverting(true);
    setConvertError(null);
    setConvertNotice(null);

    try {
      const inputExt = record.format.toLowerCase() || 'mp4';
      const params = new URLSearchParams({
        mode,
        title: record.title.slice(0, 120),
        ext: inputExt,
      });

      if (loopA !== null && loopB !== null && loopB > loopA) {
        params.set('start', loopA.toFixed(2));
        params.set('end', loopB.toFixed(2));
      }

      const res = await fetch(`/api/local-convert?${params.toString()}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: record.blob,
      });

      if (!res.ok) {
        let msg = 'Conversion failed.';
        try {
          const errJson = (await res.json()) as { error?: string };
          if (errJson.error) msg = errJson.error;
        } catch {
          // Ignore JSON parse error
        }
        throw new Error(msg);
      }

      const outBlob = await res.blob();
      const headerName = res.headers.get('X-Converted-Filename');
      const outExt = mode === 'mp3' ? 'mp3' : mode === 'gif' ? 'gif' : 'mp4';
      const fallbackName = `${record.title.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80)}-${mode}.${outExt}`;
      const outFilename = headerName ? decodeURIComponent(headerName).slice(0, 200) : fallbackName;

      let thumb: string | null = record.thumbnailDataUrl;
      if (mode === 'gif' && outBlob.size <= 3_000_000) {
        thumb = (await readGifDataUrl(outBlob)) || thumb;
      } else if (mode !== 'mp3' && outBlob.type.startsWith('video/')) {
        thumb = (await captureVideoPosterFromBlob(outBlob)) || thumb;
      }

      const labelSuffix =
        mode === 'mp3'
          ? 'Audio MP3'
          : mode === 'gif'
            ? 'Animated GIF'
            : mode === '480p'
              ? '480p Compressed'
              : mode === '360p'
                ? '360p Micro'
                : mode === 'mute'
                  ? 'Muted Video'
                  : 'Clip';

      const convertedDuration =
        loopA !== null && loopB !== null && loopB > loopA
          ? Math.max(1, Math.round(loopB - loopA))
          : mode === 'gif' && record.durationSeconds
            ? Math.min(15, record.durationSeconds)
            : record.durationSeconds;

      const newRecord: SavedVideoRecord = {
        id: crypto.randomUUID(),
        title: `${record.title} (${labelSuffix})`.slice(0, 200),
        author: record.author || 'ClipVault Studio',
        platform: record.platform || 'ClipVault Studio',
        sourceUrl:
          record.sourceUrl && record.sourceUrl.length >= 8
            ? record.sourceUrl.slice(0, 2048)
            : 'local://clipvault-studio',
        qualityLabel: labelSuffix,
        resolution:
          mode === 'mp3'
            ? 'Audio'
            : mode === 'gif'
              ? '480p GIF'
              : mode === '480p'
                ? '480p'
                : mode === '360p'
                  ? '360p'
                  : record.resolution,
        height:
          mode === 'mp3'
            ? 0
            : mode === '480p' || mode === 'gif'
              ? 480
              : mode === '360p'
                ? 360
                : record.height,
        format: outExt.toUpperCase(),
        mimeType: outBlob.type || (mode === 'mp3' ? 'audio/mpeg' : mode === 'gif' ? 'image/gif' : 'video/mp4'),
        fileSize: outBlob.size,
        durationSeconds: convertedDuration,
        thumbnailDataUrl: thumb,
        blob: outBlob,
        filename: outFilename,
        downloadedAt: Date.now(),
        ...(record.folder ? { folder: record.folder } : {}),
      };

      if (onSaveConverted) {
        await onSaveConverted(newRecord);
        setConvertNotice(`Saved "${labelSuffix}" to Gallery.`);
      } else {
        triggerBrowserFileDownload(outBlob, outFilename);
        setConvertNotice(`Downloaded ${outFilename}.`);
      }
    } catch (err) {
      setConvertError(err instanceof Error ? err.message : 'Conversion failed.');
    } finally {
      setIsConverting(false);
    }
  };

  useEffect(() => {
    if (!record) return;
    const handleKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key === '[' && hasPrev && onPrev) {
        e.preventDefault();
        onPrev();
        return;
      }
      if (e.key === ']' && hasNext && onNext) {
        e.preventDefault();
        onNext();
        return;
      }
      if (e.key === '?') {
        setShowShortcuts((prev) => !prev);
        return;
      }
      if (isGif) return;

      const media = mediaRef.current;
      if (!media) return;

      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (media.paused) {
          void media.play().catch(() => {});
        } else {
          media.pause();
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekBy(-5);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekBy(5);
      } else if (e.key.toLowerCase() === 'm') {
        media.muted = !media.muted;
      } else if (e.key.toLowerCase() === 'l') {
        setIsLooping((prev) => !prev);
      } else if (e.key.toLowerCase() === 'f' && isVideo) {
        const videoEl = media as HTMLVideoElement;
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else if (typeof videoEl.requestFullscreen === 'function') {
          void videoEl.requestFullscreen().catch(() => {});
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [record, isGif, isVideo, hasPrev, hasNext, onPrev, onNext, onClose, seekBy]);

  return (
    <AnimatePresence>
      {record && objectUrl && (
        <motion.div
          key="player-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          role="dialog"
          aria-modal="true"
          aria-label={record.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            key={record.id}
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 6 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="relative w-full max-w-4xl overflow-hidden rounded-md border border-neutral-800 bg-black text-white shadow-[0_30px_90px_-12px_rgba(0,0,0,0.95)]"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-violet-500/60 to-transparent"
            />

            {/* Top Modal Bar */}
            <div className="flex items-center justify-between gap-4 border-b border-neutral-800 px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="font-display text-base font-semibold text-white truncate">
                  {record.title}
                </h3>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-neutral-400">
                  <span>{record.platform}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">
                    {record.resolution} {record.format}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatBytes(record.fileSize)}</span>
                  {record.durationSeconds !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {formatDuration(record.durationSeconds)}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {(hasPrev || hasNext) && (
                  <div className="inline-flex items-center gap-1 mr-1">
                    <button
                      type="button"
                      disabled={!hasPrev}
                      onClick={onPrev}
                      title={`${t.prevBtn} ([)`}
                      aria-label={t.prevBtn}
                      className="rounded-sm border border-neutral-800 bg-neutral-950 p-1.5 text-neutral-300 hover:bg-neutral-900 hover:text-white disabled:opacity-35 transition-colors"
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      disabled={!hasNext}
                      onClick={onNext}
                      title={`${t.nextBtn} (])`}
                      aria-label={t.nextBtn}
                      className="rounded-sm border border-neutral-800 bg-neutral-950 p-1.5 text-neutral-300 hover:bg-neutral-900 hover:text-white disabled:opacity-35 transition-colors"
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowShortcuts((prev) => !prev)}
                  title={t.shortcutsTitle}
                  aria-label={t.shortcutsTitle}
                  className={`rounded-sm p-2 transition-colors ${
                    showShortcuts
                      ? 'bg-neutral-900 text-violet-400'
                      : 'text-neutral-400 hover:bg-neutral-900 hover:text-white'
                  }`}
                >
                  <Keyboard className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close player"
                  className="rounded-sm p-2 text-neutral-400 hover:bg-neutral-900 hover:text-white transition-colors"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {showShortcuts && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-neutral-800 bg-neutral-950 px-5 py-2 text-[11px] font-mono text-neutral-400">
                <span>Space/K Play</span>
                <span>←/→ ±5s</span>
                <span>M Mute</span>
                <span>L Loop</span>
                <span>F Fullscreen</span>
                <span>[/] Prev/Next</span>
                <span>Esc Close</span>
              </div>
            )}

            {/* Media Viewport */}
            <div className="bg-black overflow-hidden">
              {isGif ? (
                <div className="flex items-center justify-center bg-black p-4">
                  <img
                    src={objectUrl}
                    alt={record.title}
                    className="max-h-[64vh] w-auto max-w-full rounded-sm object-contain"
                  />
                </div>
              ) : isAudio ? (
                <div className="flex flex-col items-center justify-center px-6 py-14">
                  <div className="flex h-20 w-20 items-center justify-center rounded-md border border-neutral-800 bg-neutral-950 text-violet-400">
                    <Music className="h-10 w-10" />
                  </div>
                  <p className="mt-4 text-sm font-medium text-neutral-300">{record.filename}</p>
                  <audio
                    ref={mediaRef as React.RefObject<HTMLAudioElement>}
                    src={objectUrl}
                    controls
                    autoPlay
                    loop={isLooping}
                    onTimeUpdate={handleTimeUpdate}
                    onEnded={handleMediaEnded}
                    className="mt-6 w-full max-w-md"
                  />
                </div>
              ) : (
                <video
                  ref={mediaRef as React.RefObject<HTMLVideoElement>}
                  src={objectUrl}
                  poster={record.thumbnailDataUrl || undefined}
                  controls
                  autoPlay
                  loop={isLooping}
                  playsInline
                  onTimeUpdate={handleTimeUpdate}
                  onEnded={handleMediaEnded}
                  style={{
                    ...(rotationDeg !== 0 || flipH
                      ? {
                          transform: `${flipH ? 'scaleX(-1) ' : ''}${
                            rotationDeg !== 0
                              ? `rotate(${rotationDeg}deg) ${
                                  rotationDeg === 90 || rotationDeg === 270 ? 'scale(0.65)' : ''
                                }`
                              : ''
                          }`.trim(),
                        }
                      : {}),
                    ...(cinemaFilter !== 'normal'
                      ? {
                          filter:
                            cinemaFilter === 'vivid'
                              ? 'contrast(1.14) saturate(1.28)'
                              : cinemaFilter === 'cinema'
                                ? 'contrast(1.16) brightness(0.95) sepia(0.18)'
                                : 'grayscale(1) contrast(1.15)',
                        }
                      : {}),
                  }}
                  className="aspect-video max-h-[64vh] w-full bg-black object-contain transition-transform duration-200"
                />
              )}
            </div>

            {/* Studio Convert Drawer */}
            {showStudioTools && isVideo && (
              <div className="border-t border-neutral-800 bg-neutral-950 px-5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-neutral-200 mr-1">
                      {t.studioConvertBtn}:
                    </span>
                    <button
                      type="button"
                      disabled={isConverting || loopA === null || loopB === null}
                      onClick={() => void handleStudioConvert('clip')}
                      title="Set A & B loop points first to clip a segment"
                      className="rounded-sm border border-neutral-800 bg-black px-2.5 py-1 text-xs font-medium text-neutral-200 hover:border-violet-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {t.convertClipBtn}
                    </button>
                    <button
                      type="button"
                      disabled={isConverting}
                      onClick={() => void handleStudioConvert('mp3')}
                      className="rounded-sm border border-neutral-800 bg-black px-2.5 py-1 text-xs font-medium text-neutral-200 hover:border-violet-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {t.convertMp3Btn}
                    </button>
                    <button
                      type="button"
                      disabled={isConverting}
                      onClick={() => void handleStudioConvert('gif')}
                      className="rounded-sm border border-neutral-800 bg-black px-2.5 py-1 text-xs font-medium text-neutral-200 hover:border-violet-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {t.convertGifBtn}
                    </button>
                    <button
                      type="button"
                      disabled={isConverting}
                      onClick={() => void handleStudioConvert('480p')}
                      className="rounded-sm border border-neutral-800 bg-black px-2.5 py-1 text-xs font-medium text-neutral-200 hover:border-violet-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {t.convert480pBtn}
                    </button>
                    <button
                      type="button"
                      disabled={isConverting}
                      onClick={() => void handleStudioConvert('360p')}
                      className="rounded-sm border border-neutral-800 bg-black px-2.5 py-1 text-xs font-medium text-neutral-200 hover:border-violet-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {t.convert360pBtn}
                    </button>
                    <button
                      type="button"
                      disabled={isConverting}
                      onClick={() => void handleStudioConvert('mute')}
                      className="rounded-sm border border-neutral-800 bg-black px-2.5 py-1 text-xs font-medium text-neutral-200 hover:border-violet-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                    >
                      {t.convertMuteBtn}
                    </button>
                  </div>

                  <div className="text-xs">
                    {isConverting && (
                      <span className="inline-flex items-center gap-1.5 text-violet-400">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{t.convertingLabel}</span>
                      </span>
                    )}
                    {!isConverting && convertNotice && (
                      <span className="text-emerald-400">{convertNotice}</span>
                    )}
                    {!isConverting && convertError && (
                      <span className="text-red-400">{convertError}</span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Player Controls & Export Footer */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-t border-neutral-800 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                {!isGif && (
                  <>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => seekBy(-10)}
                        aria-label="Rewind 10 seconds"
                        className="inline-flex items-center gap-1 rounded-sm border border-neutral-800 bg-neutral-950 px-2 py-1 font-mono text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>10s</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => seekBy(10)}
                        aria-label="Forward 10 seconds"
                        className="inline-flex items-center gap-1 rounded-sm border border-neutral-800 bg-neutral-950 px-2 py-1 font-mono text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white whitespace-nowrap shrink-0"
                      >
                        <span>10s</span>
                        <RotateCw className="h-3 w-3" />
                      </button>
                    </div>

                    <div className="inline-flex items-center gap-0.5 rounded-sm bg-neutral-950 p-0.5 border border-neutral-800">
                      {SPEEDS.map((speed) => (
                        <button
                          key={speed}
                          type="button"
                          onClick={() => setPlaybackRate(speed)}
                          className={`rounded-sm px-2 py-1 font-mono text-xs transition-colors ${
                            playbackRate === speed
                              ? 'bg-violet-600 text-white'
                              : 'text-neutral-400 hover:text-white'
                          }`}
                        >
                          {speed}x
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setIsLooping((prev) => !prev)}
                      title="Toggle Loop (L)"
                      className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                        isLooping
                          ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                          : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                      }`}
                    >
                      <Repeat className="h-3.5 w-3.5" />
                      <span>{t.loopBtn}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleSetLoopPoint}
                      title="Loop custom A–B segment"
                      className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                        loopA !== null && loopB !== null
                          ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                          : loopA !== null
                            ? 'border-amber-500/70 bg-amber-950/40 text-amber-300'
                            : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                      }`}
                    >
                      <span>
                        {loopA === null
                          ? t.abLoopSetA
                          : loopB === null
                            ? `${t.abLoopSetB} (${formatDuration(Math.floor(loopA))})`
                            : `${formatDuration(Math.floor(loopA))}–${formatDuration(Math.floor(loopB))} ×`}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setBoostAudio((prev) => !prev)}
                      title="Amplify volume up to 200%"
                      className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                        boostAudio
                          ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                          : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                      }`}
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      <span>{t.boostAudioBtn}</span>
                    </button>
                  </>
                )}

                {isVideo && (
                  <>
                    <button
                      type="button"
                      onClick={captureFrameSnapshot}
                      title="Capture current frame as PNG"
                      className="inline-flex items-center gap-1 rounded-sm border border-neutral-800 bg-neutral-950 px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white whitespace-nowrap shrink-0"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>{t.snapshotBtn}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setRotationDeg((prev) => (((prev + 90) % 360) as 0 | 90 | 180 | 270))
                      }
                      title="Rotate video 90°"
                      className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                        rotationDeg !== 0
                          ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                          : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                      }`}
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                      <span>{rotationDeg === 0 ? t.rotateBtn : `${rotationDeg}°`}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setFlipH((prev) => !prev)}
                      title="Mirror horizontal"
                      className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                        flipH
                          ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                          : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                      }`}
                    >
                      <FlipHorizontal className="h-3.5 w-3.5" />
                      <span>{t.flipBtn}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setCinemaFilter(
                          (prev) =>
                            CINEMA_FILTERS[
                              (CINEMA_FILTERS.indexOf(prev) + 1) % CINEMA_FILTERS.length
                            ],
                        )
                      }
                      title="Cycle color preset"
                      className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                        cinemaFilter !== 'normal'
                          ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                          : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                      }`}
                    >
                      <Sliders className="h-3.5 w-3.5" />
                      <span className="capitalize">
                        {cinemaFilter === 'normal' ? t.filterLabel : cinemaFilter}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowStudioTools((prev) => !prev)}
                      title="Clip, extract MP3, convert GIF, compress 480p/360p, or mute audio"
                      className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                        showStudioTools
                          ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                          : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                      }`}
                    >
                      <Wand2 className="h-3.5 w-3.5" />
                      <span>{t.studioConvertBtn}</span>
                    </button>
                  </>
                )}

                {!isGif && (
                  <button
                    type="button"
                    onClick={() =>
                      setSleepMinutes(
                        (prev) =>
                          SLEEP_PRESETS[
                            (SLEEP_PRESETS.indexOf(prev) + 1) % SLEEP_PRESETS.length
                          ],
                      )
                    }
                    title="Auto-pause playback after timer"
                    className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                      sleepMinutes !== 0
                        ? 'border-violet-500 bg-violet-950/60 text-violet-300'
                        : 'border-neutral-800 bg-neutral-950 text-neutral-300 hover:bg-neutral-900 hover:text-white'
                    }`}
                  >
                    <Clock className="h-3.5 w-3.5" />
                    <span>{sleepMinutes === 0 ? t.sleepTimerBtn : `${sleepMinutes}m`}</span>
                  </button>
                )}

                {supportsPip && (
                  <button
                    type="button"
                    onClick={togglePictureInPicture}
                    title="Picture in Picture"
                    className="inline-flex items-center gap-1 rounded-sm border border-neutral-800 bg-neutral-950 px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white whitespace-nowrap shrink-0"
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5" />
                    <span>PiP</span>
                  </button>
                )}

                {!isGif && (hasPrev || hasNext) && (
                  <button
                    type="button"
                    onClick={() => setAutoNext((prev) => !prev)}
                    title="Automatically play next item when finished"
                    className={`inline-flex items-center gap-1 rounded-sm border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                      autoNext
                        ? 'border-violet-500/70 bg-violet-950/40 text-violet-300'
                        : 'border-neutral-800 bg-neutral-950 text-neutral-400 hover:text-white'
                    }`}
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    <span>{t.autoNextBtn}</span>
                  </button>
                )}

                <span className="hidden xl:inline text-neutral-700">|</span>
                <span className="hidden xl:inline">Saved {formatSavedDate(record.downloadedAt)}</span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => triggerBrowserFileDownload(record.blob, record.filename)}
                  className="inline-flex items-center gap-1.5 rounded-sm bg-white px-3.5 py-2 text-xs font-semibold text-black hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Save to Device</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDelete(record.id);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-neutral-800 bg-neutral-950 px-3 py-2 text-xs font-medium text-neutral-300 hover:border-red-900 hover:bg-red-950/60 hover:text-red-300 transition-colors whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
