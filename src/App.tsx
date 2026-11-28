import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { MotionConfig } from 'motion/react';
import { AuthGate } from './components/AuthGate';
import { BrandLogo } from './components/BrandLogo';
import { CommandPalette } from './components/CommandPalette';
import { DownloaderWorkspace } from './components/DownloaderWorkspace';
import { Header } from './components/Header';
import { VideoGallery } from './components/VideoGallery';
import { VideoPlayerModal } from './components/VideoPlayerModal';
import {
  auth,
  deleteCloudDownloadMeta,
  ensureUserProfile,
  renameCloudDownloadTitle,
  signInWithGoogleAccount,
  signOutAccount,
  subscribeUserDownloads,
  subscribeUserProfile,
  syncSavedDownloadToCloud,
  updateCloudDownloadOrganization,
} from './lib/firebase';
import {
  clearAllSavedVideos,
  deleteSavedVideo,
  getAllSavedVideos,
  requestPersistentStorage,
  saveVideoToGallery,
  triggerBrowserFileDownload,
  updateSavedVideoOrganization,
  updateSavedVideoTitle,
} from './lib/galleryDb';
import { COPY } from './lib/i18n';
import type { CloudDownloadMeta, SavedVideoRecord, UserProfileRecord } from './types/video';

const THEME_STORAGE_KEY = 'clipvault_theme_v1';
const PROFILE_READY_KEY_PREFIX = 'clipvault_profile_ready_';

