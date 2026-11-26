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
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/95 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-8 px-6 py-3.5">
        <a
          href="#downloader"
          onClick={(e) => {
            e.preventDefault();
            onJumpToDownloader();
          }}
          className="inline-flex items-center gap-2.5 font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-500"
        >
          <BrandLogo size={28} />
          <span>ClipVault</span>
        </a>

        <nav
          aria-label="Primary navigation"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-300"
        >
          <a
            href="#downloader"
            onClick={(e) => {
              e.preventDefault();
              onJumpToDownloader();
            }}
            className="py-1 hover:text-white hover:underline hover:underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            {t.navDownloader}
          </a>
          <a
            href="#gallery"
            onClick={(e) => {
              e.preventDefault();
              onJumpToGallery();
            }}
            className="py-1 hover:text-white hover:underline hover:underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            {t.navGallery}
          </a>
          <a
            href="#supported-sites"
            className="py-1 hover:text-white hover:underline hover:underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            {t.navSupported}
          </a>
          <a
            href="#format-guide"
            className="py-1 hover:text-white hover:underline hover:underline-offset-4 transition-colors whitespace-nowrap shrink-0"
          >
            {t.navFormats}
          </a>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onJumpToGallery}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white hover:bg-sky-500 active:scale-[0.99] transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          >
            <span>{t.navGallery}</span>
            <span className="font-mono text-xs text-sky-100 tabular-nums">({savedCount})</span>
          </button>
        </div>
      </div>
    </header>
  );
}
