import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronDown, LogOut, Moon, Search, ShieldCheck, Sun } from 'lucide-react';
import type { User } from 'firebase/auth';
import { COPY } from '../lib/i18n';
import type { UserProfileRecord } from '../types/video';
import { BrandLogo } from './BrandLogo';
import { GoogleMark } from './GoogleMark';

interface HeaderProps {
  savedCount: number;
  theme: 'light' | 'dark';
  user: User | null;
  profile: UserProfileRecord | null;
  authReady: boolean;
  authLoading: boolean;
  onChangeTheme: (theme: 'light' | 'dark') => void;
  onSignInGoogle: () => void;
  onSignOut: () => void;
  onJumpToDownloader: () => void;
  onJumpToGallery: () => void;
  onOpenCommandPalette?: () => void;
}

export function Header({
  savedCount,
  theme,
  user,
  profile,
  authReady,
  authLoading,
  onChangeTheme,
  onSignInGoogle,
  onSignOut,
  onJumpToDownloader,
  onJumpToGallery,
  onOpenCommandPalette,
}: HeaderProps) {
  const t = COPY;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [menuOpen]);

  const displayName =
    profile?.displayName || user?.displayName || user?.email?.split('@')[0] || 'Account';
  const shortName = displayName.split(' ')[0];
  const initials = displayName.slice(0, 1).toUpperCase();

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200 dark:border-neutral-800 bg-white/90 dark:bg-black/90 backdrop-blur-xl transition-colors">
      <div className="mx-auto flex max-w-[1140px] items-center justify-between gap-6 border-x border-zinc-200/80 dark:border-neutral-800/80 px-6 sm:px-8 py-3">
        <a
          href="#downloader"
          onClick={(e) => {
            e.preventDefault();
            onJumpToDownloader();
          }}
          className="inline-flex items-center gap-3 font-display text-[1.18rem] font-bold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-violet-500"
        >
          <BrandLogo size={34} />
          <span>ClipVault</span>
        </a>

        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-8 text-sm font-medium text-zinc-600 dark:text-neutral-400"
        >
          <a
            href="#downloader"
            onClick={(e) => {
              e.preventDefault();
              onJumpToDownloader();
            }}
            className="py-1 hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            {t.navDownloader}
          </a>
          <a
            href="#gallery"
            onClick={(e) => {
              e.preventDefault();
              onJumpToGallery();
            }}
            className="inline-flex items-center gap-1.5 py-1 hover:text-zinc-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <span>{t.navGallery}</span>
            <span className="font-mono text-xs text-zinc-400 dark:text-neutral-500 tabular-nums">
              ({savedCount})
            </span>
          </a>
        </nav>

        <div className="flex items-center gap-2 shrink-0" ref={menuRef}>
          {user && onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              title="Quick Search (Ctrl+K / ⌘K)"
              aria-label="Open Quick Command Palette"
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-2.5 text-xs font-medium text-zinc-600 dark:text-neutral-300 hover:bg-zinc-50 dark:hover:bg-neutral-900 hover:text-zinc-950 dark:hover:text-white transition-colors shrink-0"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.commandSearchHint}</span>
              <span className="hidden md:inline font-mono text-[10px] text-zinc-400 dark:text-neutral-500">
                ⌘K
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to Day mode' : 'Switch to Night mode'}
            title={theme === 'dark' ? 'Day mode' : 'Night mode'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-zinc-600 dark:text-neutral-300 hover:bg-zinc-50 dark:hover:bg-neutral-900 hover:text-zinc-950 dark:hover:text-white transition-colors shrink-0"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          {!authReady ? (
            <div className="h-8 w-28 animate-pulse rounded-md bg-zinc-100 dark:bg-neutral-900" />
          ) : user ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                aria-expanded={menuOpen}
                className="inline-flex h-8 items-center gap-2 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-2.5 text-xs font-medium text-zinc-900 dark:text-neutral-100 hover:bg-zinc-50 dark:hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500"
              >
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={displayName}
                    referrerPolicy="no-referrer"
                    className="h-5 w-5 rounded-full object-cover"
                  />
                ) : (
                  <span className="flex h-5 w-5 items-center justify-center rounded-full bg-violet-600 text-[11px] font-semibold text-white">
                    {initials}
                  </span>
                )}
                <span className="hidden sm:inline max-w-[100px] truncate">{shortName}</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-zinc-400 dark:text-neutral-500 transition-transform duration-150 ${
                    menuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <AnimatePresence>
                {menuOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.98 }}
                    transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute right-0 mt-2 w-60 origin-top-right overflow-hidden rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-black p-1.5 shadow-xl dark:shadow-[0_18px_48px_rgba(0,0,0,0.95)]"
                  >
                    <div className="px-3 py-2.5 border-b border-zinc-100 dark:border-neutral-800">
                      <div className="text-sm font-semibold text-zinc-950 dark:text-white truncate">
                        {displayName}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-neutral-400 truncate">
                        {user.email}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-xs text-zinc-500 dark:text-neutral-400">
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>Synced</span>
                        </span>
                        <span className="font-mono tabular-nums">
                          {profile?.totalDownloads ?? 0} {t.syncedDownloadsLabel}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onSignOut();
                      }}
                      className="mt-1 flex w-full items-center gap-2 rounded-sm px-3 py-2 text-left text-xs font-medium text-zinc-700 dark:text-neutral-300 hover:bg-red-50 dark:hover:bg-red-950/50 hover:text-red-700 dark:hover:text-red-300 transition-colors"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>{t.signOut}</span>
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ) : (
            <button
              type="button"
              disabled={authLoading}
              onClick={onSignInGoogle}
              className="inline-flex h-8 items-center gap-2 rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-3 text-xs font-medium text-zinc-900 dark:text-white hover:bg-zinc-50 dark:hover:bg-neutral-900 transition-colors whitespace-nowrap shrink-0"
            >
              <GoogleMark size={15} />
              <span>{authLoading ? t.signingIn : t.signInGoogle}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
