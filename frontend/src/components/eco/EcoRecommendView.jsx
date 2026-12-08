'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Download, Droplet, Filter, Sprout } from 'lucide-react'
import { useZones } from '@/components/ZonesProvider'
import { Badge, InfoTooltip, PageContainer, TechnicalAccordion, formatMeasured } from '@/components/ui'
import NextStepBanner from '@/components/NextStepBanner'
import { useApiAll } from '@/hooks/useApi'
import { priorityTone } from '@/lib/zones'
import { useI18n } from '@/i18n/I18nProvider'

const recommendationPath = (zoneId) => `/zones/${zoneId}/recommendation`
const number = (value, locale) => value.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US')

function Recommendation({ rec, zone, state, locale, t }) {
  if (!rec) {
    return (
      <p className="text-sm text-muted">
        {state === 'loading' ? t('eco.loading') : t('eco.unavailable')}
      </p>
    )
  }
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold">{t('eco.intervention')}: {rec.strategy}</h3>
      {rec.soil_suitability_note && (
        <p className="rounded border-l-2 border-emerald-600 bg-emerald-50/70 px-2.5 py-1.5 text-xs leading-relaxed text-emerald-950">
          {rec.soil_suitability_note}
        </p>
      )}
      <ul className="flex flex-wrap gap-1.5">
        {rec.species.map((s) => (
          <li key={s.latin_name} className="rounded-full bg-white px-2.5 py-1 text-xs ring-1 ring-line">
            {s.common_name} <i className="text-outline">{s.latin_name}</i>
            <span className="ml-1 font-mono text-primary">{number(s.seedlings_per_ha, locale)}/ha</span>
          </li>
        ))}
      </ul>
      <TechnicalAccordion
        title={locale === 'en' ? 'Intervention Steps & Soil Chemistry' : 'Langkah Aksi & Parameter Tanah'}
        summary={`pH ${formatMeasured(zone.soilPh, (v) => v.toFixed(1), locale)} · SOC ${formatMeasured(zone.soilSocGKg, (v) => `${v.toFixed(0)} g/kg`, locale)}`}
      >
        <ol className="space-y-1 text-xs text-muted">
          {[...rec.actions].sort((a, b) => a.step - b.step).map((a) => (
            <li key={a.step} className="flex gap-2">
              <span className="font-mono text-outline">{a.step}.</span>
              <span>
                {a.action} <span className="text-outline">· {t('eco.year')} {a.target_year}</span>
              </span>
            </li>
          ))}
        </ol>
        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-line pt-2 font-mono text-[11px] text-muted">
          <div>Clay: {formatMeasured(zone.soilClayPct, (v) => `${v.toFixed(1)}%`, locale)}</div>
          <div>Sand: {formatMeasured(zone.soilSandPct, (v) => `${v.toFixed(1)}%`, locale)}</div>
          <div className="col-span-2">Sumber: {zone.soilSource ?? 'ISRIC SoilGrids v2.0'}</div>
        </dl>
      </TechnicalAccordion>
    </div>
  )
}

