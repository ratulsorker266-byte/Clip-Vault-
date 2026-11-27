import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Download, Music, PictureInPicture2, RotateCcw, RotateCw, Trash2, X } from 'lucide-react';
import { formatBytes, formatDuration, formatSavedDate } from '../lib/formatters';
import { triggerBrowserFileDownload } from '../lib/galleryDb';
import type { SavedVideoRecord } from '../types/video';

interface VideoPlayerModalProps {
  record: SavedVideoRecord | null;
  onClose: () => void;
  onDelete: (id: string) => void;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

export function VideoPlayerModal({ record, onClose, onDelete }: VideoPlayerModalProps) {
  const [playbackRate, setPlaybackRate] = useState(1);
  const mediaRef = useRef<HTMLVideoElement | HTMLAudioElement | null>(null);

  const objectUrl = useMemo(() => {
    if (!record) return null;
    return URL.createObjectURL(record.blob);
  }, [record]);

  useEffect(() => {
    return () => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [objectUrl]);

  useEffect(() => {
    if (!record) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [record, onClose]);

  useEffect(() => {
    if (mediaRef.current) {
      mediaRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, objectUrl]);

  const isAudio = record ? record.height === 0 || record.mimeType.startsWith('audio/') : false;
  const supportsPip =
    !isAudio && typeof document !== 'undefined' && 'pictureInPictureEnabled' in document;

  const seekBy = (deltaSec: number) => {
    if (!mediaRef.current) return;
    const next = Math.max(0, mediaRef.current.currentTime + deltaSec);
    mediaRef.current.currentTime = next;
  };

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
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 6 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="relative w-full max-w-4xl overflow-hidden rounded-2xl border border-neutral-800 bg-black text-white shadow-[0_30px_90px_-12px_rgba(0,0,0,0.95)]"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-12 top-0 h-px bg-gradient-to-r from-transparent via-sky-500/45 to-transparent"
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

              <button
                type="button"
                onClick={onClose}
                aria-label="Close player"
                className="rounded-lg p-2 text-neutral-400 hover:bg-neutral-900 hover:text-white transition-colors shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Media Viewport */}
            <div className="bg-black">
              {isAudio ? (
                <div className="flex flex-col items-center justify-center px-6 py-14">
                  <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-neutral-800 bg-neutral-950 text-sky-400">
                    <Music className="h-10 w-10" />
                  </div>
                  <p className="mt-4 text-sm font-medium text-neutral-300">{record.filename}</p>
                  <audio
                    ref={mediaRef as React.RefObject<HTMLAudioElement>}
                    src={objectUrl}
                    controls
                    autoPlay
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
                  playsInline
                  className="aspect-video max-h-[70vh] w-full bg-black object-contain"
                />
              )}
            </div>

            {/* Player Controls & Export Footer */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-t border-neutral-800 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-400">
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => seekBy(-10)}
                    aria-label="Rewind 10 seconds"
                    className="inline-flex items-center gap-1 rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 font-mono text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>10s</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => seekBy(10)}
                    aria-label="Forward 10 seconds"
                    className="inline-flex items-center gap-1 rounded-md border border-neutral-800 bg-neutral-950 px-2 py-1 font-mono text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white"
                  >
                    <span>10s</span>
                    <RotateCw className="h-3 w-3" />
                  </button>
                </div>

                <div className="inline-flex items-center gap-1 rounded-md bg-neutral-950 p-0.5 border border-neutral-800">
                  {SPEEDS.map((speed) => (
                    <button
                      key={speed}
                      type="button"
                      onClick={() => setPlaybackRate(speed)}
                      className={`rounded px-2 py-1 font-mono text-xs transition-colors ${
                        playbackRate === speed
                          ? 'bg-sky-600 text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      {speed}x
                    </button>
                  ))}
                </div>

                {supportsPip && (
                  <button
                    type="button"
                    onClick={togglePictureInPicture}
                    title="Picture in Picture"
                    className="inline-flex items-center gap-1 rounded-md border border-neutral-800 bg-neutral-950 px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-900 hover:text-white"
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5" />
                    <span>PiP</span>
                  </button>
                )}

                <span className="hidden lg:inline text-neutral-700">|</span>
                <span className="hidden lg:inline">Saved {formatSavedDate(record.downloadedAt)}</span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => triggerBrowserFileDownload(record.blob, record.filename)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-b from-sky-500 to-sky-600 px-3.5 py-2 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] hover:from-sky-400 hover:to-sky-600 transition-all"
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
                  className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-800 bg-neutral-950 px-3 py-2 text-xs font-medium text-neutral-300 hover:border-red-900 hover:bg-red-950/60 hover:text-red-300 transition-colors"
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
