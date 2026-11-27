import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { MotionConfig } from 'motion/react';
import { AuthGate } from './components/AuthGate';
import { BrandLogo } from './components/BrandLogo';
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
} from './lib/firebase';
import {
  clearAllSavedVideos,
  deleteSavedVideo,
  getAllSavedVideos,
  requestPersistentStorage,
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

  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const signingInViaPopupRef = useRef(false);
  const backfilledIdsRef = useRef<Set<string>>(new Set());

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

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

  const handleRefetchCloudItem = (sourceUrl: string) => {
    setPendingInspect({ url: sourceUrl, nonce: Date.now() });
    scrollToSection('downloader');
  };

  const totalUniqueSavedCount = useMemo(() => {
    const ids = new Set(savedVideos.map((v) => v.id));
    for (const item of cloudDownloads) {
      ids.add(item.id);
    }
    return ids.size;
  }, [savedVideos, cloudDownloads]);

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
            onClose={() => setActivePlayerRecord(null)}
            onDelete={handleDeleteVideo}
          />
        </div>
      )}
    </MotionConfig>
  );
}
