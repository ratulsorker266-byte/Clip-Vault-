import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Cloud,
  Download,
  Film,
  FolderOpen,
  Moon,
  Play,
  Search,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { formatBytes } from '../lib/formatters';
import type { CloudDownloadMeta, SavedVideoRecord } from '../types/video';

interface CommandPaletteProps {
  open: boolean;
  theme: 'light' | 'dark';
  videos: SavedVideoRecord[];
  cloudItems: CloudDownloadMeta[];
  onClose: () => void;
  onPlayVideo: (record: SavedVideoRecord) => void;
  onRefetchCloud: (sourceUrl: string) => void;
  onFocusDownloader: () => void;
  onJumpToGallery: () => void;
  onToggleTheme: () => void;
  onExportBackupJson: () => void;
}

type CommandEntry =
  | {
      id: string;
      kind: 'action';
      label: string;
      hint: string;
      icon: 'downloader' | 'gallery' | 'theme' | 'backup';
      run: () => void;
    }
  | {
      id: string;
      kind: 'local';
      label: string;
      hint: string;
      record: SavedVideoRecord;
    }
  | {
      id: string;
      kind: 'cloud';
      label: string;
      hint: string;
      cloud: CloudDownloadMeta;
    };

export function CommandPalette({
  open,
  theme,
  videos,
  cloudItems,
  onClose,
  onPlayVideo,
  onRefetchCloud,
  onFocusDownloader,
  onJumpToGallery,
  onToggleTheme,
  onExportBackupJson,
}: CommandPaletteProps) {
  const [queryText, setQueryText] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQueryText('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const entries = useMemo<CommandEntry[]>(() => {
    const q = queryText.trim().toLowerCase();
    const localIds = new Set(videos.map((v) => v.id));

    const actions: CommandEntry[] = [
      {
        id: 'act-downloader',
        kind: 'action',
        label: 'Paste & Analyze Video or PDF Link',
        hint: 'Jump to input',
        icon: 'downloader',
        run: () => {
          onClose();
          onFocusDownloader();
        },
      },
      {
        id: 'act-gallery',
        kind: 'action',
        label: 'Open Saved Gallery',
        hint: `${videos.length} offline files`,
        icon: 'gallery',
        run: () => {
          onClose();
          onJumpToGallery();
        },
      },
      {
        id: 'act-theme',
        kind: 'action',
        label: theme === 'dark' ? 'Switch to Day Mode' : 'Switch to Night Mode',
        hint: 'Appearance',
        icon: 'theme',
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        id: 'act-backup',
        kind: 'action',
        label: 'Export Library Backup (.json)',
        hint: 'Download metadata & links',
        icon: 'backup',
        run: () => {
          onExportBackupJson();
          onClose();
        },
      },
    ];

    const localEntries: CommandEntry[] = videos.map((v) => ({
      id: `local-${v.id}`,
      kind: 'local',
      label: v.title,
      hint: `${v.resolution} ${v.format} · ${formatBytes(v.fileSize)}${v.folder ? ` · ${v.folder}` : ''}`,
      record: v,
    }));

    const cloudEntries: CommandEntry[] = cloudItems
      .filter((c) => !localIds.has(c.id))
      .map((c) => ({
        id: `cloud-${c.id}`,
        kind: 'cloud',
        label: c.title,
        hint: `${c.platform} · Cloud history`,
        cloud: c,
      }));

    const combined = [...localEntries, ...cloudEntries, ...actions];
    if (!q) {
      return [...actions, ...localEntries.slice(0, 6), ...cloudEntries.slice(0, 4)];
    }
    return combined
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q),
      )
      .slice(0, 12);
  }, [
    queryText,
    videos,
    cloudItems,
    theme,
    onClose,
    onFocusDownloader,
    onJumpToGallery,
    onToggleTheme,
    onExportBackupJson,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [entries.length, queryText]);

  const safeActiveIndex =
    entries.length > 0 ? Math.min(activeIndex, entries.length - 1) : 0;

  const executeEntry = (entry: CommandEntry | undefined) => {
    if (!entry) return;
    if (entry.kind === 'action') {
      entry.run();
    } else if (entry.kind === 'local') {
      onClose();
      onPlayVideo(entry.record);
    } else {
      onClose();
      onRefetchCloud(entry.cloud.sourceUrl);
    }
  };

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (entries.length > 0 ? (prev + 1) % entries.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          entries.length > 0 ? (prev - 1 + entries.length) % entries.length : 0,
        );
      } else if (e.key === 'Enter') {
        e.preventDefault();
        executeEntry(entries[safeActiveIndex]);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="cmd-palette-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          role="dialog"
          aria-modal="true"
          aria-label="Quick Command Palette"
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 px-4 pt-20 backdrop-blur-xs"
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.985 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="w-full max-w-xl overflow-hidden rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] shadow-2xl"
          >
            <div className="flex items-center gap-3 border-b border-zinc-200 dark:border-neutral-800 px-4 py-3">
              <Search className="h-4 w-4 text-zinc-400 dark:text-neutral-500 shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="Search saved videos, cloud history, or actions..."
                aria-label="Search commands and saved videos"
                className="w-full bg-transparent text-sm text-zinc-950 dark:text-white placeholder:text-zinc-400 dark:placeholder:text-neutral-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close command palette"
                className="rounded-sm p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-zinc-100 dark:divide-neutral-900">
              {entries.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-zinc-500 dark:text-neutral-400">
                  No matching videos or commands.
                </div>
              ) : (
                entries.map((entry, idx) => {
                  const isActive = idx === safeActiveIndex;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => executeEntry(entry)}
                      className={`flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors ${
                        isActive
                          ? 'bg-violet-50 dark:bg-violet-950/40 text-zinc-950 dark:text-white'
                          : 'text-zinc-700 dark:text-neutral-300 hover:bg-zinc-50 dark:hover:bg-neutral-900/60'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {entry.kind === 'local' ? (
                          <Play className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                        ) : entry.kind === 'cloud' ? (
                          <Cloud className="h-3.5 w-3.5 text-zinc-400 dark:text-neutral-500 shrink-0" />
                        ) : entry.icon === 'downloader' ? (
                          <Sparkles className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                        ) : entry.icon === 'gallery' ? (
                          <FolderOpen className="h-3.5 w-3.5 text-zinc-400 dark:text-neutral-500 shrink-0" />
                        ) : entry.icon === 'theme' ? (
                          theme === 'dark' ? (
                            <Sun className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          ) : (
                            <Moon className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                          )
                        ) : (
                          <Download className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        )}
                        <span className="truncate text-xs font-medium">{entry.label}</span>
                      </div>

                      <span className="font-mono text-[11px] text-zinc-400 dark:text-neutral-500 whitespace-nowrap shrink-0">
                        {entry.hint}
                      </span>
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between border-t border-zinc-200 dark:border-neutral-800 bg-zinc-50 dark:bg-black px-4 py-2 text-[11px] font-mono text-zinc-500 dark:text-neutral-500">
              <span className="inline-flex items-center gap-1.5">
                <Film className="h-3 w-3" />
                <span>↑↓ Navigate · Enter Open · Esc Close</span>
              </span>
              <span>⌘K</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
