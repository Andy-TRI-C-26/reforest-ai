'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Activity, ArrowUpRight, Box, HeartHandshake, Languages, Leaf, Map as MapIcon, TriangleAlert, WifiOff } from 'lucide-react'
import { useZones } from './ZonesProvider'
import { useI18n } from '@/i18n/I18nProvider'

export const STORY_STEPS = [
  { step: 1, href: '/geospatial', idLabel: 'Peta Masalah', enLabel: 'Problem Map', icon: MapIcon },
  { step: 2, href: '/eco-recommend', idLabel: 'Solusi Bibit', enLabel: 'Seedling Plan', icon: Leaf },
  { step: 3, href: '/green-monitor', idLabel: 'Pantau Pulih', enLabel: 'Recovery', icon: Activity },
  { step: 4, href: '/forest-digital-twin', idLabel: 'Simulasi 3D', enLabel: '3D Twin', icon: Box },
  { step: 5, href: '/contribution', idLabel: 'Aksi Nyata', enLabel: 'Contribute', icon: HeartHandshake },
]

export default function TopNav() {
  const pathname = usePathname()
  const { source, origin, status, mode, setMode } = useZones()
  const { locale, setLocale, t } = useI18n()

  return (
    <header className="sticky top-0 z-[2000] shrink-0 border-b border-line bg-white">
      {origin === 'static' && (
        <div className="flex items-center justify-center gap-2 bg-amber-400 px-4 py-1.5 text-center text-xs font-bold text-amber-950" role="alert">
          <TriangleAlert className="size-4 shrink-0" />
          <span>aplikasi tidak terhubung ke backend, aplikasi menggunakan data yang telah di ekspor</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 lg:gap-x-5 lg:px-6">
        <Link href="/" className="flex min-h-[44px] items-center gap-2.5" aria-label={t('nav.home')}>
          <img
            src="/logo-mark.png"
            alt="Logo REFOREST AI"
            className="size-10 shrink-0 rounded-lg bg-white object-contain p-0.5 ring-1 ring-line/60"
          />
          <span className="leading-tight">
            <span className="block font-display text-base font-bold tracking-tight text-primary">
              REFOREST <span className="text-cyan-600">AI</span>
            </span>
            <span className="hidden text-[11px] text-muted sm:block">{t('nav.brand')}</span>
          </span>
        </Link>

        <nav
          aria-label={t('nav.aria')}
          className="order-3 -mx-4 w-[calc(100%+2rem)] overflow-x-auto px-4 lg:order-none lg:mx-0 lg:w-auto lg:flex-1 lg:px-0"
        >
          <ul className="flex items-center gap-1">
            {STORY_STEPS.map(({ step, href, idLabel, enLabel, icon: Icon }) => {
              const active = pathname === href || pathname?.startsWith(`${href}/`)
              const label = locale === 'en' ? enLabel : idLabel
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors sm:px-3 sm:text-sm ${
                      active
                        ? 'bg-primary text-white'
                        : 'text-muted hover:bg-surface hover:text-ink'
                    }`}
                  >
                    <span
                      className={`inline-flex size-5 items-center justify-center rounded-full font-mono text-[11px] ${
                        active ? 'bg-white/20 text-white' : 'bg-surface text-outline'
                      }`}
                    >
                      {step}
                    </span>
                    <Icon className="hidden size-3.5 xl:block" />
                    <span>{label}</span>
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-2">
          {status === 'ready' && source === 'local' && (
            <span
              className="hidden items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-1 text-xs font-semibold text-warn-ink sm:inline-flex"
              title={t('nav.offline.title')}
            >
              <WifiOff className="size-3.5" /> {t('nav.offline')}
            </span>
          )}

          {/* Global Awam | Teknis Toggle */}
          <div
            role="group"
            aria-label={locale === 'en' ? 'Information mode' : 'Mode tampilan informasi'}
            className="inline-flex rounded-lg border border-line bg-surface p-0.5"
          >
            <button
              type="button"
              aria-pressed={mode === 'awam'}
              onClick={() => setMode('awam')}
              className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                mode === 'awam' ? 'bg-white text-ink shadow-xs' : 'text-muted hover:text-ink'
              }`}
            >
              {locale === 'en' ? 'Simple' : 'Awam'}
            </button>
            <button
              type="button"
              aria-pressed={mode === 'teknis'}
              onClick={() => setMode('teknis')}
              className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                mode === 'teknis' ? 'bg-map text-white shadow-xs' : 'text-muted hover:text-ink'
              }`}
            >
              {locale === 'en' ? 'Technical' : 'Teknis'}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setLocale(locale === 'id' ? 'en' : 'id')}
            aria-label={`${t('language.label')}: ${locale === 'id' ? t('language.english') : t('language.indonesian')}`}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs font-semibold text-ink hover:bg-surface"
          >
            <Languages className="size-3.5" />
            {locale.toUpperCase()}
          </button>

          <Link
            href="/contribution"
            className="hidden min-h-[36px] shrink-0 items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary/90 sm:inline-flex"
          >
            <span>{locale === 'en' ? 'Join Restore' : 'Ikut Pulihkan'}</span>
            <ArrowUpRight className="size-3.5" />
          </Link>
        </div>
      </div>
    </header>
  )
}
