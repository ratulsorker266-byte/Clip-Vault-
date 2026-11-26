import { COPY, type AppLocale } from '../lib/i18n';
import { BrandLogo } from './BrandLogo';

interface HeaderProps {
  savedCount: number;
  locale: AppLocale;
  onJumpToDownloader: () => void;
  onJumpToGallery: () => void;
}

export function Header({
  savedCount,
  locale,
  onJumpToDownloader,
  onJumpToGallery,
}: HeaderProps) {
  const t = COPY[locale];

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/80 dark:border-neutral-800 bg-white/90 dark:bg-black/90 backdrop-blur-md transition-colors">
      <div className="mx-auto flex max-w-[1120px] items-center justify-between gap-8 px-6 sm:px-8 py-4">
        <a
          href="#downloader"
          onClick={(e) => {
            e.preventDefault();
            onJumpToDownloader();
          }}
          className="inline-flex items-center gap-2.5 font-display text-xl font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-600"
        >
          <BrandLogo size={28} />
          <span>ClipVault</span>
        </a>

        <nav
          aria-label="Primary navigation"
          className="hidden sm:flex items-center gap-8 text-sm font-medium text-slate-600 dark:text-neutral-300"
        >
          <a
            href="#downloader"
            onClick={(e) => {
              e.preventDefault();
              onJumpToDownloader();
            }}
            className="py-1 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            {t.navDownloader}
          </a>
          <a
            href="#gallery"
            onClick={(e) => {
              e.preventDefault();
              onJumpToGallery();
            }}
            className="py-1 hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            {t.navGallery}
          </a>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onJumpToGallery}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 dark:hover:bg-sky-500 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
          >
            <span>{t.navGallery}</span>
            <span className="font-mono text-xs text-slate-300 dark:text-sky-100 tabular-nums">
              ({savedCount})
            </span>
          </button>
        </div>
      </div>
    </header>
  );
}
