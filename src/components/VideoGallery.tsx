import { useEffect, useMemo, useRef, useState } from 'react';
import JSZip from 'jszip';
import { motion } from 'motion/react';
import {
  Archive,
  Check,
  CheckSquare,
  Cloud,
  Download,
  Film,
  Folder,
  Loader2,
  Music,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Square,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { captureVideoPosterFromBlob, formatBytes, formatDuration, formatSavedDate } from '../lib/formatters';
import { triggerBrowserFileDownload } from '../lib/galleryDb';
import { COPY } from '../lib/i18n';
import type { CloudDownloadMeta, SavedVideoRecord } from '../types/video';

interface VideoGalleryProps {
  videos: SavedVideoRecord[];
  cloudItems?: CloudDownloadMeta[];
  isLoading: boolean;
  onPlay: (record: SavedVideoRecord) => void;
  onRename: (id: string, newTitle: string) => void;
  onToggleFavorite: (id: string, nextValue: boolean) => void;
  onSetFolder: (id: string, folder: string) => void;
  onBulkToggleFavorite: (ids: string[], nextValue: boolean) => void;
  onBulkSetFolder: (ids: string[], folder: string) => void;
  onBulkDelete: (ids: string[]) => void;
  onImportRecords: (records: SavedVideoRecord[]) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
  onFocusInput: () => void;
  onRefetchCloudItem?: (sourceUrl: string) => void;
}

type FilterType = 'all' | 'favorites' | 'hd' | 'sd' | 'audio';
type SortType = 'newest' | 'largest' | 'title';

const PRESET_FOLDERS = ['Work', 'Music', 'Tutorials', 'Clips'] as const;

type GalleryEntry =
  | {
      kind: 'local';
      id: string;
      title: string;
      platform: string;
      qualityLabel: string;
      resolution: string;
      format: string;
      fileSize: number;
      downloadedAt: number;
      durationSeconds: number | null;
      isFavorite: boolean;
      folder: string;
      isAudio: boolean;
      isHd: boolean;
      isSd: boolean;
      local: SavedVideoRecord;
    }
  | {
      kind: 'cloud';
      id: string;
      title: string;
      platform: string;
      qualityLabel: string;
      resolution: string;
      format: string;
      fileSize: number;
      downloadedAt: number;
      durationSeconds: number | null;
      isFavorite: boolean;
      folder: string;
      isAudio: boolean;
      isHd: boolean;
      isSd: boolean;
      cloud: CloudDownloadMeta;
    };

function parseHeightFromResolution(resolution: string, format: string): number {
  if (format.toUpperCase() === 'MP3' || resolution.toLowerCase() === 'audio') return 0;
  const match = resolution.match(/(\d{3,4})p/i);
  if (match) return Number.parseInt(match[1], 10);
  if (resolution.toUpperCase().includes('4K')) return 2160;
  return 720;
}

function probeMediaDimensionsAndDuration(
  blob: Blob,
  isAudio: boolean,
): Promise<{ durationSeconds: number | null; height: number }> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(blob);
    const el = document.createElement(isAudio ? 'audio' : 'video');
    el.preload = 'metadata';
    let settled = false;
    const finish = (res: { durationSeconds: number | null; height: number }) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(objectUrl);
      resolve(res);
    };
    const timer = window.setTimeout(() => finish({ durationSeconds: null, height: isAudio ? 0 : 720 }), 3000);
    el.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration) : null;
      const vidHeight = !isAudio && 'videoHeight' in el && el.videoHeight > 0 ? el.videoHeight : isAudio ? 0 : 720;
      finish({ durationSeconds: dur, height: vidHeight });
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      finish({ durationSeconds: null, height: isAudio ? 0 : 720 });
    };
    el.src = objectUrl;
  });
}

function readSmallBlobAsDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

