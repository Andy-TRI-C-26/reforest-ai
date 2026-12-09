'use client'

import { useState } from 'react'
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useZones } from '@/components/ZonesProvider'
import { Badge, InfoTooltip, PageContainer, TechnicalAccordion, formatMeasured } from '@/components/ui'
import NextStepBanner from '@/components/NextStepBanner'
import { useApiAll } from '@/hooks/useApi'
import { useI18n } from '@/i18n/I18nProvider'

const monitoringPath = (zoneId) => `/zones/${zoneId}/monitoring`
const TICK = { fill: '#6F778E', fontSize: 11, fontFamily: 'var(--font-mono)' }

const METRICS = {
  ndvi: { idLabel: 'Kehijauan Vegetasi (NDVI)', enLabel: 'Vegetation Greenness (NDVI)', restored: 'restored_ndvi', unrestored: 'unrestored_ndvi' },
  nbr: { idLabel: 'Pemulihan Bakar (NBR)', enLabel: 'Burn Recovery (NBR)', restored: 'restored_nbr', unrestored: 'unrestored_nbr' },
}
const RESOLUTION_KEYS = { monthly: 'monitor.monthly', quarterly: 'monitor.quarterly' }
const STATUSES = [
  { match: 'Kritis', tone: 'error', dot: '#EF4444' },
  { match: 'Awal', tone: 'warning', dot: '#F59E0B' },
  { match: 'Progresif', tone: 'success', dot: '#10B981' },
]
const statusStyle = (status = '') => STATUSES.find((s) => status.includes(s.match)) ?? { tone: 'warning', dot: '#F59E0B' }

