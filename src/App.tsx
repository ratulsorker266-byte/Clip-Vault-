import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BrandLogo } from './components/BrandLogo';
import { DownloaderWorkspace } from './components/DownloaderWorkspace';
import { Header } from './components/Header';
import { VideoGallery } from './components/VideoGallery';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import {
  clearAllSavedVideos,
  deleteSavedVideo,
  getAllSavedVideos,
  updateSavedVideoTitle,
} from './lib/galleryDb';
import type { AppLocale } from './lib/i18n';
import type { SavedVideoRecord } from './types/video';

const LOCALE_STORAGE_KEY = 'clipvault_locale_v1';
const THEME_STORAGE_KEY = 'clipvault_theme_v1';

export default function App() {
  const [locale, setLocale] = useState<AppLocale>(() => {
    try {
      const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
      return saved === 'bn' ? 'bn' : 'en';
    } catch {
      return 'en';
    }
  });

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
      return 'light';
    } catch {
      return 'light';
    }
  });

  const [savedVideos, setSavedVideos] = useState<SavedVideoRecord[]>([]);
  const [isLoadingGallery, setIsLoadingGallery] = useState(true);
  const [activePlayerRecord, setActivePlayerRecord] = useState<SavedVideoRecord | null>(null);

  const urlInputRef = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    let active = true;
    getAllSavedVideos()
      .then((items) => {
        if (active) setSavedVideos(items);
      })
      .catch(() => {
        if (active) setSavedVideos([]);
      })
      .finally(() => {
        if (active) setIsLoadingGallery(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const handleChangeLocale = (next: AppLocale) => {
    setLocale(next);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  const handleChangeTheme = (next: 'light' | 'dark') => {
    setTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  };

  const handleVideoSaved = (record: SavedVideoRecord) => {
    setSavedVideos((prev) => [record, ...prev.filter((item) => item.id !== record.id)]);
  };

  const handleRenameVideo = async (id: string, newTitle: string) => {
    setSavedVideos((prev) =>
      prev.map((item) => (item.id === id ? { ...item, title: newTitle } : item)),
    );
    setActivePlayerRecord((prev) => (prev && prev.id === id ? { ...prev, title: newTitle } : prev));
    await updateSavedVideoTitle(id, newTitle).catch(() => {});
  };

  const handleDeleteVideo = async (id: string) => {
    setSavedVideos((prev) => prev.filter((item) => item.id !== id));
    await deleteSavedVideo(id).catch(() => {});
  };

  const handleClearAll = async () => {
    setSavedVideos([]);
    await clearAllSavedVideos().catch(() => {});
  };

  const scrollToSection = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const handleFocusInput = () => {
    scrollToSection('downloader');
    window.setTimeout(() => {
      urlInputRef.current?.focus();
    }, 250);
  };

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-black text-slate-900 dark:text-neutral-100 transition-colors">
      <Header
        savedCount={savedVideos.length}
        locale={locale}
        onJumpToDownloader={() => scrollToSection('downloader')}
        onJumpToGallery={() => scrollToSection('gallery')}
      />

      <main className="flex-1">
        <DownloaderWorkspace
          locale={locale}
          theme={theme}
          onChangeTheme={handleChangeTheme}
          onVideoSaved={handleVideoSaved}
          onPlaySavedVideo={(record) => setActivePlayerRecord(record)}
          inputRef={urlInputRef}
        />

        <VideoGallery
          locale={locale}
          videos={savedVideos}
          isLoading={isLoadingGallery}
          onPlay={(record) => setActivePlayerRecord(record)}
          onRename={handleRenameVideo}
          onDelete={handleDeleteVideo}
          onClearAll={handleClearAll}
          onFocusInput={handleFocusInput}
        />
      </main>

      <footer className="border-t border-slate-200/80 dark:border-neutral-800 bg-white dark:bg-black transition-colors">
        <div className="mx-auto flex max-w-[1120px] flex-col sm:flex-row items-center justify-between gap-4 px-6 sm:px-8 py-8 text-xs text-slate-500 dark:text-neutral-400">
          <div className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-neutral-200">
            <BrandLogo size={20} />
            <span>ClipVault · Video Downloader &amp; Saved Gallery</span>
          </div>

          <div className="flex items-center gap-4">
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-950 p-0.5">
              <button
                type="button"
                onClick={() => handleChangeLocale('en')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  locale === 'en'
                    ? 'bg-white dark:bg-neutral-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => handleChangeLocale('bn')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  locale === 'bn'
                    ? 'bg-white dark:bg-neutral-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                বাংলা
              </button>
            </div>
            <span className="hidden sm:inline text-slate-300 dark:text-neutral-800">|</span>
            <span>Download only content you own or have permission to save.</span>
          </div>
        </div>
      </footer>

      <VideoPlayerModal
        record={activePlayerRecord}
        onClose={() => setActivePlayerRecord(null)}
        onDelete={handleDeleteVideo}
      />
    </div>
  );
}
