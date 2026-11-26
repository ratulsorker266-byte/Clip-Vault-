import { useEffect, useRef, useState } from 'react';
import { BrandLogo } from './components/BrandLogo';
import { DownloaderWorkspace } from './components/DownloaderWorkspace';
import { Header } from './components/Header';
import { SupportedPlatformsSection } from './components/SupportedPlatformsSection';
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

export default function App() {
  const [locale, setLocale] = useState<AppLocale>(() => {
    try {
      const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
      return saved === 'bn' ? 'bn' : 'en';
    } catch {
      return 'en';
    }
  });

  const [savedVideos, setSavedVideos] = useState<SavedVideoRecord[]>([]);
  const [isLoadingGallery, setIsLoadingGallery] = useState(true);
  const [activePlayerRecord, setActivePlayerRecord] = useState<SavedVideoRecord | null>(null);

  const urlInputRef = useRef<HTMLInputElement | null>(null);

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

  const handleVideoSaved = (record: SavedVideoRecord) => {
    setSavedVideos((prev) => [record, ...prev.filter((item) => item.id !== record.id)]);
  };

  const handleRenameVideo = async (id: string, newTitle: string) => {
    setSavedVideos((prev) =>
      prev.map((item) => (item.id === id ? { ...item, title: newTitle } : item)),
    );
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
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Header
        savedCount={savedVideos.length}
        locale={locale}
        onJumpToDownloader={() => scrollToSection('downloader')}
        onJumpToGallery={() => scrollToSection('gallery')}
      />

      <main className="flex-1">
        <DownloaderWorkspace
          locale={locale}
          onChangeLocale={handleChangeLocale}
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

        <SupportedPlatformsSection locale={locale} />
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1200px] flex-col sm:flex-row items-center justify-between gap-4 px-6 py-6 text-xs text-slate-500">
          <div className="inline-flex items-center gap-2 font-medium text-slate-700">
            <BrandLogo size={20} />
            <span>ClipVault · Universal Video Downloader &amp; Offline Gallery</span>
          </div>
          <span>Download only content you own or have permission to save.</span>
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
