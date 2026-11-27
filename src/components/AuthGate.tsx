import { motion } from 'motion/react';
import { AlertCircle, ArrowRight, Loader2, Moon, Sun } from 'lucide-react';
import { COPY } from '../lib/i18n';
import { BrandLogo } from './BrandLogo';
import { GoogleMark } from './GoogleMark';

interface AuthGateProps {
  theme: 'light' | 'dark';
  authLoading: boolean;
  authError: string | null;
  onChangeTheme: (theme: 'light' | 'dark') => void;
  onSignInGoogle: () => void;
}

const EASE_OUT_EXPO = [0.22, 1, 0.36, 1] as const;

export function AuthGate({
  theme,
  authLoading,
  authError,
  onChangeTheme,
  onSignInGoogle,
}: AuthGateProps) {
  const t = COPY;
  const points = [
    { num: '01', text: t.gateFeature1 },
    { num: '02', text: t.gateFeature2 },
    { num: '03', text: t.gateFeature3 },
  ];

  return (
    <div className="relative min-h-screen flex flex-col overflow-hidden bg-white dark:bg-black text-slate-900 dark:text-neutral-100 transition-colors">
      {/* Architectural hairline grid + multi-layered radial spotlight */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[640px] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_0%,#000_25%,transparent_100%)] bg-[linear-gradient(to_right,rgba(15,23,42,0.035)_1px,transparent_1px),linear-gradient(to_bottom,rgba(15,23,42,0.035)_1px,transparent_1px)] dark:bg-[linear-gradient(to_right,rgba(255,255,255,0.045)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,0.045)_1px,transparent_1px)] bg-[size:48px_48px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 -top-24 h-[520px] bg-[radial-gradient(ellipse_62%_55%_at_50%_0%,rgba(14,165,233,0.14),rgba(56,189,248,0.04)_48%,transparent_75%)] dark:bg-[radial-gradient(ellipse_62%_55%_at_50%_0%,rgba(14,165,233,0.22),rgba(56,189,248,0.06)_48%,transparent_75%)]"
      />

      {/* Minimal Top Bar */}
      <header className="relative z-10 border-b border-slate-200/80 dark:border-neutral-800/80 bg-white/80 dark:bg-black/80 backdrop-blur-2xl">
        <div className="mx-auto flex max-w-[1040px] items-center justify-between gap-4 px-6 sm:px-8 py-3.5">
          <div className="inline-flex items-center gap-2.5 font-display text-xl font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
            <BrandLogo size={30} />
            <span>ClipVault</span>
          </div>

          <button
            type="button"
            onClick={() => onChangeTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label={theme === 'dark' ? 'Switch to Day mode' : 'Switch to Night mode'}
            title={theme === 'dark' ? 'Day mode' : 'Night mode'}
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-slate-600 dark:text-neutral-300 hover:bg-slate-50 dark:hover:bg-neutral-900 hover:text-slate-900 dark:hover:text-white active:scale-95 transition-all shrink-0"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Main Centered Split Onboarding */}
      <main className="relative z-10 flex-1 flex items-center py-12 sm:py-16">
        <div className="mx-auto w-full max-w-[1040px] px-6 sm:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-center">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
              className="lg:col-span-7"
            >
              <h1 className="font-display text-4xl sm:text-[3.35rem] font-bold tracking-[-0.035em] leading-[1.06] [text-wrap:balance] bg-gradient-to-b from-slate-950 via-slate-900 to-slate-600 dark:from-white dark:via-neutral-100 dark:to-neutral-400 bg-clip-text text-transparent">
                {t.gateTitle}
              </h1>

              <p className="mt-5 max-w-lg text-base sm:text-lg text-slate-600 dark:text-neutral-400 leading-relaxed">
                {t.gateSubtitle}
              </p>

              <div className="mt-9 divide-y divide-slate-200/75 dark:divide-neutral-800/80 border-t border-b border-slate-200/75 dark:border-neutral-800/80 max-w-lg">
                {points.map((point) => (
                  <div
                    key={point.num}
                    className="flex items-center gap-4 py-3.5 text-sm text-slate-700 dark:text-neutral-200"
                  >
                    <span className="font-mono text-xs font-medium text-sky-600 dark:text-sky-400 tabular-nums shrink-0">
                      {point.num}
                    </span>
                    <span>{point.text}</span>
                  </div>
                ))}
              </div>
            </motion.div>

            {/* Gradient-framed luxury monolith card */}
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.08, ease: EASE_OUT_EXPO }}
              className="lg:col-span-5"
            >
              <div className="relative rounded-2xl p-[1px] bg-gradient-to-b from-slate-300/90 via-slate-200/70 to-slate-200/40 dark:from-white/20 dark:via-neutral-800 dark:to-neutral-900/50 shadow-[0_28px_70px_-20px_rgba(15,23,42,0.14)] dark:shadow-[0_30px_80px_-20px_rgba(14,165,233,0.22)]">
                <div className="relative overflow-hidden rounded-[15px] bg-white dark:bg-[#070709] p-7 sm:p-9">
                  {/* Specular top beam */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-sky-400/70 to-transparent"
                  />

                  <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {t.gateCardTitle}
                  </h2>
                  <p className="mt-2 text-sm text-slate-600 dark:text-neutral-400 leading-relaxed">
                    {t.gateCardDesc}
                  </p>

                  {authError && (
                    <div
                      role="alert"
                      className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-xs text-red-900 dark:text-red-200 leading-relaxed"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
                      <span>{authError}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={authLoading}
                    onClick={onSignInGoogle}
                    className="group mt-7 inline-flex w-full items-center justify-center gap-3 rounded-xl bg-slate-950 dark:bg-white px-5 py-3.5 text-sm font-semibold text-white dark:text-black shadow-[0_10px_28px_-6px_rgba(15,23,42,0.35)] dark:shadow-[0_10px_30px_-6px_rgba(255,255,255,0.2)] hover:bg-slate-800 dark:hover:bg-neutral-200 active:scale-[0.985] disabled:opacity-60 transition-all whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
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
                        <ArrowRight className="h-4 w-4 opacity-60 transition-transform duration-200 group-hover:translate-x-0.5" />
                      </>
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        </div>
      </main>
    </div>
  );
}
