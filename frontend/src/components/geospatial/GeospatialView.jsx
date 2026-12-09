'use client'

import { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { ArrowRight, Layers, LocateFixed, Search, SlidersHorizontal, X } from 'lucide-react'
import { useZones } from '@/components/ZonesProvider'
import { Badge, InfoTooltip, TechnicalAccordion, formatMeasured } from '@/components/ui'
import NextStepBanner from '@/components/NextStepBanner'
import useApi from '@/hooks/useApi'
import { SEVERITY_CLASSES, formatDate, priorityTone } from '@/lib/zones'
import { legendFor } from './ZoneMap'
import { useI18n } from '@/i18n/I18nProvider'

function MapLoading() {
  const { t } = useI18n()
  return <div className="grid h-full place-items-center text-sm text-panel-muted">{t('map.loading')}</div>
}

const ZoneMap = dynamic(() => import('./ZoneMap'), {
  ssr: false,
  loading: MapLoading,
})

const LAYERS = [
  { id: 'dnbr', labelKey: 'map.severity' },
  { id: 'ndvi', labelKey: 'map.ndvi' },
  { id: 'priority', labelKey: 'map.priority' },
  { id: 'elevation', labelKey: 'map.elevation' },
]
const PRIORITIES = [
  { code: 'PRIORITY_1', labelKey: 'map.criticalPriority' },
  { code: 'PRIORITY_2', labelKey: 'map.mediumPriority' },
  { code: 'PRIORITY_3', labelKey: 'map.naturalPriority' },
]
const MODEL_RUN_STATUS_KEYS = {
  trained: 'map.modelTrained',
  fallback_not_trained: 'map.modelFallback',
  pending: 'map.modelPending',
  running: 'map.modelRunning',
  done: 'map.modelDone',
  failed: 'map.modelFailed',
}
const SEVERITY_LABEL_KEYS = [
  'map.unburned',
  'map.severityLow',
  'map.severityModerateLow',
  'map.severityModerateHigh',
  'map.severityHigh',
]
const PRIORITY_LABEL_KEYS = {
  PRIORITY_1: 'map.priority1',
  PRIORITY_2: 'map.priority2',
  PRIORITY_3: 'map.priority3',
}

function localizedSeverity(severity, t) {
  const keys = {
    'Tidak Terbakar': 'map.unburned',
    'Keparahan Rendah': 'map.severityLow',
    'Keparahan Sedang-Rendah': 'map.severityModerateLow',
    'Keparahan Sedang-Tinggi': 'map.severityModerateHigh',
    'Keparahan Tinggi': 'map.severityHigh',
  }
  return keys[severity] ? t(keys[severity]) : severity
}

function localizedRecoveryStatus(status, t) {
  if (status?.includes('Kritis')) return t('monitor.critical')
  if (status?.includes('Awal')) return t('monitor.early')
  if (status?.includes('Progresif')) return t('monitor.progressive')
  return status
}

function plainZoneSummary(zone, locale) {
  const isEn = locale === 'en'
  const dry = zone.watertable != null && zone.watertable <= -40
  if (zone.high) {
    return isEn
      ? `This zone experienced severe fire impact${dry ? ' with a low water table, making it vulnerable to repeat dry-season fires' : ''}.`
      : `Area ini mengalami kebakaran berat${dry ? ' dengan muka air gambut rendah sehingga rentan terbakar ulang saat kemarau' : ' dan membutuhkan pemulihan prioritas'}.`
  }
  if (zone.severity === 'Keparahan Sedang-Rendah') {
    return isEn
      ? 'This zone sustained moderate fire impact and is suitable for enrichment planting and water-table monitoring.'
      : 'Area ini terdampak kebakaran sedang dan cocok untuk penanaman pengayaan serta pemantauan muka air.'
  }
  return isEn
    ? 'Vegetation cover is relatively stable; focus on fire patrol and natural regeneration support.'
    : 'Tutupan lahan relatif stabil; fokus pada patroli pencegahan api dan dukungan regenerasi alami.'
}

function ModelSummary({ source }) {
  const { locale, t } = useI18n()
  const { data, error: metadataError } = useApi(source === 'api' ? '/model/metadata' : null)
  const { data: runs, error: runsError } = useApi(source === 'api' ? '/model/runs' : null)
  if (!data) {
    return metadataError ? <p className="border-t border-panel-line pt-3 text-xs text-danger">{metadataError}</p> : null
  }
  const features = Array.isArray(data.feature_importance) ? data.feature_importance : []
  const recentRuns = Array.isArray(runs) ? runs.slice(0, 3) : []
  return (
    <div className="space-y-2 border-t border-panel-line pt-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-white">{data.model ?? t('map.classifier')}</h3>
        {typeof data.accuracy_percent === 'number' && (
          <span className="font-mono font-bold text-forest">{data.accuracy_percent.toFixed(1)}%</span>
        )}
      </div>
      {data.validation && <p className="text-panel-muted">{t('map.accuracy')} {data.validation}</p>}
      {features.length > 0 && (
        <ul className="space-y-1.5">
          {features.map((f) => (
            <li key={f.feature}>
              <div className="flex justify-between text-panel-muted">
                <span>{f.feature}{f.feature_group ? ` · ${f.feature_group}` : ''}</span>
                <span className="font-mono">{Number(f.importance).toFixed(2)}</span>
              </div>
              <div className="mt-0.5 h-1 rounded-full bg-panel-line">
                <div className="h-1 rounded-full bg-forest" style={{ width: `${Math.min(100, Math.max(0, f.importance * 100))}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {recentRuns.length > 0 && (
        <div className="border-t border-panel-line pt-2">
          <h4 className="mb-1 font-semibold text-white">{t('map.modelHistory')}</h4>
          <ul className="space-y-1 text-panel-muted">
            {recentRuns.map((run) => (
              <li key={run.id} className="flex justify-between gap-2">
                <span className={run.status === 'fallback_not_trained' ? 'text-warn' : ''}>
                  Run #{run.id} · {MODEL_RUN_STATUS_KEYS[run.status] ? t(MODEL_RUN_STATUS_KEYS[run.status]) : run.status.replaceAll('_', ' ')}
                </span>
                <time>{new Date(run.created_at).toLocaleDateString(locale === 'id' ? 'id-ID' : 'en-US')}</time>
              </li>
            ))}
          </ul>
          {recentRuns.some((run) => run.status === 'fallback_not_trained') && (
            <p className="mt-1 text-panel-muted">{t('map.fallbackNote')}</p>
          )}
        </div>
      )}
      {runsError && <p className="text-xs text-danger">{runsError}</p>}
    </div>
  )
}

function TechDrawer({
  open, onClose, layer, setLayer, tileOn, setTileOn, opacity, setOpacity, source, observedAt,
  showContours, setShowContours, showHotspots, setShowHotspots,
  showBurnedArea, setShowBurnedArea, contourCount, hotspotCount, burnedAreaCount, overlayError,
  elevationHeatmap,
}) {
  const { locale, t } = useI18n()
  const priorities = PRIORITIES.map(({ code, labelKey }) => ({ code, label: t(labelKey) }))
  const severityClasses = SEVERITY_CLASSES.map((item, index) => ({ ...item, short: t(SEVERITY_LABEL_KEYS[index]) }))
  const legend = legendFor(layer, severityClasses, priorities, elevationHeatmap, t)

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'en' ? 'GIS Layers & AI Model Analytics' : 'Layer & Analitik GIS'}
      className="fixed inset-0 z-[2100] flex bg-black/50 backdrop-blur-xs"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-sm flex-col gap-4 overflow-y-auto border-r border-panel-line bg-panel p-5 text-sm text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-panel-line pb-3">
          <div className="flex items-center gap-2">
            <Layers className="size-4 text-forest" />
            <h2 className="font-display text-base font-semibold">
              {locale === 'en' ? 'GIS Layers & AI Analytics' : 'Layer & Analitik GIS'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={locale === 'en' ? 'Close drawer' : 'Tutup panel'}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-panel-line text-panel-muted hover:bg-white/10 hover:text-white"
          >
            <X className="size-4" />
          </button>
        </div>

        {observedAt && (
          <p className="font-mono text-[11px] text-panel-muted">
            {t('map.observation')} {formatDate(observedAt, locale)}
          </p>
        )}

        <div className="space-y-2">
          <label className="flex items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-2">
              <input type="checkbox" checked={tileOn} onChange={(e) => setTileOn(e.target.checked)} className="accent-forest" />
              {t('map.base')}
            </span>
            <span className="font-mono text-forest">{opacity}%</span>
          </label>
          <input
            type="range" min="0" max="100" value={opacity} aria-label={t('map.opacity')}
            onChange={(e) => setOpacity(Number(e.target.value))}
            className="w-full accent-forest"
          />
        </div>

        <fieldset className="space-y-1.5 border-t border-panel-line pt-3">
          <legend className="mb-1 text-xs font-semibold text-white">{t('map.layers')}</legend>
          {LAYERS.map(({ id, labelKey }) => (
            <label key={id} className="flex min-h-[32px] cursor-pointer items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-2">
                <input type="radio" name="layer-drawer" checked={layer === id} onChange={() => setLayer(id)} className="accent-forest" />
                {t(labelKey)}
              </span>
              <span className={layer === id ? 'text-forest' : 'text-panel-muted'}>{layer === id ? t('map.active') : t('map.off')}</span>
            </label>
          ))}
        </fieldset>

        <fieldset className="space-y-1.5 border-t border-panel-line pt-3">
          <legend className="mb-1 text-xs font-semibold text-white">{t('map.analysis')}</legend>
          {[
            [showContours, setShowContours, t('map.contours'), contourCount],
            [showHotspots, setShowHotspots, t('map.hotspots'), hotspotCount],
            [showBurnedArea, setShowBurnedArea, t('map.burnedReference'), burnedAreaCount],
          ].map(([checked, setChecked, label, count]) => (
            <label key={label} className="flex min-h-[32px] cursor-pointer items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-2">
                <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} className="accent-forest" />
                {label}
              </span>
              {checked && <span className="font-mono text-panel-muted">{count ?? '…'}</span>}
            </label>
          ))}
          {overlayError && <p className="text-xs text-danger">{overlayError}</p>}
        </fieldset>

        <div className="space-y-1.5 border-t border-panel-line pt-3">
          <h3 className="text-xs font-semibold text-white">{legend.title}</h3>
          {legend.rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-2">
                <span className="size-3 rounded-sm" style={{ background: row.color }} />
                {row.label}
              </span>
              {row.range && <span className="font-mono text-[11px] text-panel-muted">{row.range}</span>}
            </div>
          ))}
        </div>

        <ModelSummary source={source} />
      </aside>
    </div>
  )
}

function TechRow({ label, children }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-mono text-ink">{children}</dd>
    </>
  )
}

function ZoneInspector({ zone, source, onFocus, onClose, onRecommend }) {
  const { locale, t } = useI18n()
  const { data: mon } = useApi(source === 'api' ? `/zones/${zone.id}/monitoring` : null)
  const { data: history, loading: historyLoading, error: historyError } = useApi(
    source === 'api' ? `/zones/${zone.id}/predictions` : null,
  )
  const featureStats = Object.entries(zone.featureMeans ?? {}).filter(
    ([name, stats]) => !['elevation_m', 'slope_deg'].includes(name) && Number.isFinite(stats?.mean),
  )
  const classAreas = Object.entries(zone.areaByClassHa ?? {}).filter(
    ([, area]) => Number.isFinite(Number(area)),
  )

  const ndviPct = zone.ndvi != null ? Math.min(100, Math.max(8, Math.round(zone.ndvi * 100))) : 0
  const waterPct = zone.watertable != null ? Math.min(100, Math.max(10, Math.round((Math.abs(zone.watertable) / 100) * 100))) : 0
  const waterTooDry = zone.watertable != null && zone.watertable <= -40

  return (
    <aside
      aria-label={t('map.selectedZone')}
      className="flex flex-col justify-between gap-4 rounded-xl border border-line bg-white p-5 text-ink shadow-xl lg:absolute lg:bottom-4 lg:right-4 lg:top-4 lg:z-[1000] lg:w-[370px] lg:overflow-y-auto"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-outline">
              {locale === 'en' ? 'SELECTED ZONE' : 'ZONA TERPILIH'}
            </span>
            <h2 className="font-display text-xl font-bold leading-snug text-ink">{zone.name}</h2>
            <p className="font-mono text-xs text-muted">
              {zone.area.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 })} Ha
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onFocus}
              aria-label={t('map.focus')}
              title={t('map.focus')}
              className="inline-flex size-9 items-center justify-center rounded-lg border border-line text-muted hover:bg-surface hover:text-ink"
            >
              <LocateFixed className="size-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={locale === 'en' ? 'Close zone inspector' : 'Tutup detail zona'}
              title={locale === 'en' ? 'Close panel (keeps active zone)' : 'Tutup panel (zona tetap terpilih)'}
              className="inline-flex size-9 items-center justify-center rounded-lg border border-line text-muted hover:bg-surface hover:text-ink"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Badge tone={priorityTone(zone.priorityCode)}>
            {PRIORITY_LABEL_KEYS[zone.priorityCode] ? t(PRIORITY_LABEL_KEYS[zone.priorityCode]) : zone.priorityLabel}
          </Badge>
          <Badge tone={zone.tone} dot={zone.severityColor}>
            {localizedSeverity(zone.severity, t)}
          </Badge>
        </div>

        <p className="text-xs leading-relaxed text-muted">{plainZoneSummary(zone, locale)}</p>

        {/* 3 Layperson Visual Gauges */}
        <div className="space-y-3 rounded-lg border border-line bg-surface/60 p-3.5">
          <div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1 font-semibold text-ink">
                {locale === 'en' ? 'Vegetation Health' : 'Kondisi Vegetasi'}
                <InfoTooltip
                  term={locale === 'en' ? 'Vegetation Health (NDVI)' : 'Kondisi Vegetasi (NDVI)'}
                  definition={locale === 'en'
                    ? 'Measures green plant canopy density from Sentinel-2 satellite imagery.'
                    : 'Mengukur kerapatan kanopi hijau tanaman dari citra satelit Sentinel-2.'}
                />
              </span>
              <span className="font-mono text-xs text-muted">
                {zone.ndvi != null
                  ? (zone.ndvi < 0.45 ? (locale === 'en' ? 'Needs recovery' : 'Perlu dipulihkan') : (locale === 'en' ? 'Moderate' : 'Cukup baik'))
                  : formatMeasured(null, null, locale)}
              </span>
            </div>
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-line/60">
              <div className="h-full rounded-full bg-forest" style={{ width: `${ndviPct}%` }} />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1 font-semibold text-ink">
                {locale === 'en' ? 'Peat Water Depth' : 'Kedalaman Air Gambut'}
                <InfoTooltip
                  term={locale === 'en' ? 'Peat Water Table (TMAT)' : 'Kedalaman Air Gambut (TMAT)'}
                  definition={locale === 'en'
                    ? 'Water level below peat surface in cm. Below -40 cm increases peat fire risk.'
                    : 'Tinggi muka air tanah di bawah permukaan gambut (cm). Di bawah -40 cm membuat gambut kering & rawan terbakar.'}
                />
              </span>
              <span className={`font-mono text-xs font-semibold ${waterTooDry ? 'text-hydro' : 'text-ink'}`}>
                {zone.watertable != null
                  ? `${zone.watertable} cm · ${waterTooDry ? (locale === 'en' ? 'Too dry' : 'Terlalu kering') : (locale === 'en' ? 'Moist' : 'Basah')}`
                  : formatMeasured(null, null, locale)}
              </span>
            </div>
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-line/60">
              <div className="h-full rounded-full bg-hydro" style={{ width: `${waterPct}%` }} />
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-line/70 pt-2 text-xs">
            <span className="font-semibold text-ink">
              {locale === 'en' ? 'Fire Hotspot Risk' : 'Risiko Titik Panas'}
            </span>
            <span className={`font-mono font-bold ${zone.high ? 'text-danger-ink' : 'text-primary'}`}>
              {zone.high
                ? (locale === 'en' ? 'HIGH' : 'TINGGI')
                : (locale === 'en' ? 'CONTROLLED' : 'TERKENDALI')}
            </span>
          </div>
        </div>

        {/* Layer 2: Progressive Disclosure Scientific Details */}
        <TechnicalAccordion
          title={locale === 'en' ? 'Satellite Technical Details' : 'Detail Teknis Satelit'}
          summary="dNBR, NDVI, Elevasi, VIIRS, Random Forest"
        >
          <div className="space-y-3 text-xs">
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5">
              <TechRow label={t('map.dnbrValue')}>
                {formatMeasured(zone.dnbr, (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`, locale)}
              </TechRow>
              <TechRow label={t('map.postBurnNdvi')}>
                {formatMeasured(zone.ndvi, (v) => v.toFixed(2), locale)}
              </TechRow>
              <TechRow label={t('map.nbrBeforeAfter')}>
                {zone.nbrPre != null && zone.nbrPost != null ? `${zone.nbrPre.toFixed(2)} → ${zone.nbrPost.toFixed(2)}` : formatMeasured(null, null, locale)}
              </TechRow>
              <TechRow label={t('map.peatDepth')}>
                {formatMeasured(zone.depth, (v) => `${v.toFixed(1)} m`, locale)}
              </TechRow>
              <TechRow label={t('map.channelDistance')}>
                {formatMeasured(zone.distance, (v) => `${v} m`, locale)}
              </TechRow>
              <TechRow label={t('map.postBurnRain')}>
                {formatMeasured(zone.rainPostMm, (v) => `${v.toFixed(0)} mm`, locale)}
              </TechRow>
              {mon && (
                <>
                  <TechRow label={t('monitor.peatHealth')}>{formatMeasured(mon.peat_health_index, (v) => v.toFixed(1), locale)}</TechRow>
                  <TechRow label={t('monitor.canopyRecovery')}>{formatMeasured(mon.canopy_recovery_percent, (v) => `${v}%`, locale)}</TechRow>
                  <TechRow label={t('monitor.recoveryStatus')}>{localizedRecoveryStatus(mon.recovery_status, t)}</TechRow>
                </>
              )}
            </dl>

            {(featureStats.length > 0 || classAreas.length > 0) && (
              <div className="space-y-2 border-t border-line pt-2">
                <h4 className="font-semibold text-ink">{t('map.zoneModelAnalysis')}</h4>
                {zone.severityClass != null && (
                  <p className="text-muted">
                    {locale === 'id' ? 'Kelas' : 'Class'} {zone.severityClass} · {zone.pixelCount?.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US') ?? '—'} piksel
                  </p>
                )}
                {featureStats.length > 0 && (
                  <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
                    {featureStats.map(([name, stats]) => (
                      <TechRow key={name} label={name}>
                        {Number(stats.mean).toFixed(3)} ± {Number.isFinite(stats.std) ? Number(stats.std).toFixed(3) : '—'}
                      </TechRow>
                    ))}
                  </dl>
                )}
              </div>
            )}

            <div className="border-t border-line pt-2">
              <h4 className="mb-1 font-semibold text-ink">{t('map.predictionHistory')}</h4>
              {historyLoading && <p className="text-muted">{t('map.loadingHistory')}</p>}
              {historyError && <p className="text-danger-ink">{historyError}</p>}
              {!historyLoading && !historyError && (!Array.isArray(history) || history.length === 0) && (
                <p className="text-muted">{t('map.noHistory')}</p>
              )}
              {Array.isArray(history) && history.length > 0 && (
                <ol className="space-y-1">
                  {history.slice(0, 3).map((p) => (
                    <li key={p.id} className="flex justify-between gap-2">
                      <span>{p.severity_label ?? `Kelas ${p.predicted_class}`}</span>
                      <span className="font-mono">{p.confidence != null ? `${(p.confidence * 100).toFixed(1)}%` : '—'}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <p className="text-[11px] text-outline">
              {t('map.observation')} {formatDate(zone.observedAt, locale)}
              {zone.confidence != null && ` · ${t('map.confidence')} ${(zone.confidence * 100).toFixed(1)}%`}
            </p>
          </div>
        </TechnicalAccordion>
      </div>

      <div className="space-y-2 border-t border-line pt-3">
        <button
          type="button"
          onClick={onRecommend}
          className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary/90"
        >
          <span>{locale === 'en' ? 'See Solution & Seedlings for This Zone' : 'Lihat Solusi & Bibit Zona Ini'}</span>
          <ArrowRight className="size-4" />
        </button>
      </div>
    </aside>
  )
}

export default function GeospatialView() {
  const { locale, t } = useI18n()
  const router = useRouter()
  const { zones, activeZone, setSelected, source, mode } = useZones()
  const [layer, setLayer] = useState('dnbr')
  const [opacity, setOpacity] = useState(85)
  const [tileOn, setTileOn] = useState(true)
  const [focusTick, setFocusTick] = useState(0)
  const [showContours, setShowContours] = useState(false)
  const [showHotspots, setShowHotspots] = useState(false)
  const [showBurnedArea, setShowBurnedArea] = useState(false)
  const [search, setSearch] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(true)

  const { data: contours, error: contourError } = useApi(source === 'api' && showContours ? '/severity-contours' : null)
  const { data: hotspots, error: hotspotError } = useApi(source === 'api' && showHotspots ? '/hotspots?limit=1000' : null)
  const { data: burnedArea, error: burnedAreaError } = useApi(source === 'api' && showBurnedArea ? '/burned-area-reference?limit=1000' : null)

  const zone = activeZone ?? zones[0]
  const { data: elevationHeatmap, error: elevationHeatmapError } = useApi(
    source === 'api' && layer === 'elevation' && zone
      ? `/terrain/${encodeURIComponent(zone.id)}/elevation`
      : null,
  )

  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return []
    return zones
      .filter((z) => z.name.toLowerCase().includes(q) || z.id.toLowerCase().includes(q))
      .slice(0, 6)
  }, [zones, search])

  const selectZone = (id) => {
    setSelected(id)
    setInspectorOpen(true)
    setFocusTick((n) => n + 1)
    setSearch('')
  }

  return (
    <div className="flex flex-1 flex-col lg:min-h-0">
      <div className="relative flex flex-1 flex-col bg-map lg:min-h-0">
        {/* Map Canvas */}
        <div className="relative h-[55dvh] min-h-[380px] lg:absolute lg:inset-0 lg:h-auto">
          <ZoneMap
            zones={zones}
            selected={zone?.id}
            onSelect={(id) => {
              setSelected(id)
              setInspectorOpen(true)
            }}
            layer={layer}
            tileOpacity={tileOn ? opacity / 100 : 0.3}
            focusTick={focusTick}
            contours={contours}
            hotspots={hotspots}
            burnedArea={burnedArea}
            elevationHeatmap={elevationHeatmap}
            t={t}
          />
        </div>

        {/* Left Top Compact Control Card */}
        <section
          aria-label={locale === 'en' ? 'Map Controls' : 'Kontrol Peta Masalah'}
          className="z-[1000] m-3 space-y-3 rounded-xl border border-panel-line bg-panel/95 p-4 text-white backdrop-blur lg:absolute lg:left-4 lg:top-4 lg:m-0 lg:w-72"
        >
          <div>
            <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-forest">
              01 / {locale === 'en' ? 'UNDERSTAND THE CONDITION' : 'PAHAMI KONDISINYA'}
            </p>
            <h1 className="font-display text-lg font-bold text-white">
              {locale === 'en' ? 'Problem Map' : 'Peta Masalah'}
            </h1>
          </div>

          {/* Search Zone */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-panel-muted" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={locale === 'en' ? `Search Zone 1–${zones.length}...` : `Cari Zona 1–${zones.length}...`}
              aria-label={locale === 'en' ? 'Search zones' : 'Cari zona'}
              className="min-h-[38px] w-full rounded-lg border border-panel-line bg-map/90 pl-8 pr-3 text-xs text-white placeholder:text-panel-muted focus:border-forest focus:outline-none"
            />
            {searchResults.length > 0 && (
              <ul className="mt-1 max-h-44 overflow-y-auto rounded-lg border border-panel-line bg-map p-1 text-xs shadow-lg">
                {searchResults.map((z) => (
                  <li key={z.id}>
                    <button
                      type="button"
                      onClick={() => selectZone(z.id)}
                      className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left hover:bg-white/10"
                    >
                      <span className="truncate font-medium">{z.name}</span>
                      <span className="ml-2 font-mono text-[11px] text-panel-muted">{z.area.toFixed(0)} Ha</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 3 Simple Presets (never clears active zone) */}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={locale === 'en' ? 'Map Presets' : 'Preset Peta'}>
            <button
              type="button"
              onClick={() => setLayer('dnbr')}
              className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                layer === 'dnbr' ? 'bg-forest text-[#002113]' : 'bg-map/80 text-slate-300 ring-1 ring-panel-line hover:text-white'
              }`}
            >
              {locale === 'en' ? 'Damage' : 'Kerusakan'}
            </button>
            <button
              type="button"
              onClick={() => setLayer('priority')}
              className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                layer === 'priority' ? 'bg-forest text-[#002113]' : 'bg-map/80 text-slate-300 ring-1 ring-panel-line hover:text-white'
              }`}
            >
              {locale === 'en' ? 'Priority' : 'Prioritas'}
            </button>
            <button
              type="button"
              onClick={() => setShowHotspots((v) => !v)}
              className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                showHotspots ? 'bg-danger text-white' : 'bg-map/80 text-slate-300 ring-1 ring-panel-line hover:text-white'
              }`}
            >
              {locale === 'en' ? 'Hotspots' : 'Titik Panas'}
            </button>
          </div>

          <div className="flex items-center gap-1 text-xs text-slate-200">
            <span>{locale === 'en' ? 'Fire Severity Level' : 'Tingkat Keparahan Kebakaran'}</span>
            <InfoTooltip
              dark
              term={locale === 'en' ? 'Fire Severity (dNBR)' : 'Tingkat Keparahan Kebakaran (dNBR)'}
              definition={locale === 'en'
                ? 'Compares pre- and post-fire Sentinel-2 imagery to measure burned vegetation severity.'
                : 'Membandingkan citra satelit sebelum dan sesudah kebakaran untuk menilai tingkat kerusakan vegetasi.'}
            />
          </div>

          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-lg border border-panel-line bg-map/70 px-3 py-1.5 text-xs font-semibold text-forest hover:bg-white/10"
          >
            <SlidersHorizontal className="size-3.5" />
            <span>{locale === 'en' ? '+ GIS Layers & Analytics (Technical)' : '+ Layer & Analitik GIS (Mode Teknis)'}</span>
          </button>
        </section>

        {/* Bottom-Left Compact Legend */}
        <div className="z-[1000] mx-3 mb-3 rounded-xl border border-panel-line bg-panel/95 p-3.5 text-xs text-white backdrop-blur lg:absolute lg:bottom-4 lg:left-4 lg:m-0 lg:w-60">
          <p className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-wider text-panel-muted">
            {locale === 'en' ? 'LAND CONDITION' : 'KONDISI LAHAN'}
          </p>
          <ul className="space-y-1.5">
            <li className="flex items-center justify-between">
              <span className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-danger" />{locale === 'en' ? 'Severe Damage' : 'Rusak Berat'}</span>
              {mode === 'teknis' && <span className="font-mono text-[10px] text-panel-muted">dNBR ≥ 0.44</span>}
            </li>
            <li className="flex items-center justify-between">
              <span className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-warn" />{locale === 'en' ? 'Moderate Damage' : 'Rusak Sedang'}</span>
              {mode === 'teknis' && <span className="font-mono text-[10px] text-panel-muted">0.27–0.43</span>}
            </li>
            <li className="flex items-center justify-between">
              <span className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-forest" />{locale === 'en' ? 'Stable / Healthy' : 'Stabil / Sehat'}</span>
              {mode === 'teknis' && <span className="font-mono text-[10px] text-panel-muted">&lt; 0.27</span>}
            </li>
          </ul>
        </div>

        {/* Right Floating White Inspector Card */}
        {zone && inspectorOpen && (
          <div className="p-3 pt-0 lg:p-0">
            <ZoneInspector
              zone={zone}
              source={source}
              onFocus={() => setFocusTick((n) => n + 1)}
              onClose={() => setInspectorOpen(false)}
              onRecommend={() => router.push('/eco-recommend')}
            />
          </div>
        )}

        {zone && !inspectorOpen && (
          <button
            type="button"
            onClick={() => setInspectorOpen(true)}
            className="z-[1000] m-3 self-end rounded-lg border border-line bg-white px-4 py-2.5 text-xs font-semibold text-ink shadow-lg hover:bg-surface lg:absolute lg:right-4 lg:top-4 lg:m-0"
          >
            {locale === 'en' ? `Open Zone Detail: ${zone.name}` : `Buka Detail Zona: ${zone.name}`}
          </button>
        )}

        <TechDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          layer={layer}
          setLayer={setLayer}
          tileOn={tileOn}
          setTileOn={setTileOn}
          opacity={opacity}
          setOpacity={setOpacity}
          source={source}
          observedAt={zone?.observedAt}
          showContours={showContours}
          setShowContours={setShowContours}
          showHotspots={showHotspots}
          setShowHotspots={setShowHotspots}
          showBurnedArea={showBurnedArea}
          setShowBurnedArea={setShowBurnedArea}
          contourCount={contours?.features?.length}
          hotspotCount={hotspots?.features?.length}
          burnedAreaCount={burnedArea?.features?.length}
          overlayError={elevationHeatmapError || contourError || hotspotError || burnedAreaError}
          elevationHeatmap={elevationHeatmap}
        />
      </div>

      {/* Guided Bottom Funnel Banner */}
      <div className="shrink-0 bg-white p-3 lg:px-6">
        <NextStepBanner
          prompt={
            locale === 'en'
              ? `Seen the condition of ${zone?.name ?? 'this zone'}? Check the right seedlings & water intervention.`
              : `Sudah melihat kondisinya? Cek jenis bibit & penanganan air untuk ${zone?.name ?? 'zona ini'}.`
          }
          ctaLabel={locale === 'en' ? 'Understand Solution' : 'Pahami Solusinya'}
          href="/eco-recommend"
        />
      </div>
    </div>
  )
}
