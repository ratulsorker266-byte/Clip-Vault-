import { COPY, type AppLocale } from '../lib/i18n';

interface SupportedPlatformsSectionProps {
  locale: AppLocale;
}

export function SupportedPlatformsSection({ locale }: SupportedPlatformsSectionProps) {
  const t = COPY[locale];

  const platformGroups = [
    {
      title: 'Social & Short Video',
      description: 'Public reels, shorts, status clips, and feeds downloaded with audio preserved.',
      items: 'TikTok · Instagram · Facebook · X (Twitter) · Reddit · YouTube',
    },
    {
      title: 'Creators & Streaming Hosts',
      description: 'Full-length videos, lectures, and broadcasts with multi-resolution selection.',
      items: 'Vimeo · Dailymotion · Twitch Clips · Streamable · Loom',
    },
    {
      title: 'Direct Files & Embedded Web Pages',
      description: 'Direct CDN links, HLS playlists, and websites containing embedded HTML5 video players.',
      items: '.mp4 · .webm · .mov · .m3u8 · .mp3 · HTML5 <video> pages',
    },
  ];

  const qualityProfiles = [
    {
      label: '2160p / 1080p Full HD',
      format: 'MP4 (H.264 + AAC)',
      note: 'Best for desktop playback, editing, and large displays.',
    },
    {
      label: '720p HD',
      format: 'MP4 (Balanced)',
      note: 'Crisp clarity with compact file size for fast downloads.',
    },
    {
      label: '480p / 360p SD',
      format: 'MP4 (Data Saver)',
      note: 'Lightweight files optimized for mobile storage and slow networks.',
    },
    {
      label: 'Audio Only',
      format: 'MP3 (High Bitrate)',
      note: 'Extracts clean audio tracks for podcasts, lectures, and music.',
    },
  ];

  return (
    <div className="border-t border-slate-200 bg-slate-50">
      <section id="supported-sites" className="mx-auto max-w-[1200px] px-6 py-12">
        <div className="max-w-2xl">
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            {t.supportedTitle}
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">{t.supportedSubtitle}</p>
        </div>

        <div className="mt-6 grid grid-cols-1 md:grid-cols-3 gap-6">
          {platformGroups.map((group) => (
            <div key={group.title} className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {group.title}
              </h3>
              <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">{group.description}</p>
              <p className="mt-4 border-t border-slate-100 pt-3 font-mono text-xs text-slate-500 leading-relaxed">
                {group.items}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section
        id="format-guide"
        className="border-t border-slate-200 mx-auto max-w-[1200px] px-6 py-12"
      >
        <div className="max-w-2xl">
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            {t.formatTitle}
          </h2>
          <p className="mt-1.5 text-sm text-slate-600">{t.formatSubtitle}</p>
        </div>

        <div className="mt-6 overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="grid grid-cols-1 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-slate-200">
            {qualityProfiles.map((profile) => (
              <div key={profile.label} className="p-5">
                <div className="font-display text-sm font-semibold text-slate-900">
                  {profile.label}
                </div>
                <div className="mt-1 font-mono text-xs text-sky-700">{profile.format}</div>
                <p className="mt-2.5 text-xs text-slate-600 leading-relaxed">{profile.note}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
