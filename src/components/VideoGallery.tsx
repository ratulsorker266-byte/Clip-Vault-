import { useMemo, useState } from 'react';
import { Check, Download, Film, Music, Pencil, Play, Search, Trash2, X } from 'lucide-react';
import { formatBytes, formatDuration, formatSavedDate } from '../lib/formatters';
import { triggerBrowserFileDownload } from '../lib/galleryDb';
import { COPY, type AppLocale } from '../lib/i18n';
import type { SavedVideoRecord } from '../types/video';

interface VideoGalleryProps {
  locale: AppLocale;
  videos: SavedVideoRecord[];
  isLoading: boolean;
  onPlay: (record: SavedVideoRecord) => void;
  onRename: (id: string, newTitle: string) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
  onFocusInput: () => void;
}

type FilterType = 'all' | 'hd' | 'sd' | 'audio';
type SortType = 'newest' | 'largest' | 'title';

export function VideoGallery({
  locale,
  videos,
  isLoading,
  onPlay,
  onRename,
  onDelete,
  onClearAll,
  onFocusInput,
}: VideoGalleryProps) {
  const t = COPY[locale];

  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<FilterType>('all');
  const [sortBy, setSortBy] = useState<SortType>('newest');
  const [confirmClear, setConfirmClear] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const totalStorageBytes = useMemo(
    () => videos.reduce((acc, item) => acc + (item.fileSize || 0), 0),
    [videos],
  );

  const filteredVideos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = videos
      .filter((item) => {
        if (filter === 'audio') return item.height === 0 || item.mimeType.startsWith('audio/');
        if (filter === 'hd') return item.height >= 720 && item.mimeType.startsWith('video/');
        if (filter === 'sd')
          return item.height > 0 && item.height < 720 && item.mimeType.startsWith('video/');
        return true;
      })
      .filter((item) => {
        if (!q) return true;
        return (
          item.title.toLowerCase().includes(q) ||
          item.platform.toLowerCase().includes(q) ||
          item.qualityLabel.toLowerCase().includes(q)
        );
      });

    return [...list].sort((a, b) => {
      if (sortBy === 'largest') return b.fileSize - a.fileSize;
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      return b.downloadedAt - a.downloadedAt;
    });
  }, [videos, filter, searchQuery, sortBy]);

  const startEditing = (video: SavedVideoRecord) => {
    setEditingId(video.id);
    setEditingTitle(video.title);
  };

  const commitRename = (id: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      onRename(id, trimmed);
    }
    setEditingId(null);
  };

  return (
    <section
      id="gallery"
      className="border-t border-slate-200/80 dark:border-neutral-800 bg-slate-50/70 dark:bg-black py-16 sm:py-20 transition-colors"
    >
      <div className="mx-auto max-w-[1120px] px-6 sm:px-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {t.galleryTitle}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-neutral-400">
              {t.gallerySubtitle}
            </p>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-neutral-400 font-mono tabular-nums">
            <span>
              {videos.length} {videos.length === 1 ? 'file' : 'files'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(totalStorageBytes)}</span>
            {videos.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                {confirmClear ? (
                  <span className="flex items-center gap-2 font-sans">
                    <button
                      type="button"
                      onClick={() => {
                        onClearAll();
                        setConfirmClear(false);
                      }}
                      className="font-semibold text-red-600 dark:text-red-400 hover:text-red-700"
                    >
                      {t.confirmClear}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="text-slate-500 dark:text-neutral-400 hover:text-slate-800 dark:hover:text-neutral-200"
                    >
                      {t.cancelBtn}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="font-sans font-medium text-slate-500 dark:text-neutral-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                  >
                    {t.clearGallery}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Minimal Toolbar */}
        {videos.length > 0 && (
          <div className="mt-8 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="inline-flex items-center gap-1 rounded-xl bg-slate-200/70 dark:bg-neutral-900 p-1 self-start">
              {(
                [
                  { id: 'all', label: t.filterAll },
                  { id: 'hd', label: t.filterHd },
                  { id: 'sd', label: t.filterSd },
                  { id: 'audio', label: t.filterAudio },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    filter === tab.id
                      ? 'bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full md:w-auto">
              <div className="relative w-full sm:w-60">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400 dark:text-neutral-500" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t.searchPlaceholder}
                  aria-label={t.searchPlaceholder}
                  className="w-full rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 py-2 pr-3 pl-8 text-sm text-slate-900 dark:text-neutral-100 placeholder:text-slate-400 dark:placeholder:text-neutral-500 focus:border-sky-600 dark:focus:border-sky-500 focus:outline-none"
                />
              </div>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortType)}
                aria-label="Sort saved videos"
                className="rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-3 py-2 text-xs font-medium text-slate-700 dark:text-neutral-200 focus:border-sky-600 dark:focus:border-sky-500 focus:outline-none"
              >
                <option value="newest">{t.sortNewest}</option>
                <option value="largest">{t.sortLargest}</option>
                <option value="title">{t.sortTitle}</option>
              </select>
            </div>
          </div>
        )}

        {/* Content */}
        {isLoading ? (
          <div className="mt-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-8">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="rounded-2xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-4"
              >
                <div className="aspect-video w-full animate-pulse rounded-xl bg-slate-100 dark:bg-neutral-900" />
                <div className="mt-4 h-4 w-3/4 animate-pulse rounded bg-slate-100 dark:bg-neutral-900" />
                <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-slate-100 dark:bg-neutral-900" />
              </div>
            ))}
          </div>
        ) : videos.length === 0 ? (
          <div className="mt-10 flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-6 py-20 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-500 dark:text-neutral-400">
              <Film className="h-5 w-5" />
            </div>
            <h3 className="mt-4 font-display text-lg font-semibold text-slate-900 dark:text-white">
              {t.emptyTitle}
            </h3>
            <p className="mt-2 max-w-md text-sm text-slate-500 dark:text-neutral-400 leading-relaxed">
              {t.emptyDesc}
            </p>
            <button
              type="button"
              onClick={onFocusInput}
              className="mt-6 rounded-xl bg-slate-900 dark:bg-sky-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800 dark:hover:bg-sky-500 transition-colors"
            >
              {t.emptyCta}
            </button>
          </div>
        ) : filteredVideos.length === 0 ? (
          <div className="mt-10 rounded-2xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-6 py-14 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-neutral-300">{t.noMatch}</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setFilter('all');
              }}
              className="mt-3 text-xs font-semibold text-sky-700 dark:text-sky-400 hover:underline"
            >
              {t.resetFilters}
            </button>
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-8">
            {filteredVideos.map((video) => {
              const isAudio = video.height === 0 || video.mimeType.startsWith('audio/');
              const isEditing = editingId === video.id;

              return (
                <article
                  key={video.id}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 transition-colors hover:border-slate-300 dark:hover:border-neutral-700"
                >
                  <button
                    type="button"
                    onClick={() => onPlay(video)}
                    className="relative aspect-video w-full overflow-hidden bg-black text-left focus-visible:outline-2 focus-visible:outline-sky-600"
                  >
                    {video.thumbnailDataUrl ? (
                      <img
                        src={video.thumbnailDataUrl}
                        alt={video.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-neutral-950 text-neutral-300">
                        {isAudio ? (
                          <Music className="h-8 w-8 text-sky-400" />
                        ) : (
                          <Film className="h-8 w-8 text-neutral-500" />
                        )}
                      </div>
                    )}

                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />

                    <div className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-slate-900 shadow-sm transition-transform duration-200 group-hover:scale-105">
                        <Play className="ml-0.5 h-5 w-5 fill-current" />
                      </span>
                    </div>

                    <div className="absolute right-3 bottom-3 left-3 flex items-center justify-between text-xs font-medium text-white">
                      <span className="font-mono">
                        {video.resolution} · {video.format}
                      </span>
                      {video.durationSeconds !== null && (
                        <span className="font-mono tabular-nums">
                          {formatDuration(video.durationSeconds)}
                        </span>
                      )}
                    </div>
                  </button>

                  <div className="flex flex-1 flex-col justify-between p-5">
                    <div>
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            commitRename(video.id);
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            className="w-full rounded-lg border border-sky-500 bg-white dark:bg-black px-2.5 py-1 text-sm font-medium text-slate-900 dark:text-white focus:outline-none"
                          />
                          <button
                            type="submit"
                            aria-label={t.saveName}
                            className="rounded-lg bg-sky-600 p-1.5 text-white hover:bg-sky-500 shrink-0"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            aria-label={t.cancelBtn}
                            className="rounded-lg border border-slate-200 dark:border-neutral-800 p-1.5 text-slate-500 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white shrink-0"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-neutral-100 line-clamp-2 leading-snug">
                            {video.title}
                          </h3>
                          <button
                            type="button"
                            onClick={() => startEditing(video)}
                            title={t.renameTitle}
                            aria-label={t.renameTitle}
                            className="rounded-md p-1 text-slate-400 dark:text-neutral-500 hover:bg-slate-100 dark:hover:bg-neutral-900 hover:text-slate-700 dark:hover:text-neutral-200 transition-colors shrink-0"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-slate-500 dark:text-neutral-400">
                        <span>{video.platform}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatBytes(video.fileSize)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatSavedDate(video.downloadedAt)}</span>
                      </div>
                    </div>

                    <div className="mt-5 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-neutral-800 pt-4">
                      <button
                        type="button"
                        onClick={() => onPlay(video)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:hover:bg-sky-500 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{t.playBtn}</span>
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => triggerBrowserFileDownload(video.blob, video.filename)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-medium text-slate-700 dark:text-neutral-200 hover:bg-slate-50 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{t.saveFileBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(video.id)}
                          aria-label={`Delete ${video.title}`}
                          className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-2 text-slate-500 dark:text-neutral-400 hover:border-red-200 dark:hover:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/60 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