export function VideoGallery({
  videos,
  cloudItems = [],
  isLoading,
  onPlay,
  onRename,
  onToggleFavorite,
  onSetFolder,
  onBulkToggleFavorite,
  onBulkSetFolder,
  onBulkDelete,
  onImportRecords,
  onDelete,
  onClearAll,
  onFocusInput,
  onRefetchCloudItem,
}: VideoGalleryProps) {
  const t = COPY;

  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<FilterType>('all');
  const [selectedFolder, setSelectedFolder] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortType>('newest');
  const [confirmClear, setConfirmClear] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [folderEditingId, setFolderEditingId] = useState<string | null>(null);
  const [folderDraft, setFolderDraft] = useState('');
  const [freeStorageBytes, setFreeStorageBytes] = useState<number | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkFolderDraft, setBulkFolderDraft] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [zipProgress, setZipProgress] = useState<number | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    let active = true;
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      void navigator.storage
        .estimate()
        .then((est) => {
          if (!active) return;
          if (typeof est.quota === 'number' && typeof est.usage === 'number' && est.quota > est.usage) {
            setFreeStorageBytes(est.quota - est.usage);
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [videos.length]);

  const allEntries = useMemo<GalleryEntry[]>(() => {
    const localIds = new Set(videos.map((v) => v.id));

    const cloudMap = new Map(cloudItems.map((c) => [c.id, c]));

    const localEntries: GalleryEntry[] = videos.map((v) => {
      const cloudMatch = cloudMap.get(v.id);
      const isAudio = v.height === 0 || (v.mimeType || '').startsWith('audio/');
      return {
        kind: 'local',
        id: v.id,
        title: v.title,
        platform: v.platform,
        qualityLabel: v.qualityLabel,
        resolution: v.resolution,
        format: v.format,
        fileSize: v.fileSize,
        downloadedAt: v.downloadedAt,
        durationSeconds: v.durationSeconds,
        isFavorite: Boolean(v.isFavorite ?? cloudMatch?.isFavorite),
        folder: (v.folder ?? cloudMatch?.folder ?? '').trim(),
        isAudio,
        isHd: !isAudio && v.height >= 720,
        isSd: !isAudio && v.height > 0 && v.height < 720,
        local: v,
      };
    });

    const cloudOnlyEntries: GalleryEntry[] = cloudItems
      .filter((c) => !localIds.has(c.id))
      .map((c) => {
        const inferredHeight = parseHeightFromResolution(c.resolution, c.format);
        const isAudio = inferredHeight === 0;
        return {
          kind: 'cloud',
          id: c.id,
          title: c.title,
          platform: c.platform,
          qualityLabel: c.qualityLabel,
          resolution: c.resolution,
          format: c.format,
          fileSize: c.fileSize,
          downloadedAt: c.downloadedAt,
          durationSeconds: typeof c.durationSeconds === 'number' ? c.durationSeconds : null,
          isFavorite: Boolean(c.isFavorite),
          folder: (c.folder ?? '').trim(),
          isAudio,
          isHd: !isAudio && inferredHeight >= 720,
          isSd: !isAudio && inferredHeight > 0 && inferredHeight < 720,
          cloud: c,
        };
      });

    return [...localEntries, ...cloudOnlyEntries];
  }, [videos, cloudItems]);

  const availableFolders = useMemo(() => {
    const set = new Set<string>();
    for (const entry of allEntries) {
      if (entry.folder) set.add(entry.folder);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allEntries]);

  const totalLocalStorageBytes = useMemo(
    () => videos.reduce((acc, item) => acc + (item.fileSize || 0), 0),
    [videos],
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = allEntries
      .filter((entry) => {
        if (filter === 'favorites') return entry.isFavorite;
        if (filter === 'audio') return entry.isAudio;
        if (filter === 'hd') return entry.isHd;
        if (filter === 'sd') return entry.isSd;
        return true;
      })
      .filter((entry) => {
        if (selectedFolder === 'all') return true;
        if (selectedFolder === '__none__') return !entry.folder;
        return entry.folder === selectedFolder;
      })
      .filter((entry) => {
        if (!q) return true;
        return (
          entry.title.toLowerCase().includes(q) ||
          entry.platform.toLowerCase().includes(q) ||
          entry.qualityLabel.toLowerCase().includes(q) ||
          entry.folder.toLowerCase().includes(q)
        );
      });

    return [...list].sort((a, b) => {
      if (sortBy === 'largest') return b.fileSize - a.fileSize;
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      return b.downloadedAt - a.downloadedAt;
    });
  }, [allEntries, filter, selectedFolder, searchQuery, sortBy]);

  const startEditing = (id: string, title: string) => {
    setEditingId(id);
    setEditingTitle(title);
  };

  const commitRename = (id: string) => {
    const trimmed = editingTitle.trim();
    if (trimmed) {
      onRename(id, trimmed);
    }
    setEditingId(null);
  };

  const openFolderPicker = (id: string, currentFolder: string) => {
    if (folderEditingId === id) {
      setFolderEditingId(null);
      return;
    }
    setFolderEditingId(id);
    setFolderDraft(currentFolder);
  };

  const commitFolder = (id: string, nextFolder: string) => {
    onSetFolder(id, nextFolder.trim().slice(0, 40));
    setFolderEditingId(null);
  };

  const handleImportFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || isImporting) return;
    setIsImporting(true);
    try {
      const files = Array.from(fileList).slice(0, 12);
      const imported: SavedVideoRecord[] = [];
      for (const file of files) {
        const mime = (file.type || '').toLowerCase();
        const extMatch = file.name.match(/\.([a-z0-9]{2,5})$/i);
        const ext = (extMatch?.[1] || (mime.startsWith('audio/') ? 'mp3' : 'mp4')).toUpperCase().slice(0, 16);
        const isGif = mime === 'image/gif' || ext === 'GIF';
        const isAudio = !isGif && (mime.startsWith('audio/') || ['MP3', 'M4A', 'WAV', 'OGG', 'AAC', 'OPUS'].includes(ext));
        const isVideo = !isGif && !isAudio;

        if (!isGif && !isAudio && !isVideo) continue;

        let durationSeconds: number | null = null;
        let height = isAudio ? 0 : isGif ? 480 : 720;
        let thumbnailDataUrl: string | null = null;

        if (isGif) {
          if (file.size <= 3_000_000) {
            thumbnailDataUrl = await readSmallBlobAsDataUrl(file);
          }
        } else {
          const probed = await probeMediaDimensionsAndDuration(file, isAudio);
          durationSeconds = probed.durationSeconds;
          height = probed.height;
          if (isVideo) {
            thumbnailDataUrl = await captureVideoPosterFromBlob(file);
          }
        }

        const baseTitle = file.name.replace(/\.[^.]+$/, '').trim() || 'Imported Media';
        const resolution = isAudio ? 'Audio' : isGif ? '480p GIF' : `${height}p`;
        const cleanFilename = file.name.slice(0, 200) || `imported.${ext.toLowerCase()}`;

        imported.push({
          id: crypto.randomUUID(),
          title: baseTitle.slice(0, 200),
          author: 'Local Device',
          platform: 'Local File',
          sourceUrl: 'local://clipvault-import',
          qualityLabel: isAudio ? 'Audio Track' : isGif ? 'Animated GIF' : `${resolution} Local`,
          resolution: resolution.slice(0, 40),
          height,
          format: ext,
          mimeType: file.type || (isAudio ? 'audio/mpeg' : isGif ? 'image/gif' : 'video/mp4'),
          fileSize: file.size,
          durationSeconds,
          thumbnailDataUrl,
          blob: file,
          filename: cleanFilename,
          downloadedAt: Date.now(),
        });
      }

      if (imported.length > 0) {
        onImportRecords(imported);
      }
    } finally {
      setIsImporting(false);
      if (importInputRef.current) {
        importInputRef.current.value = '';
      }
    }
  };

  const handleBulkDownloadFiles = () => {
    const selectedSet = new Set(selectedIds);
    const localSelected = videos.filter((v) => selectedSet.has(v.id));
    localSelected.forEach((record, index) => {
      window.setTimeout(() => {
        triggerBrowserFileDownload(record.blob, record.filename);
      }, index * 250);
    });
  };

  const handleBulkExportZip = async () => {
    if (zipProgress !== null) return;
    const selectedSet = new Set(selectedIds);
    const localSelected = videos.filter((v) => selectedSet.has(v.id));
    if (localSelected.length === 0) return;

    setZipProgress(1);
    try {
      const zip = new JSZip();
      const usedNames = new Map<string, number>();

      for (const item of localSelected) {
        let safeName = (item.filename || `${item.title || 'clip'}.${item.format.toLowerCase() || 'mp4'}`).replace(
          /[\\/]+/g,
          '_',
        );
        const count = usedNames.get(safeName) ?? 0;
        usedNames.set(safeName, count + 1);
        if (count > 0) {
          const dotIdx = safeName.lastIndexOf('.');
          safeName =
            dotIdx > 0
              ? `${safeName.slice(0, dotIdx)}-${count + 1}${safeName.slice(dotIdx)}`
              : `${safeName}-${count + 1}`;
        }
        zip.file(safeName, item.blob, { compression: 'STORE' });
      }

      const zipBlob = await zip.generateAsync(
        { type: 'blob', compression: 'STORE' },
        (metadata) => {
          setZipProgress(Math.max(1, Math.min(100, Math.round(metadata.percent))));
        },
      );
      const stamp = new Date().toISOString().slice(0, 10);
      triggerBrowserFileDownload(zipBlob, `ClipVault-Bundle-${stamp}.zip`);
    } finally {
      setZipProgress(null);
    }
  };

  return (
    <section
      id="gallery"
      onDragEnter={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setIsDraggingFiles(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setIsDraggingFiles(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
        if (e.dataTransfer?.files?.length) {
          void handleImportFiles(e.dataTransfer.files);
        }
      }}
      className={`bg-zinc-50/50 dark:bg-black transition-colors ${
        isDraggingFiles
          ? 'ring-2 ring-inset ring-violet-500/80 bg-violet-50/30 dark:bg-violet-950/15'
          : ''
      }`}
    >
      <div className="mx-auto max-w-[1140px] border-x border-zinc-200/80 dark:border-neutral-800/80 px-6 sm:px-10 py-14 sm:py-20">
        {isDraggingFiles && (
          <div className="mb-6 flex items-center justify-center gap-2 rounded-md border border-dashed border-violet-500/70 bg-violet-50/70 dark:bg-violet-950/30 px-4 py-3 text-xs font-medium text-violet-800 dark:text-violet-200">
            <Upload className="h-3.5 w-3.5" />
            <span>Drop MP4, WebM, MP3, or GIF files here to import into your Gallery</span>
          </div>
        )}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-zinc-950 dark:text-white">
            {t.galleryTitle}
          </h2>

          <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-neutral-400 font-mono tabular-nums">
            <span>
              {allEntries.length} {allEntries.length === 1 ? 'file' : 'files'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(totalLocalStorageBytes)}</span>
            {freeStorageBytes !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span>{formatBytes(freeStorageBytes)} free</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <input
              ref={importInputRef}
              type="file"
              accept="video/*,audio/*,image/gif"
              multiple
              className="hidden"
              onChange={(e) => void handleImportFiles(e.target.files)}
            />
            <button
              type="button"
              disabled={isImporting}
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1 font-sans font-medium text-violet-700 dark:text-violet-400 hover:text-violet-800 dark:hover:text-violet-300 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {isImporting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>{isImporting ? t.importingLabel : t.importFilesBtn}</span>
            </button>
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
                      className="text-zinc-500 dark:text-neutral-400 hover:text-zinc-900 dark:hover:text-neutral-200"
                    >
                      {t.cancelBtn}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClear(true)}
                    className="font-sans font-medium text-zinc-500 dark:text-neutral-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                  >
                    {t.clearGallery}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Minimal Toolbar */}
        {allEntries.length > 0 && (
          <div className="mt-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="inline-flex flex-wrap items-center gap-1 rounded-md border border-zinc-200 dark:border-neutral-800 bg-zinc-100/80 dark:bg-neutral-950 p-1 self-start">
              {(
                [
                  { id: 'all', label: t.filterAll },
                  { id: 'favorites', label: t.filterFavorites },
                  { id: 'hd', label: t.filterHd },
                  { id: 'sd', label: t.filterSd },
                  { id: 'audio', label: t.filterAudio },
                ] as const
              ).map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`relative rounded-sm px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'text-zinc-950 dark:text-white'
                        : 'text-zinc-600 dark:text-neutral-400 hover:text-zinc-950 dark:hover:text-white'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="gallery-filter-pill"
                        transition={{ type: 'spring', stiffness: 450, damping: 36 }}
                        className="absolute inset-0 rounded-sm bg-white dark:bg-neutral-800 shadow-2xs"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full lg:w-auto">
              <div className="relative w-full sm:w-52">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400 dark:text-neutral-500" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t.searchPlaceholder}
                  aria-label={t.searchPlaceholder}
                  className="w-full rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] py-1.5 pr-3 pl-8 text-sm text-zinc-900 dark:text-neutral-100 placeholder:text-zinc-400 dark:placeholder:text-neutral-500 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
                />
              </div>

              <select
                value={selectedFolder}
                onChange={(e) => setSelectedFolder(e.target.value)}
                aria-label="Filter by folder"
                className="rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
              >
                <option value="all">{t.allFolders}</option>
                <option value="__none__">{t.noFolderOption}</option>
                {availableFolders.map((folderName) => (
                  <option key={folderName} value={folderName}>
                    {folderName}
                  </option>
                ))}
              </select>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortType)}
                aria-label="Sort saved videos"
                className="rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 focus:border-violet-600 dark:focus:border-violet-500 focus:outline-none"
              >
                <option value="newest">{t.sortNewest}</option>
                <option value="largest">{t.sortLargest}</option>
                <option value="title">{t.sortTitle}</option>
              </select>

              <button
                type="button"
                onClick={() => {
                  setSelectMode((prev) => {
                    if (prev) setSelectedIds([]);
                    return !prev;
                  });
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  selectMode
                    ? 'border-violet-500 bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300'
                    : 'border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] text-zinc-700 dark:text-neutral-200 hover:bg-zinc-50 dark:hover:bg-neutral-900'
                }`}
              >
                <CheckSquare className="h-3.5 w-3.5" />
                <span>{selectMode ? t.doneSelectBtn : t.selectModeBtn}</span>
              </button>
            </div>
          </div>
        )}

        {/* Bulk Multi-Select Toolbar */}
        {selectMode && filteredEntries.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] px-4 py-3">
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs font-semibold text-zinc-900 dark:text-white tabular-nums">
                {selectedIds.length} {t.selectedCountSuffix}
              </span>
              <button
                type="button"
                onClick={() => {
                  const visibleIds = filteredEntries.map((e) => e.id);
                  const allSelected =
                    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
                  setSelectedIds(allSelected ? [] : visibleIds);
                }}
                className="text-xs font-medium text-violet-700 dark:text-violet-400 hover:underline whitespace-nowrap shrink-0"
              >
                {t.selectAllBtn}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!videos.some((v) => selectedIds.includes(v.id))}
                onClick={handleBulkDownloadFiles}
                className="inline-flex items-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t.bulkSaveBtn}</span>
              </button>

              <button
                type="button"
                disabled={!videos.some((v) => selectedIds.includes(v.id)) || zipProgress !== null}
                onClick={() => void handleBulkExportZip()}
                className="inline-flex items-center gap-1.5 rounded-sm border border-violet-300 dark:border-violet-800/80 bg-violet-50 dark:bg-violet-950/40 px-2.5 py-1.5 text-xs font-semibold text-violet-800 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-950/70 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                {zipProgress !== null ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Archive className="h-3.5 w-3.5" />
                )}
                <span>
                  {zipProgress !== null ? `${t.zippingLabel} ${zipProgress}%` : t.exportZipBtn}
                </span>
              </button>

              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() => onBulkToggleFavorite(selectedIds, true)}
                className="inline-flex items-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 px-2.5 py-1.5 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-100 dark:hover:bg-neutral-900 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Star className="h-3.5 w-3.5 text-amber-500" />
                <span>{t.bulkFavoriteBtn}</span>
              </button>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (selectedIds.length === 0) return;
                  onBulkSetFolder(selectedIds, bulkFolderDraft);
                  setBulkFolderDraft('');
                }}
                className="inline-flex items-center gap-1.5"
              >
                <input
                  type="text"
                  maxLength={40}
                  disabled={selectedIds.length === 0}
                  value={bulkFolderDraft}
                  onChange={(e) => setBulkFolderDraft(e.target.value)}
                  placeholder={t.moveFolderPlaceholder}
                  className="w-36 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2.5 py-1 text-xs text-zinc-900 dark:text-neutral-100 disabled:opacity-40 focus:border-violet-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={selectedIds.length === 0 || !bulkFolderDraft.trim()}
                  className="rounded-sm bg-zinc-950 dark:bg-white px-2.5 py-1 text-xs font-semibold text-white dark:text-black disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  {t.saveName}
                </button>
              </form>

              <button
                type="button"
                disabled={selectedIds.length === 0}
                onClick={() => {
                  onBulkDelete(selectedIds);
                  setSelectedIds([]);
                }}
                className="inline-flex items-center gap-1.5 rounded-sm border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-2.5 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/70 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{t.bulkDeleteBtn}</span>
              </button>
            </div>
          </div>
        )}

        {/* Content */}
        {isLoading ? (
          <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] p-4"
              >
                <div className="aspect-video w-full animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
                <div className="mt-4 h-4 w-3/4 animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
                <div className="mt-2 h-3 w-1/2 animate-pulse rounded-sm bg-zinc-100 dark:bg-neutral-900" />
              </div>
            ))}
          </div>
        ) : allEntries.length === 0 ? (
          <div className="mt-8 flex flex-col items-center justify-center rounded-md border border-dashed border-zinc-300 dark:border-neutral-800 bg-white dark:bg-[#08080A] px-6 py-16 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-md border border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-neutral-950 text-zinc-500 dark:text-neutral-400">
              <Film className="h-5 w-5" />
            </div>
            <h3 className="mt-4 font-display text-lg font-semibold text-zinc-950 dark:text-white">
              {t.emptyTitle}
            </h3>
            <p className="mt-1.5 max-w-sm text-sm text-zinc-500 dark:text-neutral-400">
              {t.emptyDesc}
            </p>
            <button
              type="button"
              onClick={onFocusInput}
              className="mt-5 rounded-md bg-zinc-950 dark:bg-white px-5 py-2.5 text-xs font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 transition-colors"
            >
              {t.emptyCta}
            </button>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="mt-8 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] px-6 py-12 text-center">
            <p className="text-sm font-medium text-zinc-700 dark:text-neutral-300">{t.noMatch}</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setFilter('all');
                setSelectedFolder('all');
              }}
              className="mt-3 text-xs font-semibold text-violet-700 dark:text-violet-400 hover:underline"
            >
              {t.resetFilters}
            </button>
          </div>
        ) : (
          <div className="mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredEntries.map((entry, idx) => {
              const isEditing = editingId === entry.id;
              const isSelectedCard = selectMode && selectedIds.includes(entry.id);
              const toggleCardSelect = () => {
                setSelectedIds((prev) =>
                  prev.includes(entry.id)
                    ? prev.filter((id) => id !== entry.id)
                    : [...prev, entry.id],
                );
              };

              if (entry.kind === 'cloud') {
                const cloud = entry.cloud;
                return (
                  <motion.article
                    key={cloud.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.25, delay: Math.min(idx * 0.04, 0.24) }}
                    className={`group relative flex flex-col overflow-hidden rounded-md border bg-white dark:bg-[#08080A] transition-colors duration-150 ${
                      isSelectedCard
                        ? 'border-violet-600 dark:border-violet-500 ring-1 ring-violet-500/40'
                        : 'border-zinc-200 dark:border-neutral-800 hover:border-violet-500/60 dark:hover:border-violet-500/60'
                    }`}
                  >
                    {selectMode && (
                      <button
                        type="button"
                        onClick={toggleCardSelect}
                        aria-label={`Select ${cloud.title}`}
                        className="absolute top-2.5 left-2.5 z-20 rounded-sm bg-black/80 p-1.5 text-white hover:bg-black transition-colors"
                      >
                        {isSelectedCard ? (
                          <CheckSquare className="h-4 w-4 text-violet-400" />
                        ) : (
                          <Square className="h-4 w-4 text-neutral-300" />
                        )}
                      </button>
                    )}
                    <div className="relative aspect-video w-full overflow-hidden bg-gradient-to-br from-zinc-900 via-neutral-950 to-violet-950/50 dark:from-neutral-950 dark:via-black dark:to-violet-950/30">
                      <div className="flex h-full w-full flex-col items-center justify-center text-neutral-300 px-4 text-center">
                        <Cloud className="h-8 w-8 text-violet-400/90" />
                        <span className="mt-2 text-xs font-medium text-neutral-300 line-clamp-1">
                          {cloud.platform}
                        </span>
                      </div>
                      <div className="absolute right-3 bottom-3 left-3 flex items-center justify-between text-xs font-medium text-white/90">
                        <span className="font-mono">
                          {cloud.resolution} · {cloud.format}
                        </span>
                        {entry.durationSeconds !== null && (
                          <span className="font-mono tabular-nums">
                            {formatDuration(entry.durationSeconds)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-1 flex-col justify-between p-5">
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-[11px] font-semibold tracking-wide text-violet-600 dark:text-violet-400">
                            {t.cloudOnlyBadge}
                          </div>
                          <button
                            type="button"
                            onClick={() => onToggleFavorite(cloud.id, !entry.isFavorite)}
                            title={entry.isFavorite ? t.favoriteRemoveLabel : t.favoriteAddLabel}
                            aria-label={entry.isFavorite ? t.favoriteRemoveLabel : t.favoriteAddLabel}
                            className={`rounded-sm p-1 transition-colors shrink-0 ${
                              entry.isFavorite
                                ? 'text-amber-500 dark:text-amber-400'
                                : 'text-zinc-400 dark:text-neutral-500 hover:text-zinc-700 dark:hover:text-neutral-200'
                            }`}
                          >
                            <Star className={`h-3.5 w-3.5 ${entry.isFavorite ? 'fill-current' : ''}`} />
                          </button>
                        </div>
                        <h3 className="mt-1 font-display text-base font-semibold text-zinc-950 dark:text-neutral-100 line-clamp-2 leading-snug">
                          {cloud.title}
                        </h3>
                        <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500 dark:text-neutral-400">
                          <span>{cloud.platform}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{formatBytes(cloud.fileSize)}</span>
                          {entry.folder && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-zinc-700 dark:text-neutral-300">
                                {entry.folder}
                              </span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{formatSavedDate(cloud.downloadedAt)}</span>
                        </div>

                        {folderEditingId === cloud.id && (
                          <div className="mt-3 border-t border-zinc-100 dark:border-neutral-800 pt-3 space-y-2">
                            <div className="flex flex-wrap gap-1.5">
                              {PRESET_FOLDERS.map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => commitFolder(cloud.id, preset)}
                                  className={`rounded-sm border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                    entry.folder === preset
                                      ? 'border-violet-500 text-violet-700 dark:text-violet-300'
                                      : 'border-zinc-200 dark:border-neutral-800 text-zinc-600 dark:text-neutral-300 hover:border-zinc-300 dark:hover:border-neutral-700'
                                  }`}
                                >
                                  {preset}
                                </button>
                              ))}
                              {entry.folder && (
                                <button
                                  type="button"
                                  onClick={() => commitFolder(cloud.id, '')}
                                  className="rounded-sm border border-zinc-200 dark:border-neutral-800 px-2 py-0.5 text-[11px] text-zinc-500 hover:text-red-600 dark:hover:text-red-400"
                                >
                                  {t.clearQueueBtn}
                                </button>
                              )}
                            </div>
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                commitFolder(cloud.id, folderDraft);
                              }}
                              className="flex items-center gap-1.5"
                            >
                              <input
                                type="text"
                                maxLength={40}
                                value={folderDraft}
                                onChange={(e) => setFolderDraft(e.target.value)}
                                placeholder={t.customFolderPlaceholder}
                                className="w-full rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2 py-1 text-xs text-zinc-900 dark:text-neutral-100 focus:border-violet-500 focus:outline-none"
                              />
                              <button
                                type="submit"
                                aria-label={t.saveName}
                                className="rounded-sm bg-zinc-950 dark:bg-white p-1 text-white dark:text-black shrink-0"
                              >
                                <Check className="h-3.5 w-3.5" />
                              </button>
                            </form>
                          </div>
                        )}
                      </div>

                      <div className="mt-5 flex items-center justify-between gap-2 border-t border-zinc-100 dark:border-neutral-800 pt-4">
                        <button
                          type="button"
                          onClick={() => onRefetchCloudItem?.(cloud.sourceUrl)}
                          className="inline-flex items-center gap-1.5 rounded-sm bg-zinc-950 dark:bg-white px-3.5 py-2 text-xs font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>{t.refetchBtn}</span>
                        </button>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openFolderPicker(cloud.id, entry.folder)}
                            title={t.folderBtnLabel}
                            aria-label={t.folderBtnLabel}
                            className={`inline-flex items-center justify-center rounded-sm border p-2 transition-colors ${
                              entry.folder
                                ? 'border-violet-500/60 text-violet-700 dark:text-violet-300 bg-white dark:bg-neutral-950'
                                : 'border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-zinc-500 dark:text-neutral-400 hover:text-zinc-900 dark:hover:text-neutral-100'
                            }`}
                          >
                            <Folder className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDelete(cloud.id)}
                            aria-label={`Delete ${cloud.title}`}
                            className="inline-flex items-center justify-center rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-2 text-zinc-500 dark:text-neutral-400 hover:border-red-300 dark:hover:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/60 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </motion.article>
                );
              }

              const video = entry.local;
              return (
                <motion.article
                  key={video.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: Math.min(idx * 0.04, 0.24) }}
                  className={`group relative flex flex-col overflow-hidden rounded-md border bg-white dark:bg-[#08080A] transition-colors duration-150 ${
                    isSelectedCard
                      ? 'border-violet-600 dark:border-violet-500 ring-1 ring-violet-500/40'
                      : 'border-zinc-200 dark:border-neutral-800 hover:border-violet-500/60 dark:hover:border-violet-500/60'
                  }`}
                >
                  {selectMode && (
                    <button
                      type="button"
                      onClick={toggleCardSelect}
                      aria-label={`Select ${video.title}`}
                      className="absolute top-2.5 left-2.5 z-20 rounded-sm bg-black/80 p-1.5 text-white hover:bg-black transition-colors"
                    >
                      {isSelectedCard ? (
                        <CheckSquare className="h-4 w-4 text-violet-400" />
                      ) : (
                        <Square className="h-4 w-4 text-neutral-300" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => (selectMode ? toggleCardSelect() : onPlay(video))}
                    className="relative aspect-video w-full overflow-hidden bg-black text-left focus-visible:outline-2 focus-visible:outline-violet-600"
                  >
                    {video.thumbnailDataUrl ? (
                      <img
                        src={video.thumbnailDataUrl}
                        alt={video.title}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-neutral-950 text-neutral-300">
                        {entry.isAudio ? (
                          <Music className="h-8 w-8 text-violet-400" />
                        ) : (
                          <Film className="h-8 w-8 text-neutral-500" />
                        )}
                      </div>
                    )}

                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />

                    <div className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/95 backdrop-blur-md text-zinc-950 shadow-lg transition-transform duration-200 group-hover:scale-110">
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
                            className="w-full rounded-sm border border-violet-500 bg-white dark:bg-black px-2.5 py-1 text-sm font-medium text-zinc-950 dark:text-white focus:outline-none"
                          />
                          <button
                            type="submit"
                            aria-label={t.saveName}
                            className="rounded-sm bg-violet-600 p-1.5 text-white hover:bg-violet-500 shrink-0"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            aria-label={t.cancelBtn}
                            className="rounded-sm border border-zinc-200 dark:border-neutral-800 p-1.5 text-zinc-500 dark:text-neutral-400 hover:text-zinc-950 dark:hover:text-white shrink-0"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </form>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-display text-base font-semibold text-zinc-950 dark:text-neutral-100 line-clamp-2 leading-snug">
                            {video.title}
                          </h3>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => onToggleFavorite(video.id, !entry.isFavorite)}
                              title={entry.isFavorite ? t.favoriteRemoveLabel : t.favoriteAddLabel}
                              aria-label={entry.isFavorite ? t.favoriteRemoveLabel : t.favoriteAddLabel}
                              className={`rounded-sm p-1 transition-colors shrink-0 ${
                                entry.isFavorite
                                  ? 'text-amber-500 dark:text-amber-400'
                                  : 'text-zinc-400 dark:text-neutral-500 hover:bg-zinc-100 dark:hover:bg-neutral-900 hover:text-zinc-700 dark:hover:text-neutral-200'
                              }`}
                            >
                              <Star className={`h-3.5 w-3.5 ${entry.isFavorite ? 'fill-current' : ''}`} />
                            </button>
                            <button
                              type="button"
                              onClick={() => startEditing(video.id, video.title)}
                              title={t.renameTitle}
                              aria-label={t.renameTitle}
                              className="rounded-sm p-1 text-zinc-400 dark:text-neutral-500 hover:bg-zinc-100 dark:hover:bg-neutral-900 hover:text-zinc-700 dark:hover:text-neutral-200 transition-colors shrink-0"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500 dark:text-neutral-400">
                        <span>{video.platform}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{formatBytes(video.fileSize)}</span>
                        {entry.folder && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-zinc-700 dark:text-neutral-300">
                              {entry.folder}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{formatSavedDate(video.downloadedAt)}</span>
                      </div>

                      {folderEditingId === video.id && (
                        <div className="mt-3 border-t border-zinc-100 dark:border-neutral-800 pt-3 space-y-2">
                          <div className="flex flex-wrap gap-1.5">
                            {PRESET_FOLDERS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => commitFolder(video.id, preset)}
                                className={`rounded-sm border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                  entry.folder === preset
                                    ? 'border-violet-500 text-violet-700 dark:text-violet-300'
                                    : 'border-zinc-200 dark:border-neutral-800 text-zinc-600 dark:text-neutral-300 hover:border-zinc-300 dark:hover:border-neutral-700'
                                }`}
                              >
                                {preset}
                              </button>
                            ))}
                            {entry.folder && (
                              <button
                                type="button"
                                onClick={() => commitFolder(video.id, '')}
                                className="rounded-sm border border-zinc-200 dark:border-neutral-800 px-2 py-0.5 text-[11px] text-zinc-500 hover:text-red-600 dark:hover:text-red-400"
                              >
                                {t.clearQueueBtn}
                              </button>
                            )}
                          </div>
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              commitFolder(video.id, folderDraft);
                            }}
                            className="flex items-center gap-1.5"
                          >
                            <input
                              type="text"
                              maxLength={40}
                              value={folderDraft}
                              onChange={(e) => setFolderDraft(e.target.value)}
                              placeholder={t.customFolderPlaceholder}
                              className="w-full rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black px-2 py-1 text-xs text-zinc-900 dark:text-neutral-100 focus:border-violet-500 focus:outline-none"
                            />
                            <button
                              type="submit"
                              aria-label={t.saveName}
                              className="rounded-sm bg-zinc-950 dark:bg-white p-1 text-white dark:text-black shrink-0"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                          </form>
                        </div>
                      )}
                    </div>

                    <div className="mt-5 flex items-center justify-between gap-2 border-t border-zinc-100 dark:border-neutral-800 pt-4">
                      <button
                        type="button"
                        onClick={() => onPlay(video)}
                        className="inline-flex items-center gap-1.5 rounded-sm bg-zinc-950 dark:bg-white px-3.5 py-2 text-xs font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{t.playBtn}</span>
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openFolderPicker(video.id, entry.folder)}
                          title={t.folderBtnLabel}
                          aria-label={t.folderBtnLabel}
                          className={`inline-flex items-center justify-center rounded-sm border p-2 transition-colors ${
                            entry.folder
                              ? 'border-violet-500/60 text-violet-700 dark:text-violet-300 bg-white dark:bg-neutral-950'
                              : 'border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-zinc-500 dark:text-neutral-400 hover:text-zinc-900 dark:hover:text-neutral-100'
                          }`}
                        >
                          <Folder className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerBrowserFileDownload(video.blob, video.filename)}
                          className="inline-flex items-center gap-1.5 rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-3 py-2 text-xs font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-50 dark:hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>{t.saveFileBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(video.id)}
                          aria-label={`Delete ${video.title}`}
                          className="inline-flex items-center justify-center rounded-sm border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-2 text-zinc-500 dark:text-neutral-400 hover:border-red-300 dark:hover:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/60 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </motion.article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