function hasCachedProfileReady(uid: string): boolean {
  try {
    return localStorage.getItem(`${PROFILE_READY_KEY_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

function setCachedProfileReady(uid: string, ready: boolean): void {
  try {
    if (ready) {
      localStorage.setItem(`${PROFILE_READY_KEY_PREFIX}${uid}`, '1');
    } else {
      localStorage.removeItem(`${PROFILE_READY_KEY_PREFIX}${uid}`);
    }
  } catch {
    // Ignore storage errors
  }
}

export default function App() {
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

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profileReady, setProfileReady] = useState(false);
  const [userProfile, setUserProfile] = useState<UserProfileRecord | null>(null);
  const [cloudDownloads, setCloudDownloads] = useState<CloudDownloadMeta[]>([]);
  const [cloudLoaded, setCloudLoaded] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [unauthorizedDomain, setUnauthorizedDomain] = useState<string | null>(null);
  const [pendingInspect, setPendingInspect] = useState<{ url: string; nonce: number } | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);

  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const signingInViaPopupRef = useRef(false);
  const backfilledIdsRef = useRef<Set<string>>(new Set());

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    if (!firebaseUser) return;
    const handleGlobalCmdK = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalCmdK);
    return () => window.removeEventListener('keydown', handleGlobalCmdK);
  }, [firebaseUser]);

  useEffect(() => {
    let active = true;
    void requestPersistentStorage();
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

  useEffect(() => {
    let cancelled = false;

    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);

      if (!user) {
        setProfileReady(false);
        setCloudLoaded(false);
        setUserProfile(null);
        setCloudDownloads([]);
        backfilledIdsRef.current.clear();
        return;
      }

      if (signingInViaPopupRef.current) {
        return;
      }

      const cached = hasCachedProfileReady(user.uid);
      if (cached) {
        setProfileReady(true);
      } else {
        setProfileReady(false);
      }

      void ensureUserProfile(user)
        .then(() => {
          setCachedProfileReady(user.uid, true);
          if (!cancelled) setProfileReady(true);
        })
        .catch((err) => {
          console.error('Failed to ensure profile:', err);
          if (!cancelled && !cached) {
            setAuthError(
              err instanceof Error ? err.message : 'Unable to verify your account profile.',
            );
          }
        });
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!authReady || !firebaseUser || !profileReady) {
      return;
    }

    const unsubProfile = subscribeUserProfile(
      firebaseUser.uid,
      (profile) => setUserProfile(profile),
      (err) => {
        console.error('Profile listener error:', err);
      },
    );

    const unsubDownloads = subscribeUserDownloads(
      firebaseUser.uid,
      (items) => {
        setCloudDownloads(items);
        setCloudLoaded(true);
      },
      (err) => {
        console.error('Downloads listener error:', err);
      },
    );

    return () => {
      unsubProfile();
      unsubDownloads();
    };
  }, [authReady, firebaseUser, profileReady]);

  useEffect(() => {
    if (!firebaseUser || !profileReady || isLoadingGallery || !cloudLoaded || savedVideos.length === 0) {
      return;
    }

    const cloudIds = new Set(cloudDownloads.map((item) => item.id));
    const missingFromCloud = savedVideos.filter(
      (video) => !cloudIds.has(video.id) && !backfilledIdsRef.current.has(video.id),
    );

    if (missingFromCloud.length === 0) return;

    for (const video of missingFromCloud) {
      backfilledIdsRef.current.add(video.id);
      void syncSavedDownloadToCloud(firebaseUser.uid, video).catch((err) => {
        backfilledIdsRef.current.delete(video.id);
        console.error('Backfill cloud sync failed:', err);
      });
    }
  }, [firebaseUser, profileReady, isLoadingGallery, cloudLoaded, savedVideos, cloudDownloads]);

  const handleSignInGoogle = async () => {
    if (authLoading) return;
    setAuthLoading(true);
    setAuthError(null);
    setUnauthorizedDomain(null);
    setAuthNotice(null);
    signingInViaPopupRef.current = true;

    try {
      const { user, isNewAccount } = await signInWithGoogleAccount();
      setCachedProfileReady(user.uid, true);
      setFirebaseUser(user);
      setProfileReady(true);

      if (isNewAccount) {
        setAuthNotice(COPY.accountCreatedWelcome);
      } else {
        const label = user.displayName || user.email || 'Google Account';
        setAuthNotice(`${COPY.signedInWelcome} ${label}`);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        // User closed popup intentionally
      } else if (code === 'auth/unauthorized-domain' || msg.includes('auth/unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : '';
        setUnauthorizedDomain(host || 'your deployed domain');
        setAuthError(
          'This domain is not yet authorized for Firebase Google Sign-In.',
        );
      } else if (code === 'auth/popup-blocked') {
        setAuthError(
          'Sign-in popup was blocked by your browser. Please allow popups and try again.',
        );
      } else if (code === 'auth/network-request-failed') {
        setAuthError(
          'Network error while connecting to Google Sign-In. Please check your connection and try again.',
        );
      } else {
        setAuthError(
          msg || 'Unable to sign in with Google right now.',
        );
      }
    } finally {
      signingInViaPopupRef.current = false;
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    setAuthError(null);
    setAuthNotice(null);
    if (firebaseUser) {
      setCachedProfileReady(firebaseUser.uid, false);
    }
    backfilledIdsRef.current.clear();
    try {
      await signOutAccount();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not sign out.');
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
    if (firebaseUser && profileReady) {
      backfilledIdsRef.current.add(record.id);
      void syncSavedDownloadToCloud(firebaseUser.uid, record).catch((err) => {
        backfilledIdsRef.current.delete(record.id);
        console.error('Cloud sync failed:', err);
      });
    }
  };

  const handleRenameVideo = async (id: string, newTitle: string) => {
    setSavedVideos((prev) =>
      prev.map((item) => (item.id === id ? { ...item, title: newTitle } : item)),
    );
    setActivePlayerRecord((prev) => (prev && prev.id === id ? { ...prev, title: newTitle } : prev));
    await updateSavedVideoTitle(id, newTitle).catch(() => {});

    if (firebaseUser && profileReady && cloudDownloads.some((item) => item.id === id)) {
      void renameCloudDownloadTitle(firebaseUser.uid, id, newTitle).catch((err) => {
        console.error('Cloud rename failed:', err);
      });
    }
  };

  const handleDeleteVideo = async (id: string) => {
    setSavedVideos((prev) => prev.filter((item) => item.id !== id));
    await deleteSavedVideo(id).catch(() => {});

    if (firebaseUser && profileReady && cloudDownloads.some((item) => item.id === id)) {
      void deleteCloudDownloadMeta(firebaseUser.uid, id).catch((err) => {
        console.error('Cloud delete failed:', err);
      });
    }
  };

  const handleToggleFavorite = async (id: string, nextValue: boolean) => {
    setSavedVideos((prev) =>
      prev.map((item) => (item.id === id ? { ...item, isFavorite: nextValue } : item)),
    );
    setCloudDownloads((prev) =>
      prev.map((item) => (item.id === id ? { ...item, isFavorite: nextValue } : item)),
    );
    await updateSavedVideoOrganization(id, { isFavorite: nextValue }).catch(() => {});

    if (firebaseUser && profileReady && cloudDownloads.some((item) => item.id === id)) {
      void updateCloudDownloadOrganization(firebaseUser.uid, id, { isFavorite: nextValue }).catch(
        (err) => {
          console.error('Cloud favorite sync failed:', err);
        },
      );
    }
  };

  const handleSetFolder = async (id: string, rawFolder: string) => {
    const cleanFolder = rawFolder.trim().slice(0, 40);
    setSavedVideos((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, folder: cleanFolder || undefined }
          : item,
      ),
    );
    setCloudDownloads((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, folder: cleanFolder || undefined }
          : item,
      ),
    );
    await updateSavedVideoOrganization(id, { folder: cleanFolder }).catch(() => {});

    if (firebaseUser && profileReady && cloudDownloads.some((item) => item.id === id)) {
      void updateCloudDownloadOrganization(firebaseUser.uid, id, { folder: cleanFolder }).catch(
        (err) => {
          console.error('Cloud folder sync failed:', err);
        },
      );
    }
  };

  const handleClearAll = async () => {
    setSavedVideos([]);
    await clearAllSavedVideos().catch(() => {});
  };

  const handleBulkDelete = async (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setSavedVideos((prev) => prev.filter((item) => !idSet.has(item.id)));
    await Promise.all(ids.map((id) => deleteSavedVideo(id).catch(() => {})));

    if (firebaseUser && profileReady) {
      const cloudIds = new Set(cloudDownloads.map((item) => item.id));
      for (const id of ids) {
        if (cloudIds.has(id)) {
          void deleteCloudDownloadMeta(firebaseUser.uid, id).catch((err) => {
            console.error('Cloud bulk delete failed:', err);
          });
        }
      }
    }
  };

  const handleBulkToggleFavorite = async (ids: string[], nextValue: boolean) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    setSavedVideos((prev) =>
      prev.map((item) => (idSet.has(item.id) ? { ...item, isFavorite: nextValue } : item)),
    );
    setCloudDownloads((prev) =>
      prev.map((item) => (idSet.has(item.id) ? { ...item, isFavorite: nextValue } : item)),
    );
    await Promise.all(
      ids.map((id) => updateSavedVideoOrganization(id, { isFavorite: nextValue }).catch(() => {})),
    );

    if (firebaseUser && profileReady) {
      const cloudIds = new Set(cloudDownloads.map((item) => item.id));
      for (const id of ids) {
        if (cloudIds.has(id)) {
          void updateCloudDownloadOrganization(firebaseUser.uid, id, {
            isFavorite: nextValue,
          }).catch((err) => {
            console.error('Cloud bulk favorite sync failed:', err);
          });
        }
      }
    }
  };

  const handleBulkSetFolder = async (ids: string[], rawFolder: string) => {
    if (ids.length === 0) return;
    const cleanFolder = rawFolder.trim().slice(0, 40);
    const idSet = new Set(ids);
    setSavedVideos((prev) =>
      prev.map((item) =>
        idSet.has(item.id) ? { ...item, folder: cleanFolder || undefined } : item,
      ),
    );
    setCloudDownloads((prev) =>
      prev.map((item) =>
        idSet.has(item.id) ? { ...item, folder: cleanFolder || undefined } : item,
      ),
    );
    await Promise.all(
      ids.map((id) => updateSavedVideoOrganization(id, { folder: cleanFolder }).catch(() => {})),
    );

    if (firebaseUser && profileReady) {
      const cloudIds = new Set(cloudDownloads.map((item) => item.id));
      for (const id of ids) {
        if (cloudIds.has(id)) {
          void updateCloudDownloadOrganization(firebaseUser.uid, id, {
            folder: cleanFolder,
          }).catch((err) => {
            console.error('Cloud bulk folder sync failed:', err);
          });
        }
      }
    }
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

  const handleRefetchCloudItem = (sourceUrl: string) => {
    setPendingInspect({ url: sourceUrl, nonce: Date.now() });
    scrollToSection('downloader');
  };

  const handleImportRecords = async (records: SavedVideoRecord[]) => {
    for (const record of records) {
      try {
        await saveVideoToGallery(record);
        handleVideoSaved(record);
      } catch (err) {
        console.error('Failed to import local media record:', err);
      }
    }
  };

  const activePlayerIndex = useMemo(() => {
    if (!activePlayerRecord) return -1;
    return savedVideos.findIndex((v) => v.id === activePlayerRecord.id);
  }, [activePlayerRecord, savedVideos]);

  const hasPrevVideo = activePlayerIndex > 0;
  const hasNextVideo = activePlayerIndex >= 0 && activePlayerIndex < savedVideos.length - 1;

  const handlePlayPrevVideo = () => {
    if (hasPrevVideo) {
      setActivePlayerRecord(savedVideos[activePlayerIndex - 1]);
    }
  };

  const handlePlayNextVideo = () => {
    if (hasNextVideo) {
      setActivePlayerRecord(savedVideos[activePlayerIndex + 1]);
    }
  };

  const totalUniqueSavedCount = useMemo(() => {
    const ids = new Set(savedVideos.map((v) => v.id));
    for (const item of cloudDownloads) {
      ids.add(item.id);
    }
    return ids.size;
  }, [savedVideos, cloudDownloads]);

  const handleExportBackupJson = () => {
    const localIds = new Set(savedVideos.map((v) => v.id));
    const manifest = {
      exportedAt: new Date().toISOString(),
      app: 'ClipVault',
      totalItems: totalUniqueSavedCount,
      items: [
        ...savedVideos.map((v) => ({
          id: v.id,
          title: v.title,
          platform: v.platform,
          sourceUrl: v.sourceUrl,
          resolution: v.resolution,
          format: v.format,
          fileSize: v.fileSize,
          durationSeconds: v.durationSeconds,
          folder: v.folder || null,
          isFavorite: Boolean(v.isFavorite),
          downloadedAt: v.downloadedAt,
          storage: 'local+cloud',
        })),
        ...cloudDownloads
          .filter((c) => !localIds.has(c.id))
          .map((c) => ({
            id: c.id,
            title: c.title,
            platform: c.platform,
            sourceUrl: c.sourceUrl,
            resolution: c.resolution,
            format: c.format,
            fileSize: c.fileSize,
            durationSeconds: c.durationSeconds ?? null,
            folder: c.folder || null,
            isFavorite: Boolean(c.isFavorite),
            downloadedAt: c.downloadedAt,
            storage: 'cloud',
          })),
      ],
    };
    const jsonBlob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
    const stamp = new Date().toISOString().slice(0, 10);
    triggerBrowserFileDownload(jsonBlob, `clipvault-library-backup-${stamp}.json`);
  };

  return (
    <MotionConfig reducedMotion="user">
      {!authReady || (firebaseUser && !profileReady) ? (
        <div className="min-h-screen flex items-center justify-center bg-white dark:bg-black transition-colors">
          <div className="flex flex-col items-center gap-3">
            <BrandLogo size={44} />
            <span className="font-display text-base font-bold tracking-tight text-zinc-700 dark:text-neutral-300">
              ClipVault
            </span>
          </div>
        </div>
      ) : !firebaseUser ? (
        <AuthGate
          theme={theme}
          authLoading={authLoading}
          authError={authError}
          unauthorizedDomain={unauthorizedDomain}
          onChangeTheme={handleChangeTheme}
          onSignInGoogle={handleSignInGoogle}
        />
      ) : (
        <div className="min-h-screen flex flex-col bg-white dark:bg-black text-slate-900 dark:text-neutral-100 transition-colors">
          <Header
            savedCount={totalUniqueSavedCount}
            theme={theme}
            user={firebaseUser}
            profile={userProfile}
            authReady={authReady}
            authLoading={authLoading}
            onChangeTheme={handleChangeTheme}
            onSignInGoogle={handleSignInGoogle}
            onSignOut={handleSignOut}
            onJumpToDownloader={() => scrollToSection('downloader')}
            onJumpToGallery={() => scrollToSection('gallery')}
            onOpenCommandPalette={() => setCommandOpen(true)}
          />

          <main className="flex-1">
            <DownloaderWorkspace
              onVideoSaved={handleVideoSaved}
              onPlaySavedVideo={(record) => setActivePlayerRecord(record)}
              inputRef={urlInputRef}
              externalInspectRequest={pendingInspect}
              authNotice={authNotice}
              authError={authError}
              onDismissAuthNotice={() => setAuthNotice(null)}
              onDismissAuthError={() => setAuthError(null)}
            />

            <VideoGallery
              videos={savedVideos}
              cloudItems={cloudDownloads}
              isLoading={isLoadingGallery}
              onPlay={(record) => setActivePlayerRecord(record)}
              onRename={handleRenameVideo}
              onToggleFavorite={handleToggleFavorite}
              onSetFolder={handleSetFolder}
              onBulkToggleFavorite={handleBulkToggleFavorite}
              onBulkSetFolder={handleBulkSetFolder}
              onBulkDelete={handleBulkDelete}
              onImportRecords={handleImportRecords}
              onDelete={handleDeleteVideo}
              onClearAll={handleClearAll}
              onFocusInput={handleFocusInput}
              onRefetchCloudItem={handleRefetchCloudItem}
            />
          </main>

          <footer className="border-t border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black transition-colors">
            <div className="mx-auto flex max-w-[1140px] flex-col sm:flex-row items-center justify-between gap-4 border-x border-zinc-200/80 dark:border-neutral-800/80 px-6 sm:px-10 py-6 text-xs text-zinc-500 dark:text-neutral-400">
              <div className="inline-flex items-center gap-2 font-medium text-zinc-700 dark:text-neutral-200">
                <BrandLogo size={18} />
                <span>ClipVault</span>
              </div>
              <span>Download only content you own or have permission to save.</span>
            </div>
          </footer>

          <VideoPlayerModal
            record={activePlayerRecord}
            hasPrev={hasPrevVideo}
            hasNext={hasNextVideo}
            onPrev={handlePlayPrevVideo}
            onNext={handlePlayNextVideo}
            onSaveConverted={(rec) => handleImportRecords([rec])}
            onClose={() => setActivePlayerRecord(null)}
            onDelete={handleDeleteVideo}
          />

          <CommandPalette
            open={commandOpen}
            theme={theme}
            videos={savedVideos}
            cloudItems={cloudDownloads}
            onClose={() => setCommandOpen(false)}
            onPlayVideo={(rec) => setActivePlayerRecord(rec)}
            onRefetchCloud={handleRefetchCloudItem}
            onFocusDownloader={handleFocusInput}
            onJumpToGallery={() => scrollToSection('gallery')}
            onToggleTheme={() => handleChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            onExportBackupJson={handleExportBackupJson}
          />
        </div>
      )}
    </MotionConfig>
  );
}
