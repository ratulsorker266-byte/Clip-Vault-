import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Download,
  Film,
  LayoutGrid,
  List,
  Music,
  Pencil,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react';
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
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [confirmClear, setConfirmClear] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [storageQuotaBytes, setStorageQuotaBytes] = useState<number | null>(null);

  useEffect(() => {
    if (navigator.storage && typeof navigator.storage.estimate === 'function') {
      navigator.storage
        .estimate()
        .then((est) => {
          if (typeof est.quota === 'number' && est.quota > 0) {
            setStorageQuotaBytes(est.quota);
          }
        })
        .catch(() => {});
    }
  }, [videos.length]);

  const totalStorageBytes = useMemo(
    () => videos.reduce((acc, item) => acc + (item.fileSize || 0), 0),
    [videos],
  );

  const filteredVideos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return videos
      .filter((item) => {
        if (filter === 'audio') return item.height === 0 || item.mimeType.startsWith('audio/');
        if (filter === 'hd') return item.height >= 720 && item.mimeType.startsWith('video/');
        if (filter === 'sd') return item.height > 0 && item.height < 720 && item.mimeType.startsWith('video/');
        return true;
      })
      .filter((item) => {
        if (!q) return true;
        return (
          item.title.toLowerCase().includes(q) ||
          item.platform.toLowerCase().includes(q) ||
          item.author.toLowerCase().includes(q) ||
          item.qualityLabel.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sortBy === 'largest') return b.fileSize - a.fileSize;
        if (sortBy === 'title') return a.title.localeCompare(b.title);
        return b.downloadedAt - a.downloadedAt;
      });
  }, [videos, filter, searchQuery, sortBy]);

  const beginEdit = (video: SavedVideoRecord) => {
    setEditingId(video.id);
    setEditingTitle(video.title);
  };

  const commitEdit = (id: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      onRename(id, trimmed);
    }
    setEditingId(null);
    setEditingTitle('');
  };

  return (
    <section id="gallery" className="bg-white py-12">
      <div className="mx-auto max-w-[1200px] px-6">
        {/* Section Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              {t.galleryTitle}
            </h2>
            <p className="mt-1 text-sm text-slate-600">{t.gallerySubtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500 font-mono tabular-nums">
            <span>
              {videos.length} {videos.length === 1 ? 'file' : 'files'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {formatBytes(totalStorageBytes)}
              {storageQuotaBytes ? ` / ${formatBytes(storageQuotaBytes)} quota` : ' saved'}
            </span>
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
                      className="font-semibold text-red-600 hover:text-red-700"
                    >
                      {t.confirmClear}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="text-slate-500 hover:text-slate-800"
                    >
                      {t.cancelBtn}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="font-sans font-medium text-slate-500 hover:text-red-600 transition-colors"
                  >
                    {t.clearGallery}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Filter & Search Toolbar */}
        <div className="mt-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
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
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    filter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[220px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t.searchPlaceholder}
                aria-label={t.searchPlaceholder}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-8 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortType)}
              aria-label="Sort saved videos"
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-sky-600 focus:outline-none"
            >
              <option value="newest">{t.sortNewest}</option>
              <option value="largest">{t.sortLargest}</option>
              <option value="title">{t.sortTitle}</option>
            </select>

            <div className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-label="Grid view"
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === 'grid'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-label="List view"
                className={`rounded-md p-1.5 transition-colors ${
                  viewMode === 'list'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <List className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Gallery States */}
        {isLoading ? (
          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((n) => (
              <div key={n} className="rounded-xl border border-slate-200 p-4">
                <div className="aspect-video w-full animate-pulse rounded-lg bg-slate-100" />
                <div className="mt-3 h-4 w-3/4 animate-pulse rounded bg-slate-100" />
                <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-slate-100" />
              </div>
            ))}
          </div>
        ) : videos.length === 0 ? (
          <div className="mt-8 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500">
              <Film className="h-6 w-6" />
            </div>
            <h3 className="mt-4 font-display text-lg font-semibold text-slate-900">
              {t.emptyTitle}
            </h3>
            <p className="mt-1.5 max-w-md text-sm text-slate-600">{t.emptyDesc}</p>
            <button
              type="button"
              onClick={onFocusInput}
              className="mt-5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 transition-colors"
            >
              {t.emptyCta}
            </button>
          </div>
        ) : filteredVideos.length === 0 ? (
          <div className="mt-8 rounded-xl border border-slate-200 bg-slate-50 px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-700">
              No saved videos match your current search or filter.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setFilter('all');
              }}
              className="mt-3 text-xs font-semibold text-sky-700 hover:underline"
            >
              Reset filters
            </button>
          </div>
        ) : viewMode === 'grid' ? (
          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredVideos.map((video) => {
              const isAudio = video.height === 0 || video.mimeType.startsWith('audio/');
              const isEditing = editingId === video.id;

              return (
                <article
                  key={video.id}
                  className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white transition-colors hover:border-slate-300"
                >
                  <button
                    type="button"
                    onClick={() => onPlay(video)}
                    className="relative aspect-video w-full overflow-hidden bg-slate-900 text-left focus-visible:outline-2 focus-visible:outline-sky-600"
                  >
                    {video.thumbnailDataUrl ? (
                      <img
                        src={video.thumbnailDataUrl}
                        alt={video.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-800 to-slate-950 text-slate-300">
                        {isAudio ? (
                          <Music className="h-8 w-8 text-sky-400" />
                        ) : (
                          <Film className="h-8 w-8 text-slate-400" />
                        )}
                      </div>
                    )}

                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />

                    <div className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-slate-900 shadow-sm transition-transform duration-200 group-hover:scale-105">
                        <Play className="ml-0.5 h-5 w-5 fill-current" />
                      </span>
                    </div>

                    <div className="absolute right-2.5 bottom-2.5 left-2.5 flex items-center justify-between text-xs font-medium text-white">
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

                  <div className="flex flex-1 flex-col justify-between p-4">
                    <div>
                      {isEditing ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            commitEdit(video.id);
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            autoFocus
                            className="w-full rounded border border-sky-500 px-2 py-1 text-sm font-medium text-slate-900 focus:outline-none"
                          />
                          <button
                            type="submit"
                            aria-label="Save title"
                            className="rounded p-1 text-emerald-700 hover:bg-emerald-50"
                          >
                            <Check className="h-4 w-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            aria-label="Cancel rename"
                            className="rounded p-1 text-slate-500 hover:bg-slate-100"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-display text-base font-semibold text-slate-900 line-clamp-2 leading-snug">
                            {video.title}
                          </h3>
                          <button
                            type="button"
                            onClick={() => beginEdit(video)}
                            aria-label={`Rename ${video.title}`}
                            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 shrink-0 transition-colors"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span>{video.platform}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatBytes(video.fileSize)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatSavedDate(video.downloadedAt)}</span>
                      </div>
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      <button
                        type="button"
                        onClick={() => onPlay(video)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{t.playBtn}</span>
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => triggerBrowserFileDownload(video.blob, video.filename)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{t.saveFileBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(video.id)}
                          aria-label={`Delete ${video.title}`}
                          className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600 transition-colors"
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
        ) : (
          <div className="mt-6 overflow-hidden rounded-xl border border-slate-200 divide-y divide-slate-100">
            {filteredVideos.map((video) => (
              <div
                key={video.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white px-4 py-3 hover:bg-slate-50 transition-colors"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => onPlay(video)}
                    className="relative h-14 w-24 shrink-0 overflow-hidden rounded-md bg-slate-900"
                  >
                    {video.thumbnailDataUrl ? (
                      <img
                        src={video.thumbnailDataUrl}
                        alt={video.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-slate-400">
                        <Film className="h-5 w-5" />
                      </div>
                    )}
                  </button>
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onPlay(video)}
                      className="text-left text-sm font-semibold text-slate-900 hover:text-sky-700 line-clamp-1"
                    >
                      {video.title}
                    </button>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                      <span>{video.platform}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">
                        {video.resolution} {video.format}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">{formatBytes(video.fileSize)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatSavedDate(video.downloadedAt)}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onPlay(video)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{t.playBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerBrowserFileDownload(video.blob, video.filename)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>{t.saveFileBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDelete(video.id)}
                    aria-label={`Delete ${video.title}`}
                    className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
