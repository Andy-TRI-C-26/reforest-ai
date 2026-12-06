'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Activity, Box, Languages, Leaf, Map as MapIcon, MapPin, TriangleAlert, TreePine, WifiOff } from 'lucide-react'
import { useZones } from './ZonesProvider'
import { useI18n } from '@/i18n/I18nProvider'

export const MODULES = [
  { href: '/geospatial', labelKey: 'nav.map', icon: MapIcon },
  { href: '/eco-recommend', labelKey: 'nav.recommend', icon: Leaf },
  { href: '/green-monitor', labelKey: 'nav.monitor', icon: Activity },
  { href: '/forest-digital-twin', labelKey: 'nav.twin', icon: Box },
]

export default function TopNav() {
  const pathname = usePathname()
  const { source, origin, status } = useZones()
  const { locale, setLocale, t } = useI18n()
  const isContribution = pathname === '/contribution' || pathname.startsWith('/contribution/')

  return (
    <header className="sticky top-0 z-[2000] shrink-0 border-b border-line bg-white">
      {origin === 'static' && (
        <div className="bg-amber-400 px-4 py-2 text-center text-xs font-bold text-amber-950 flex items-center justify-center gap-2 shadow-inner" role="alert">
          <TriangleAlert className="size-4 shrink-0" />
          <span>aplikasi tidak terhubung ke backend, aplikasi menggunakan data yang telah di ekspor</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 lg:gap-x-6 py-2 lg:px-6">
        <div className="flex items-center gap-3">
          <Link href="/geospatial" className="flex items-center gap-3" aria-label={t('nav.home')}>
            <span className="flex size-9 items-center justify-center rounded-md bg-primary text-white">
              <TreePine className="size-5" />
            </span>
            <span className="leading-tight">
              <span className="block font-display text-base font-semibold">REFOREST AI</span>
              <span className="hidden text-xs text-muted sm:block">{t('nav.brand')}</span>
            </span>
          </Link>
          <span className="hidden items-center gap-1 rounded-full bg-surface px-2.5 py-1 text-xs font-medium text-primary ring-1 ring-line 2xl:inline-flex">
            <MapPin className="size-3.5" /> {t('nav.location')}
          </span>
        </div>

        <nav aria-label={t('nav.aria')} className="order-3 -mx-4 w-[calc(100%+2rem)] overflow-x-auto px-4 lg:order-none lg:mx-0 lg:w-auto lg:flex-1 lg:px-0">
          <ul className="flex gap-1">
            {MODULES.map(({ href, labelKey, icon: Icon }) => {
              const active = pathname === href || pathname.startsWith(`${href}/`)
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                      active ? 'bg-primary text-white' : 'text-muted hover:bg-surface hover:text-ink'
                    }`}
                  >
                    <Icon className="size-4" />
                    {t(labelKey)}
                  </Link>
                </li>
              )
            })}
          </ul>
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-2.5">
          {status === 'ready' && source === 'local' && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-2.5 py-1 text-xs font-semibold text-warn-ink"
              title={t('nav.offline.title')}
            >
              <WifiOff className="size-3.5" /> {t('nav.offline')}
            </span>
          )}
          <button
            type="button"
            onClick={() => setLocale(locale === 'id' ? 'en' : 'id')}
            aria-label={`${t('language.label')}: ${locale === 'id' ? t('language.english') : t('language.indonesian')}`}
            title={`${t('language.label')}: ${locale === 'id' ? t('language.english') : t('language.indonesian')}`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line bg-white px-2.5 py-1.5 text-sm font-semibold text-ink hover:bg-surface"
          >
            <Languages className="size-4" />
            {locale.toUpperCase()}
          </button>
          <Link
            href="/contribution"
            aria-current={isContribution ? 'page' : undefined}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              isContribution
                ? 'bg-primary text-white'
                : 'border border-line bg-surface text-ink hover:bg-slate-100'
            }`}
          >
            <Leaf className="size-4" />
            <span>{t('nav.contribution')}</span>
          </Link>
        </div>
      </div>
    </header>
  )
}