function EcoCard({ zone, rank, rec, state, isSelected, onSelect, onSimulate, locale, t }) {
  return (
    <article
      className={`flex flex-col gap-4 rounded-xl border bg-white p-5 shadow-sm transition-all ${
        isSelected ? 'border-primary ring-2 ring-primary/20' : 'border-line'
      }`}
    >
      <header className="flex items-start justify-between gap-3">
        <div>
          <button
            type="button"
            onClick={onSelect}
            className="text-left font-display text-base font-semibold leading-snug hover:text-primary"
          >
            {rank}. {zone.name}
          </button>
          <p className="mt-0.5 font-mono text-xs text-outline">
            {zone.area} Ha · gambut {formatMeasured(zone.depth, (v) => `${v.toFixed(1)} m`, locale)}
          </p>
        </div>
        <Badge tone={zone.tone} dot={zone.severityColor} className="shrink-0">{zone.severityShort}</Badge>
      </header>

      <div className="flex flex-wrap gap-2">
        <Badge tone={priorityTone(zone.priorityCode)}>{zone.priorityLabel}</Badge>
        <Badge tone="hydro" dot="#0284C7">
          {locale === 'en' ? 'Water' : 'Air Gambut'}: {formatMeasured(zone.watertable, (v) => `${v} cm`, locale)}
        </Badge>
        {zone.soilType && (
          <Badge tone="soil" dot="#059669">
            {zone.soilType}
            {zone.soilPh != null ? ` · pH ${zone.soilPh.toFixed(1)}` : ''}
          </Badge>
        )}
      </div>

      <div className="rounded-lg bg-surface p-3">
        <Recommendation rec={rec} zone={zone} state={state} locale={locale} t={t} />
      </div>

      <footer className="mt-auto flex items-end justify-between gap-3 border-t border-line pt-3">
        <dl className="text-xs">
          <div className="flex gap-2">
            <dt className="text-outline">{t('eco.seedlingsTotal')}</dt>
            <dd className="font-mono font-semibold">{rec ? number(rec.total_seedlings, locale) : '—'}</dd>
          </div>
          <div className="mt-1 flex gap-2">
            <dt className="text-outline">{t('eco.density')}</dt>
            <dd className="font-mono font-semibold">{rec ? `${number(rec.seedlings_per_ha, locale)} ${t('eco.seedlingsPerHa')}` : '—'}</dd>
          </div>
        </dl>
        <Link
          href="/forest-digital-twin"
          onClick={onSimulate}
          className="inline-flex min-h-[40px] shrink-0 items-center rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white hover:bg-primary/90"
        >
          {t('eco.simulation')}
        </Link>
      </footer>
    </article>
  )
}