function Segmented({ value, onChange, options, label }) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 rounded-lg bg-surface p-1 ring-1 ring-line">
      {Object.entries(options).map(([key, o]) => (
        <button
          key={key} type="button" onClick={() => onChange(key)} aria-pressed={value === key}
          className={`min-h-[34px] rounded-md px-3 py-1 text-xs font-semibold ${value === key ? 'bg-primary text-white' : 'text-muted hover:text-ink'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function Stat({ label, value, children }) {
  return (
    <div className="rounded-xl border border-line bg-white px-4 py-3 shadow-sm">
      <p className="text-xs text-outline">{label}</p>
      <div className="mt-1 font-display text-xl font-bold">{value}</div>
      {children}
    </div>
  )
}

export default function GreenMonitorView() {
  const { zones, activeZone, setSelected, source } = useZones()
  const { locale, t } = useI18n()
  const [metric, setMetric] = useState('ndvi')
  const [resolution, setResolution] = useState('monthly')

  const metricOptions = Object.fromEntries(
    Object.entries(METRICS).map(([k, v]) => [k, { ...v, label: locale === 'en' ? v.enLabel : v.idLabel }]),
  )
  const resolutions = Object.fromEntries(
    Object.entries(RESOLUTION_KEYS).map(([key, labelKey]) => [key, { label: t(labelKey), key: key === 'monthly' ? 'monthly_series' : 'series' }]),
  )
  const zone = activeZone ?? zones[0]
  const { data: monitoring, loading, failed } = useApiAll(source === 'api' ? zones.map((z) => z.id) : [], monitoringPath)
  const mon = zone ? monitoring[zone.id] : null

  const m = metricOptions[metric]
  const points = mon?.[resolutions[resolution].key] ?? []
  const chartData = points.map((p) => ({
    label: p.period,
    restored: p[m.restored],
    unrestored: p[m.unrestored],
    baseline: metric === 'ndvi' ? p.baseline_ndvi : undefined,
  }))
  const baseline = points.at(-1)?.baseline_ndvi

  const rows = [...zones]
    .sort((a, b) => (a.ndvi ?? 999) - (b.ndvi ?? 999))
    .map((z) => ({ ...z, mon: monitoring[z.id] }))
  const statusCounts = STATUSES.map((s) => ({
    ...s,
    count: rows.filter((r) => r.mon && statusStyle(r.mon.recovery_status).match === s.match).length,
  }))
  const statusLabel = (status = '') => {
    if (status.includes('Kritis')) return t('monitor.critical')
    if (status.includes('Awal')) return t('monitor.early')
    if (status.includes('Progresif')) return t('monitor.progressive')
    return status
  }
  const emptyText = loading ? t('monitor.loading') : t('monitor.unavailable')

  return (
    <PageContainer>
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-2xl">
          <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
            03 / {locale === 'en' ? 'SEE RECOVERY EVIDENCE' : 'LIHAT BUKTI PEMULIHAN'}
          </p>
          <h1 className="font-display text-2xl font-bold">{t('monitor.title')}</h1>
          <p className="mt-1 text-sm text-muted">
            {t('monitor.description')}
          </p>
        </div>
        {mon && (
          <div className="flex flex-wrap gap-2">
            {statusCounts.map((s) => (
              <Badge key={s.match} tone={s.tone} dot={s.dot}>
                {s.match === 'Kritis' ? t('monitor.critical') : s.match === 'Awal' ? t('monitor.early') : t('monitor.progressive')}: {s.count} {t('monitor.zone')}
              </Badge>
            ))}
          </div>
        )}
      </section>

      {/* Top Insight Verdict Card */}
      {zone && (
        <section className="rounded-xl border border-line border-l-4 border-l-forest bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
                {locale === 'en' ? 'RECOVERY SUMMARY' : 'RINGKASAN PEMULIHAN'} · {zone.name}
              </span>
              <h2 className="mt-1 font-display text-lg font-bold text-ink">
                {mon
                  ? (locale === 'en'
                    ? `Current recovery status: ${statusLabel(mon.recovery_status)} (${formatMeasured(mon.canopy_recovery_percent, (v) => `${v}%`, locale)} canopy recovery)`
                    : `Status pemulihan zona: ${statusLabel(mon.recovery_status)} (pemulihan kanopi ${formatMeasured(mon.canopy_recovery_percent, (v) => `${v}%`, locale)})`)
                  : (locale === 'en' ? 'Loading recovery trend...' : 'Memuat ringkasan tren pemulihan...')}
              </h2>
            </div>
            {mon && (
              <Badge tone={statusStyle(mon.recovery_status).tone} dot={statusStyle(mon.recovery_status).dot}>
                {statusLabel(mon.recovery_status)}
              </Badge>
            )}
          </div>
        </section>
      )}

      {failed > 0 && (
        <p role="alert" className="rounded-md bg-warn-soft px-3 py-2 text-sm text-warn-ink">
          {t('monitor.failed', { count: failed })}
        </p>
      )}

      {mon && (
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={t('monitor.conditionTitle')}>
          <Stat label={t('monitor.affectedArea')} value={`${mon.total_impacted_ha.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 })} Ha`} />
          <Stat label={t('monitor.canopyRecovery')} value={formatMeasured(mon.canopy_recovery_percent, (v) => `${v}%`, locale)} />
          <Stat label={t('monitor.peatHealth')} value={formatMeasured(mon.peat_health_index, (v) => v.toFixed(1), locale)} />
          <Stat label={t('monitor.recoveryStatus')} value={<Badge tone={statusStyle(mon.recovery_status).tone} dot={statusStyle(mon.recovery_status).dot}>{statusLabel(mon.recovery_status)}</Badge>} />
        </section>
      )}

      <section className="rounded-xl border border-line bg-white p-5 shadow-sm">
        <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="inline-flex items-center gap-1.5 font-display text-base font-semibold">
              {t('monitor.curveTitle')}
              <InfoTooltip
                term={locale === 'en' ? 'NDVI & NBR Recovery Indices' : 'Indeks Pemulihan NDVI & NBR'}
                definition={locale === 'en'
                  ? 'NDVI tracks green canopy density; NBR tracks post-burn surface recovery toward healthy peatland baseline.'
                  : 'NDVI mengukur kehijauan tajuk; NBR mengukur pemulihan permukaan bekas terbakar menuju garis acuan hutan gambut sehat.'}
              />
            </h2>
            {zone && (
              <label className="mt-1 flex items-center gap-2 text-xs text-outline">
                {t('monitor.zoneLabel')}
                <select
                  value={zone.id} onChange={(e) => setSelected(e.target.value)}
                  className="min-h-[34px] rounded border border-line bg-white px-2 py-1 text-xs text-ink"
                >
                  {zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                </select>
              </label>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={metric} onChange={setMetric} options={metricOptions} label={t('monitor.index')} />
            <Segmented value={resolution} onChange={setResolution} options={resolutions} label={t('monitor.resolution')} />
          </div>
        </header>

        {chartData.length === 0 ? (
          <p className="grid h-72 place-items-center text-sm text-outline">{emptyText}</p>
        ) : (
          <>
            <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              {metric === 'ndvi' && baseline != null && (
                <li className="flex items-center gap-2"><span className="w-5 border-t-2 border-dashed border-outline" />{t('monitor.healthyBaseline')} (NDVI {baseline.toFixed(2)})</li>
              )}
              <li className="flex items-center gap-2"><span className="h-0.5 w-5 bg-forest" />{t('monitor.restored')}</li>
              <li className="flex items-center gap-2"><span className="h-0.5 w-5 bg-hydro" />{t('monitor.control')}</li>
            </ul>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <defs>
                    <linearGradient id="restoredFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10B981" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#E2E8F0" strokeDasharray="4 4" />
                  <XAxis dataKey="label" tick={TICK} axisLine={false} tickLine={false} minTickGap={12} />
                  <YAxis domain={metric === 'ndvi' ? [0, 1] : ['auto', 'auto']} tick={TICK} axisLine={false} tickLine={false} />
                  {metric === 'nbr' && <ReferenceLine y={0} stroke="#94A3B8" />}
                  <Tooltip
                    contentStyle={{ borderRadius: 8, border: '1px solid #CBD5E1', fontSize: 12 }}
                    formatter={(v) => (typeof v === 'number' ? v.toFixed(3) : v)}
                  />
                  {metric === 'ndvi' && (
                    <Area type="monotone" dataKey="baseline" name={t('monitor.healthyBaseline')} stroke="#6F778E" strokeWidth={1.5} strokeDasharray="6 4" fill="transparent" />
                  )}
                  <Area type="monotone" dataKey="restored" name={`${metric.toUpperCase()} ${t('monitor.restored').toLowerCase()}`} stroke="#10B981" strokeWidth={3} fill="url(#restoredFill)" />
                  <Area type="monotone" dataKey="unrestored" name={`${metric.toUpperCase()} ${t('monitor.control').toLowerCase()}`} stroke="#0284C7" strokeWidth={2.5} fill="transparent" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </>
        )}
      </section>

      <TechnicalAccordion
        title={t('monitor.conditionTitle')}
        summary={t('monitor.chartHint')}
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead className="bg-surface text-xs text-muted">
              <tr>
                <th className="px-4 py-2.5 font-semibold">{t('monitor.area')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('monitor.ndvi')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('monitor.nbr')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('monitor.waterTable')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('monitor.canopyRecovery')}</th>
                <th className="px-3 py-2.5 font-semibold">{t('monitor.peatHealth')}</th>
                <th className="px-4 py-2.5 font-semibold">{t('monitor.recoveryStatus')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((z) => {
                const st = statusStyle(z.mon?.recovery_status)
                return (
                  <tr key={z.id} className={z.id === zone?.id ? 'bg-primary-soft/30' : 'hover:bg-surface/60'}>
                    <td className="px-4 py-3">
                      <button type="button" onClick={() => setSelected(z.id)} className="block text-left font-medium hover:underline">{z.name}</button>
                      <span className="font-mono text-xs text-outline">{z.id} · {z.area} Ha</span>
                    </td>
                    <td className="px-3 py-3 font-mono">{formatMeasured(z.ndvi, (v) => v.toFixed(2), locale)}</td>
                    <td className="px-3 py-3 font-mono">{z.nbrPre != null && z.nbrPost != null ? `${z.nbrPre.toFixed(2)} → ${z.nbrPost.toFixed(2)}` : formatMeasured(null, null, locale)}</td>
                    <td className="px-3 py-3 font-mono text-hydro">{formatMeasured(z.watertable, (v) => `${v} cm`, locale)}</td>
                    <td className="px-3 py-3 font-mono">{formatMeasured(z.mon?.canopy_recovery_percent, (v) => `${v}%`, locale)}</td>
                    <td className="px-3 py-3 font-mono">{formatMeasured(z.mon?.peat_health_index, (v) => v.toFixed(1), locale)}</td>
                    <td className="px-4 py-3">
                      {z.mon ? <Badge tone={st.tone} dot={st.dot}>{statusLabel(z.mon.recovery_status)}</Badge> : formatMeasured(null, null, locale)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </TechnicalAccordion>

      <NextStepBanner
        variant="dark"
        prompt={
          locale === 'en'
            ? 'Want to see what this forest looks like in 3D over the next 10 years?'
            : 'Ingin melihat proyeksi wujud hutan ini dalam 3D hingga 10 tahun ke depan?'
        }
        ctaLabel={locale === 'en' ? 'Open 10-Year 3D Simulation' : 'Lihat Simulasi Digital Twin 3D'}
        href="/forest-digital-twin"
      />
    </PageContainer>
  )
}
