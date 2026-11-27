import { useState } from 'react';
import { motion } from 'motion/react';
import { AlertCircle, ArrowRight, Check, Copy, ExternalLink, Loader2, Moon, Sun } from 'lucide-react';
import { FIREBASE_PROJECT_ID } from '../lib/firebase';
import { COPY } from '../lib/i18n';
import { BrandLogo } from './BrandLogo';
import { GoogleMark } from './GoogleMark';

interface AuthGateProps {
  theme: 'light' | 'dark';
  authLoading: boolean;
  authError: string | null;
  unauthorizedDomain?: string | null;
  onChangeTheme: (theme: 'light' | 'dark') => void;
  onSignInGoogle: () => void;
}

const EASE_OUT_EXPO = [0.22, 1, 0.36, 1] as const;

export function AuthGate({
  theme,
  authLoading,
  authError,
  unauthorizedDomain,
  onChangeTheme,
  onSignInGoogle,
}: AuthGateProps) {
  const t = COPY;
  const [copiedDomain, setCopiedDomain] = useState(false);

  const handleCopyDomain = () => {
    if (!unauthorizedDomain) return;
    void navigator.clipboard.writeText(unauthorizedDomain).then(() => {
      setCopiedDomain(true);
      window.setTimeout(() => setCopiedDomain(false), 1800);
    });
  };
  const points = [
    { num: '01', text: t.gateFeature1 },
    { num: '02', text: t.gateFeature2 },
    { num: '03', text: t.gateFeature3 },
  ];

  return (
    <div className="relative min-h-screen flex flex-col overflow-hidden bg-white dark:bg-black text-zinc-900 dark:text-neutral-100 transition-colors">
      {/* Subtle architectural grid & violet horizon wash */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[560px] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_0%,#000_25%,transparent_100%)] bg-[linear-gradient(to_right,rgba(9,9,11,0.04)_1px,transparent_1px),linear-gradient(to_bottom,rgba(9,9,11,0.04)_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,rgba(255,255,255,0.045)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,0.045)_1px,transparent_1px)] bg-[size:48px_48px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -top-24 h-[440px] bg-[radial-gradient(ellipse_62%_55%_at_50%_0%,rgba(124,58,237,0.09),transparent_72%)] dark:bg-[radial-gradient(ellipse_62%_55%_at_50%_0%,rgba(139,92,246,0.16),transparent_72%)]"
      />

      {/* Continuous architectural header rail */}
      <header className="relative z-10 border-b border-zinc-200 dark:border-neutral-800 bg-white/90 dark:bg-black/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1140px] items-center justify-between gap-4 border-x border-zinc-200/80 dark:border-neutral-800/80 px-6 sm:px-8 py-3.5">
          <div className="inline-flex items-center gap-3 font-display text-[1.18rem] font-bold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap shrink-0">
            <BrandLogo size={34} />
            <span>ClipVault</span>
          </div>

          <button
            type="button"
            onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to Day mode' : 'Switch to Night mode'}
            title={theme === 'dark' ? 'Day mode' : 'Night mode'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-zinc-600 dark:text-neutral-300 hover:bg-zinc-50 dark:hover:bg-neutral-900 hover:text-zinc-950 dark:hover:text-white transition-colors shrink-0"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Main Centered Split inside Render-style vertical rails */}
      <main className="relative z-10 flex-1 flex">
        <div className="mx-auto flex w-full max-w-[1140px] items-center border-x border-zinc-200/80 dark:border-neutral-800/80 px-6 sm:px-10 py-14 sm:py-20">
          <div className="grid w-full grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-center">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, ease: EASE_OUT_EXPO }}
              className="lg:col-span-7"
            >
              <h1 className="font-display text-4xl sm:text-[3.4rem] font-bold tracking-[-0.035em] text-zinc-950 dark:text-white leading-[1.06] [text-wrap:balance]">
                {t.gateTitle}
              </h1>

              <p className="mt-5 max-w-lg text-base sm:text-lg text-zinc-600 dark:text-neutral-400 leading-relaxed">
                {t.gateSubtitle}
              </p>

              <div className="mt-9 max-w-lg divide-y divide-zinc-200 dark:divide-neutral-800 border-y border-zinc-200 dark:border-neutral-800">
                {points.map((point) => (
                  <div
                    key={point.num}
                    className="flex items-center gap-4 py-3.5 text-sm text-zinc-800 dark:text-neutral-200"
                  >
                    <span className="font-mono text-xs font-medium text-violet-600 dark:text-violet-400 tabular-nums shrink-0">
                      {point.num}
                    </span>
                    <span>{point.text}</span>
                  </div>
                ))}
              </div>
            </motion.div>

            {/* Render-style stark sharp-edged card */}
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.06, ease: EASE_OUT_EXPO }}
              className="lg:col-span-5"
            >
              <div className="relative overflow-hidden rounded-md border border-zinc-200 dark:border-neutral-800 bg-white dark:bg-[#08080A] p-7 sm:p-9 shadow-[0_20px_50px_-24px_rgba(0,0,0,0.12)] dark:shadow-none">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-violet-500/70 to-transparent"
                />

                <h2 className="font-display text-xl font-bold tracking-tight text-zinc-950 dark:text-white">
                  {t.gateCardTitle}
                </h2>
                <p className="mt-2 text-sm text-zinc-600 dark:text-neutral-400 leading-relaxed">
                  {t.gateCardDesc}
                </p>

                {authError && (
                  <div
                    role="alert"
                    className="mt-5 rounded-md border border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-xs text-red-900 dark:text-red-200 leading-relaxed"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertCircle className="mt-0.5 h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                      <span>{authError}</span>
                    </div>

                    {unauthorizedDomain && (
                      <div className="mt-3 border-t border-red-200/80 dark:border-red-900/60 pt-2.5 space-y-2">
                        <p className="text-[11px] text-red-800/90 dark:text-red-200/80">
                          Add this hostname to Firebase Console &rarr; Authentication &rarr; Settings &rarr; Authorized domains:
                        </p>
                        <div className="flex items-center justify-between gap-2 rounded-sm border border-red-200 dark:border-red-900/70 bg-white/80 dark:bg-black/60 px-2.5 py-1.5">
                          <code className="font-mono text-[11px] text-zinc-900 dark:text-neutral-100 truncate">
                            {unauthorizedDomain}
                          </code>
                          <button
                            type="button"
                            onClick={handleCopyDomain}
                            className="inline-flex items-center gap-1 rounded-sm border border-zinc-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-2 py-0.5 text-[11px] font-medium text-zinc-700 dark:text-neutral-200 hover:bg-zinc-50 dark:hover:bg-neutral-800 shrink-0"
                          >
                            {copiedDomain ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                        <a
                          href={`https://console.firebase.google.com/project/${FIREBASE_PROJECT_ID}/authentication/settings`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-red-700 dark:text-red-300 underline underline-offset-2 hover:text-red-900 dark:hover:text-white"
                        >
                          <span>Open Firebase Auth Settings</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={authLoading}
                  onClick={onSignInGoogle}
                  className="group mt-7 inline-flex w-full items-center justify-center gap-3 rounded-md bg-zinc-950 dark:bg-white px-5 py-3 text-sm font-semibold text-white dark:text-black hover:bg-zinc-800 dark:hover:bg-neutral-200 active:scale-[0.99] disabled:opacity-60 transition-all whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500"
                >
                  {authLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{t.signingIn}</span>
                    </>
                  ) : (
                    <>
                      <GoogleMark size={18} />
                      <span>{t.gatePrimaryCta}</span>
                      <ArrowRight className="h-4 w-4 opacity-60 transition-transform duration-150 group-hover:translate-x-0.5" />
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        </div>
      </main>
    </div>
  );
}
