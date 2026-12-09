'use client'

import { usePathname } from 'next/navigation'
import { MapPin } from 'lucide-react'
import { useZones } from './ZonesProvider'
import { useI18n } from '@/i18n/I18nProvider'

const JOURNEY_ROUTES = [
  '/geospatial',
  '/eco-recommend',
  '/green-monitor',
  '/forest-digital-twin',
  '/contribution',
]

export default function ZoneContextBar() {
  const pathname = usePathname()
  const { zones, activeZone, selected, setSelected, status } = useZones()
  const { locale } = useI18n()

  const show = JOURNEY_ROUTES.some((r) => pathname === r || pathname?.startsWith(`${r}/`))
  if (!show || status !== 'ready' || !activeZone) return null

  return (
    <div className="shrink-0 border-b border-line bg-surface px-4 py-2 text-xs lg:px-6">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-primary">
            <MapPin className="size-3.5" />
            {locale === 'en' ? 'ACTIVE ZONE' : 'ZONA AKTIF'}
          </span>
          <span className="text-outline">/</span>
          <span className="truncate font-semibold text-ink">{activeZone.name}</span>
          <span className="font-mono text-muted tabular-nums">
            · {activeZone.area.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 })} Ha
          </span>
          <span className="text-muted">· {activeZone.severityShort}</span>
          <span className="hidden font-medium text-ink sm:inline">· {activeZone.priorityLabel}</span>
        </div>

        <label className="flex items-center gap-2">
          <span className="sr-only">{locale === 'en' ? 'Switch Zone' : 'Ganti Zona'}</span>
          <select
            aria-label={locale === 'en' ? `Switch Zone (${zones.length} Zones)` : `Ganti Zona (${zones.length} Zona)`}
            value={selected ?? activeZone.id}
            onChange={(e) => setSelected(e.target.value)}
            className="min-h-[36px] rounded-md border border-line bg-white px-2.5 py-1 text-xs font-medium text-ink outline-none focus:border-forest"
          >
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name} ({z.area.toFixed(1)} Ha)
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  )
}
