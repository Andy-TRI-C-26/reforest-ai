'use client'

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { ArrowRight, Info } from 'lucide-react'
import { useZones } from '@/components/ZonesProvider'
import useApi from '@/hooks/useApi'
import { apiPost } from '@/lib/api'
import { useI18n } from '@/i18n/I18nProvider'

function SceneLoading() {
  const { t } = useI18n()
  return <div className="grid h-full place-items-center text-sm text-panel-muted">{t('twin.sceneLoading')}</div>
}

const GambutScene = dynamic(() => import('./GambutScene'), {
  ssr: false,
  loading: SceneLoading,
})

function Metric({ label, value, className }) {
  return (
    <div className="rounded-lg border border-panel-line bg-panel/90 px-3 py-2 backdrop-blur">
      <span className="block text-[11px] text-panel-muted">{label}</span>
      <span className={`font-mono text-base font-bold sm:text-lg ${className}`}>{value}</span>
    </div>
  )
}

export default function ForestTwinView() {
  const { locale, t } = useI18n()
  const { zones, activeZone, source, simYear, setSimYear, simScenario, setSimScenario } = useZones()
  const [sim, setSim] = useState({ data: null, error: '' })
  const [showAssumptions, setShowAssumptions] = useState(false)
  const zone = activeZone ?? zones[0]
  const live = source === 'api'
  const { data: rec } = useApi(live && zone ? `/zones/${zone.id}/recommendation` : null)
  const { data: terrainHeatmap, error: terrainError } = useApi(
    live && zone ? `/terrain/${encodeURIComponent(zone.id)}/elevation` : null,
  )

  useEffect(() => {
    if (!live || !zone) return
    let cancelled = false
    const controller = new AbortController()
    const timer = setTimeout(() => {
      apiPost('/scenarios', { zone_id: zone.id, year: simYear, scenario: simScenario }, { signal: controller.signal })
        .then((data) => {
          if (!cancelled) setSim({ data, error: '' })
        })
        .catch((err) => {
          if (!cancelled && err.name !== 'AbortError') setSim({ data: null, error: err.message })
        })
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
      controller.abort()
    }
  }, [zone, simYear, simScenario, live])

  const scenario = sim.data?.zone_id === zone?.id && sim.data?.scenario === simScenario ? sim.data : null
  const dash = locale === 'en' ? 'Not available' : 'Belum tersedia'

  return (
    <section className="relative isolate min-h-[760px] flex-1 overflow-hidden bg-map text-white lg:min-h-0">
      <div className="absolute inset-0">{zone && <GambutScene zone={zone} scenario={scenario} terrainHeatmap={terrainHeatmap} />}</div>

      <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="pointer-events-auto max-w-xl rounded-xl border border-panel-line bg-panel/90 p-4 backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-2 text-xs text-panel-muted">
              <span className="size-2 rounded-full bg-forest" />
              04 / {t('twin.simulation')} · {zone?.name}
            </p>
            <span className="rounded-full bg-white/10 px-2 py-0.5 font-mono text-[10px] text-slate-200">
              {locale === 'en' ? 'Model Projection' : 'Proyeksi Simulasi'}
            </span>
          </div>
          <h1 className="mt-1 font-display text-lg font-semibold leading-snug">{t('twin.year', { year: simYear })}</h1>
          {!live && <p className="mt-1 text-sm text-warn">{t('twin.backendRequired')}</p>}
          {terrainHeatmap && (
            <p className="mt-1 text-xs text-panel-muted">
              {t('twin.elevation')} {terrainHeatmap.min_elevation_m.toFixed(1)}–{terrainHeatmap.max_elevation_m.toFixed(1)} m
            </p>
          )}
          {live && terrainError && (
            <p className="mt-1 text-xs text-warn">{t('twin.elevationUnavailable')}</p>
          )}
          {sim.error && <p role="alert" className="mt-1 text-sm text-danger">{sim.error}</p>}
          {rec && (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {[...rec.actions].sort((a, b) => a.step - b.step).map((a) => {
                const done = a.target_year <= simYear
                return (
                  <li
                    key={a.step}
                    className={`rounded-full px-2.5 py-1 text-xs ring-1 ${done ? 'bg-forest/20 text-forest ring-forest/40' : 'text-panel-muted ring-panel-line'}`}
                  >
                    Thn {a.target_year} · {a.action}
                  </li>
                )
              })}
            </ul>
          )}

          <div className="mt-3 border-t border-panel-line pt-2">
            <button
              type="button"
              aria-expanded={showAssumptions}
              onClick={() => setShowAssumptions((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-panel-muted hover:text-white"
            >
              <Info className="size-3.5" />
              {locale === 'en' ? 'Simulation Assumptions & Uncertainty' : 'Asumsi & Batasan Simulasi'}
            </button>
            {showAssumptions && (
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-300">
                {locale === 'en'
                  ? 'Values above are scenario projections based on peat depth and rewetting assumptions, not field-measured outcomes. Actual growth depends on seasonal rainfall and fire prevention.'
                  : 'Nilai proyeksi merupakan estimasi skenario model berdasarkan ketebalan gambut dan asumsi pembasahan kembali, bukan pengukuran lapangan langsung. Pertumbuhan nyata dipengaruhi curah hujan dan pencegahan api.'}
              </p>
            )}
          </div>
        </div>

        <div className="pointer-events-auto grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metric label={`${t('twin.waterTable')} (Est.)`} value={scenario?.water_table_cm != null ? `${scenario.water_table_cm.toFixed(1)} cm` : dash} className="text-sky-400" />
          <Metric label={`${t('twin.canopyRecovery')} (Est.)`} value={scenario?.canopy_recovery_percent != null ? `${scenario.canopy_recovery_percent.toFixed(0)}%` : dash} className="text-forest" />
          <Metric label={`${t('twin.carbon')} (Est.)`} value={scenario?.carbon_sequestration_t_per_ha != null ? `${scenario.carbon_sequestration_t_per_ha.toFixed(1)} tC/Ha` : dash} className="text-white" />
          <Metric label={t('twin.restoredTrees')} value={scenario?.restored_tree_count ?? dash} className="text-white" />
        </div>
      </div>

      <section
        aria-label={t('twin.controls')}
        className="absolute inset-x-3 bottom-3 z-10 rounded-xl border border-panel-line bg-panel/95 p-4 backdrop-blur"
      >
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:gap-6">
          <div className="shrink-0">
            <p className="mb-1.5 text-xs text-panel-muted">{t('twin.interventionScenario')}</p>
            <div className="flex gap-1 rounded-lg bg-black/25 p-1">
              <button
                type="button"
                aria-pressed={simScenario === 'no_intervention'}
                onClick={() => setSimScenario('no_intervention')}
                className={`min-h-[36px] rounded px-3 py-1.5 text-xs font-semibold transition-colors ${
                  simScenario === 'no_intervention'
                    ? 'bg-warn text-warn-ink'
                    : 'text-panel-muted hover:text-white'
                }`}
              >
                {t('twin.noIntervention')}
              </button>
              <button
                type="button"
                aria-pressed={simScenario === 'rewetting'}
                onClick={() => setSimScenario('rewetting')}
                className={`min-h-[36px] rounded px-3 py-1.5 text-xs font-semibold transition-colors ${
                  simScenario === 'rewetting'
                    ? 'bg-forest text-[#002113]'
                    : 'text-panel-muted hover:text-white'
                }`}
              >
                {t('twin.rewetting')}
              </button>
            </div>
          </div>

          <div className="min-w-0 flex-1">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {[
                  [0, locale === 'en' ? 'Yr 0: Post-Fire' : 'Th 0: Pascakebakaran'],
                  [5, locale === 'en' ? 'Yr 5: Young Forest' : 'Th 5: Hutan Muda'],
                  [10, locale === 'en' ? 'Yr 10: Recovered' : 'Th 10: Ekosistem Pulih'],
                ].map(([yr, lbl]) => (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => setSimYear(yr)}
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors ${
                      simYear === yr ? 'bg-forest text-[#002113]' : 'bg-white/10 text-slate-300 hover:bg-white/20'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <span className="font-mono text-sm font-bold text-forest">{t('twin.year', { year: simYear })}</span>
            </div>
            <input
              id="year" type="range" min="0" max="10" step="1" value={simYear}
              aria-label={t('twin.timeline')}
              onChange={(e) => setSimYear(Number(e.target.value))}
              className="w-full accent-forest"
            />
          </div>

          <Link
            href="/contribution"
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg bg-forest px-4 py-2.5 text-xs font-bold text-[#002113] transition-colors hover:bg-forest/90"
          >
            <span>{locale === 'en' ? 'Make This Scenario Real — Contribute' : 'Wujudkan Skenario Hijau Ini — Berkontribusi'}</span>
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </section>
    </section>
  )
}