export default function EcoRecommendView() {
  const { zones, activeZone, source, setSelected } = useZones()
  const { locale, t } = useI18n()
  const [filter, setFilter] = useState('all')
  const { data: recs, loading, failed } = useApiAll(source === 'api' ? zones.map((z) => z.id) : [], recommendationPath)
  const state = loading ? 'loading' : 'idle'

  const visible = useMemo(() => {
    const sorted = [...zones].sort((a, b) => a.priorityCode.localeCompare(b.priorityCode) || (b.dnbr ?? -Infinity) - (a.dnbr ?? -Infinity))
    if (filter === 'high') return sorted.filter((z) => z.high)
    if (filter === 'low') return sorted.filter((z) => !z.high)
    return sorted
  }, [zones, filter])

  const exportable = visible.filter((z) => recs[z.id])
  const kpi = useMemo(() => {
    const totalArea = visible.reduce((acc, z) => acc + (Number(z.area) || 0), 0)
    const totalSeedlings = visible.reduce((acc, z) => acc + (recs[z.id]?.total_seedlings ?? 0), 0)
    const criticalCount = visible.filter((z) => z.priorityCode === 'PRIORITY_1').length
    const phValues = visible.map((z) => z.soilPh).filter((v) => v != null)
    const avgPh = phValues.length ? phValues.reduce((a, b) => a + b, 0) / phValues.length : null
    return { totalArea, totalSeedlings, criticalCount, avgPh }
  }, [visible, recs])

  function exportCsv() {
    const rows = [
      ['zone_id', 'zone_name', 'severity', 'priority', 'area_ha', 'dnbr', 'water_table_cm', 'peat_depth_m', 'soil_type', 'soil_ph', 'soil_soc_g_kg', 'soil_source', 'strategy', 'seedlings_per_ha', 'total_seedlings', 'actions', 'species'],
      ...exportable.map((z) => {
        const r = recs[z.id]
        return [
          z.id, z.name, z.severity, z.priorityLabel, z.area, z.dnbr ?? '', z.watertable ?? '', z.depth ?? '',
          z.soilType ?? r.soil_type ?? '', z.soilPh ?? '', z.soilSocGKg ?? '', z.soilSource ?? 'ISRIC SoilGrids v2.0',
          r.strategy, r.seedlings_per_ha, r.total_seedlings,
          r.actions.map((a) => `${a.step}. ${a.action} (tahun ${a.target_year})`).join('; '),
          r.species.map((s) => `${s.common_name} (${s.latin_name}) ${s.seedlings_per_ha}/ha`).join('; '),
        ]
      }),
    ]
    const csv = rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `rencana-restorasi-${filter}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const activeRec = activeZone ? recs[activeZone.id] : null
  const activeDry = activeZone?.watertable != null && activeZone.watertable <= -40

  return (
    <PageContainer>
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
            02 / {locale === 'en' ? 'UNDERSTAND THE SOLUTION' : 'PAHAMI SOLUSINYA'}
          </p>
          <h1 className="font-display text-2xl font-bold">{t('eco.title')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('eco.description')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-h-[40px] items-center gap-2 rounded-lg border border-line bg-white px-2.5 py-1.5">
            <Filter className="size-4 text-muted" />
            <select
              value={filter} onChange={(e) => setFilter(e.target.value)}
              aria-label={t('eco.filter')}
              className="bg-transparent text-sm outline-none"
            >
              <option value="all">{t('eco.all', { count: zones.length })}</option>
              <option value="high">{t('eco.high')}</option>
              <option value="low">{t('eco.low')}</option>
            </select>
          </div>
          <button
            type="button"
            onClick={exportCsv}
            disabled={exportable.length === 0}
            title={exportable.length ? t('eco.exportCount', { count: exportable.length }) : t('eco.noExport')}
            className="flex min-h-[40px] items-center gap-2 rounded-lg border border-primary bg-white px-3.5 py-2 text-sm font-semibold text-primary hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Download className="size-4" /> {t('eco.export')}
          </button>
        </div>
      </section>

      {/* Active Zone Visual Diagnostic Hero */}
      {activeZone && (
        <section
          aria-label={locale === 'en' ? 'Active Zone Diagnostic' : 'Diagnostik Zona Aktif'}
          className="grid gap-5 rounded-xl border border-line bg-white p-5 shadow-sm lg:grid-cols-12"
        >
          <div className="flex flex-col justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50/70 p-4 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-900">
                <Droplet className="size-4 text-hydro" />
                {locale === 'en' ? 'Water & Peat Soil Profile' : 'Kondisi Air & Tanah Gambut'}
                <InfoTooltip
                  term={locale === 'en' ? 'Soil & Water Suitability' : 'Kesesuaian Tanah & Air Gambut'}
                  definition={locale === 'en'
                    ? 'Peat water depth (TMAT) and soil acidity/organic carbon (SoilGrids) determine which native species survive planting.'
                    : 'Kedalaman air gambut (TMAT) dan kesuburan/keasaman tanah (SoilGrids) menentukan jenis bibit asli yang mampu bertahan hidup.'}
                />
              </span>
              <Badge tone={activeDry ? 'error' : 'success'}>
                {activeDry
                  ? (locale === 'en' ? 'Rewetting Needed' : 'Wajib Dibasahi Dulu')
                  : (locale === 'en' ? 'Moist Peat' : 'Gambut Lembap')}
              </Badge>
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-ink">{activeZone.name}</h2>
              <p className="mt-1 font-mono text-xs text-sky-950">
                {locale === 'en' ? 'Water depth' : 'Kedalaman Air Gambut'}: {formatMeasured(activeZone.watertable, (v) => `${v} cm`, locale)} · Gambut {formatMeasured(activeZone.depth, (v) => `${v.toFixed(1)} m`, locale)}
              </p>
              <p className="mt-1 text-xs text-emerald-900">
                {activeZone.soilType ?? (locale === 'en' ? 'Peat Soil' : 'Tanah Gambut')}
                {activeZone.soilPh != null ? ` · pH ${activeZone.soilPh.toFixed(1)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3 lg:col-span-7">
            <div className="flex items-center gap-2">
              <Sprout className="size-4 text-forest" />
              <h3 className="font-display text-base font-bold text-ink">
                {activeRec ? activeRec.strategy : (locale === 'en' ? 'Loading zone strategy...' : 'Memuat strategi zona...')}
              </h3>
            </div>
            {activeRec?.soil_suitability_note && (
              <p className="text-xs leading-relaxed text-muted">{activeRec.soil_suitability_note}</p>
            )}
            {activeRec && (
              <div className="flex flex-wrap gap-2">
                {activeRec.species.map((s) => (
                  <span key={s.latin_name} className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-950">
                    {s.common_name} <i className="font-normal text-emerald-800">({s.latin_name})</i> · <span className="font-mono">{number(s.seedlings_per_ha, locale)}/ha</span>
                  </span>
                ))}
              </div>
            )}
            <TechnicalAccordion
              title={locale === 'en' ? 'Scientific Soil Data (ISRIC SoilGrids) & Parameters' : 'Data Tanah Ilmiah (ISRIC SoilGrids) & Parameter'}
              summary={`${activeZone.soilWrbClass ?? 'Histosols'} · pH ${formatMeasured(activeZone.soilPh, (v) => v.toFixed(1), locale)} · SOC ${formatMeasured(activeZone.soilSocGKg, (v) => `${v.toFixed(0)} g/kg`, locale)}`}
            >
              <div className="grid grid-cols-2 gap-3 font-mono text-xs sm:grid-cols-4">
                <div><span className="block text-[10px] text-outline">pH (0-5cm)</span>{formatMeasured(activeZone.soilPh, (v) => v.toFixed(2), locale)}</div>
                <div><span className="block text-[10px] text-outline">SOC</span>{formatMeasured(activeZone.soilSocGKg, (v) => `${v.toFixed(1)} g/kg`, locale)}</div>
                <div><span className="block text-[10px] text-outline">Clay / Sand</span>{formatMeasured(activeZone.soilClayPct, (v) => `${v.toFixed(1)}%`, locale)} / {formatMeasured(activeZone.soilSandPct, (v) => `${v.toFixed(1)}%`, locale)}</div>
                <div><span className="block text-[10px] text-outline">Sumber</span>{activeZone.soilSource ?? 'ISRIC SoilGrids v2.0'}</div>
              </div>
            </TechnicalAccordion>
          </div>
        </section>
      )}

      <section aria-label="Ringkasan Restorasi" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-line bg-white px-4 py-3.5 shadow-sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-outline">Total Zona</p>
          <p className="mt-1 font-display text-xl font-bold text-ink">{number(visible.length, locale)} Zona</p>
          <p className="text-xs text-muted">{kpi.criticalCount} Prioritas 1 (Kritis)</p>
        </div>
        <div className="rounded-xl border border-line bg-white px-4 py-3.5 shadow-sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-outline">Luas Restorasi</p>
          <p className="mt-1 font-display text-xl font-bold text-ink">{kpi.totalArea.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 })} Ha</p>
          <p className="text-xs text-muted">KHDTK Tumbang Nusa</p>
        </div>
        <div className="rounded-xl border border-line bg-white px-4 py-3.5 shadow-sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-outline">Kebutuhan Bibit</p>
          <p className="mt-1 font-display text-xl font-bold text-primary">{kpi.totalSeedlings > 0 ? number(kpi.totalSeedlings, locale) : '—'}</p>
          <p className="text-xs text-muted">Adaptif Gambut & Hidrologi</p>
        </div>
        <div className="rounded-xl border border-line bg-white px-4 py-3.5 shadow-sm">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-outline">Kondisi Tanah (SoilGrids)</p>
          <p className="mt-1 font-display text-xl font-bold text-ink">Histosol Gambut</p>
          <p className="text-xs text-muted">{kpi.avgPh != null ? `Rata-rata pH ${kpi.avgPh.toFixed(1)}` : 'Data tanah aktif'}</p>
        </div>
      </section>

      {failed > 0 && (
        <p role="alert" className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn-ink">
          {t('eco.failed', { count: failed })}
        </p>
      )}

      <section aria-label={t('eco.listLabel')} className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {visible.map((z, i) => (
          <EcoCard
            key={z.id}
            zone={z}
            rank={i + 1}
            rec={recs[z.id]}
            state={state}
            isSelected={activeZone?.id === z.id}
            onSelect={() => setSelected(z.id)}
            onSimulate={() => setSelected(z.id)}
            locale={locale}
            t={t}
          />
        ))}
      </section>

      <NextStepBanner
        prompt={
          locale === 'en'
            ? `Ready to see if planting restores the canopy in ${activeZone?.name ?? 'this zone'}?`
            : `Sudah melihat resep bibit untuk ${activeZone?.name ?? 'zona ini'}? Cek bukti pemulihan vegetasinya.`
        }
        ctaLabel={locale === 'en' ? 'View Vegetation Recovery' : 'Lihat Bukti Pemulihan Vegetasi'}
        href="/green-monitor"
      />
    </PageContainer>
  )
}
