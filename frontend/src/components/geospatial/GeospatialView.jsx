'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { Droplet, Flame, Layers, LocateFixed, Leaf, Sprout, TriangleAlert } from 'lucide-react'
import { useZones } from '@/components/ZonesProvider'
import { Badge } from '@/components/ui'
import useApi from '@/hooks/useApi'
import { SEVERITY_CLASSES, formatDate, priorityTone } from '@/lib/zones'
import { legendFor } from './ZoneMap'
import { useI18n } from '@/i18n/I18nProvider'

function MapLoading() {
  const { t } = useI18n()
  return <div className="grid h-full place-items-center text-sm text-panel-muted">{t('map.loading')}</div>
}

// Leaflet butuh `window`, jadi hanya dirender di browser.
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

function Kpi({ icon: Icon, iconClass, label, value, valueClass = '', sub }) {
  return (
    <article className="rounded-md border border-panel-line bg-panel/95 px-3 py-2 text-white backdrop-blur">
      <header className="flex items-center justify-between gap-2 text-xs text-panel-muted">
        <h2 className="font-medium">{label}</h2>
        <Icon className={`size-4 ${iconClass}`} />
      </header>
      <div className="mt-1 flex items-baseline justify-between gap-2">
        <p className={`whitespace-nowrap font-display text-lg font-bold sm:text-xl ${valueClass}`}>{value}</p>
        <span className="truncate font-mono text-[11px] text-panel-muted">{sub}</span>
      </div>
    </article>
  )
}

// Metadata model dari GET /api/model/metadata. Hanya field yang ada yang ditampilkan.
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
        <h3 className="font-semibold">{data.model ?? t('map.classifier')}</h3>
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
          <h4 className="mb-1 font-semibold">{t('map.modelHistory')}</h4>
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
            <p className="mt-1 text-panel-muted">
              {t('map.fallbackNote')}
            </p>
          )}
        </div>
      )}
      {runsError && <p className="text-xs text-danger">{runsError}</p>}
    </div>
  )
}

function LayerPanel({
  layer, setLayer, tileOn, setTileOn, opacity, setOpacity, source, observedAt,
  showContours, setShowContours, showHotspots, setShowHotspots,
  showBurnedArea, setShowBurnedArea, contourCount, hotspotCount, burnedAreaCount, overlayError,
  elevationHeatmap,
}) {
  const { locale, t } = useI18n()
  const priorities = PRIORITIES.map(({ code, labelKey }) => ({ code, label: t(labelKey) }))
  const severityClasses = SEVERITY_CLASSES.map((item, index) => ({ ...item, short: t(SEVERITY_LABEL_KEYS[index]) }))
  const legend = legendFor(layer, severityClasses, priorities, elevationHeatmap, t)
  return (
    <aside
      aria-label={`${t('map.layer')} & ${t('map.analysis')}`}
      className="space-y-4 border-t border-panel-line bg-panel/95 p-4 text-sm text-white backdrop-blur lg:absolute lg:bottom-3 lg:left-3 lg:z-[1000] lg:max-h-[calc(100%-7.5rem)] lg:w-72 lg:overflow-y-auto lg:rounded-lg lg:border"
    >
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 font-semibold">
          <Layers className="size-4 text-forest" /> {t('map.layer')}
        </h2>
        {observedAt && <span className="text-[11px] text-panel-muted">{t('map.observation')} {formatDate(observedAt, locale)}</span>}
      </div>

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

      <fieldset className="space-y-1.5">
        <legend className="sr-only">{t('map.layers')}</legend>
        {LAYERS.map(({ id, labelKey }) => (
          <label key={id} className="flex cursor-pointer items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-2">
              <input type="radio" name="layer" checked={layer === id} onChange={() => setLayer(id)} className="accent-forest" />
              {t(labelKey)}
            </span>
            <span className={layer === id ? 'text-forest' : 'text-panel-muted'}>{layer === id ? t('map.active') : t('map.off')}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className="space-y-1.5 border-t border-panel-line pt-3">
        <legend className="text-xs font-semibold">{t('map.analysis')}</legend>
        {[
          [showContours, setShowContours, t('map.contours'), contourCount],
          [showHotspots, setShowHotspots, t('map.hotspots'), hotspotCount],
          [showBurnedArea, setShowBurnedArea, t('map.burnedReference'), burnedAreaCount],
        ].map(([checked, setChecked, label, count]) => (
          <label key={label} className="flex cursor-pointer items-center justify-between gap-2 text-xs">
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
        <h3 className="text-xs font-semibold">{legend.title}</h3>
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
  )
}

function Row({ label, children }) {
  return (
    <>
      <dt className="text-panel-muted">{label}</dt>
      <dd className="text-right font-mono">{children}</dd>
    </>
  )
}

function Inspector({ zone, source, onFocus, onRecommend }) {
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
  return (
    <aside
      aria-label={t('map.selectedZone')}
      className="flex shrink-0 flex-col justify-between gap-5 border-t border-panel-line bg-panel p-5 text-white lg:w-80 lg:overflow-y-auto lg:border-l lg:border-t-0 xl:w-[340px]"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="text-xs text-panel-muted">{t('map.selectedZone')}</span>
            <h2 className="font-display text-lg font-semibold leading-snug">{zone.name}</h2>
            <p className="font-mono text-xs text-panel-muted">{zone.id} · {zone.area} Ha</p>
          </div>
          <button
            onClick={onFocus}
            aria-label={t('map.focus')}
            title={t('map.focus')}
            className="rounded-md border border-panel-line p-2 text-panel-muted hover:bg-panel-line hover:text-white"
          >
            <LocateFixed className="size-4" />
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          <Badge tone={zone.tone} dot={zone.severityColor}>{localizedSeverity(zone.severity, t)}</Badge>
          <Badge tone={priorityTone(zone.priorityCode)}>{PRIORITY_LABEL_KEYS[zone.priorityCode] ? t(PRIORITY_LABEL_KEYS[zone.priorityCode]) : zone.priorityLabel}</Badge>
          <Badge tone="hydro" dot="#0284C7">TMAT {zone.watertable != null ? `${zone.watertable} cm` : '—'}</Badge>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-md border border-panel-line bg-black/20 p-3">
            <p className="text-xs text-panel-muted">{t('map.dnbrValue')}</p>
            <p className={`font-mono text-xl font-bold ${zone.high ? 'text-danger' : 'text-warn'}`}>
              {zone.dnbr != null ? `${zone.dnbr >= 0 ? '+' : ''}${zone.dnbr.toFixed(2)}` : '—'}
            </p>
          </div>
          <div className="rounded-md border border-panel-line bg-black/20 p-3">
            <p className="text-xs text-panel-muted">{t('map.postBurnNdvi')}</p>
            <p className="font-mono text-xl font-bold text-warn">{zone.ndvi != null ? zone.ndvi.toFixed(2) : '—'}</p>
          </div>
        </div>

        <div className="rounded-md border border-panel-line bg-black/20 p-3">
          <h3 className="mb-2 text-xs font-semibold">{t('map.peatTopography')}</h3>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-xs">
            <Row label={t('map.nbrBeforeAfter')}>{zone.nbrPre != null && zone.nbrPost != null ? `${zone.nbrPre.toFixed(2)} → ${zone.nbrPost.toFixed(2)}` : '—'}</Row>
            <Row label={t('map.peatDepth')}>{zone.depth != null ? `${zone.depth.toFixed(1)} m` : '—'}</Row>
            <Row label={t('map.channelDistance')}>{zone.distance != null ? `${zone.distance} m` : '—'}</Row>
            {zone.elevationM != null && <Row label={t('map.elevation')}>{t('map.perPixelElevation')}</Row>}
            {zone.rainPostMm != null && <Row label={t('map.postBurnRain')}>{zone.rainPostMm.toFixed(0)} mm</Row>}
            {mon && (
              <>
                <Row label={t('monitor.peatHealth')}>{mon.peat_health_index != null ? mon.peat_health_index.toFixed(1) : '—'}</Row>
                <Row label={t('monitor.canopyRecovery')}>{mon.canopy_recovery_percent != null ? `${mon.canopy_recovery_percent}%` : '—'}</Row>
              </>
            )}
          </dl>
          {mon && <p className="mt-2 text-xs text-panel-muted">{t('monitor.recoveryStatus')}: {localizedRecoveryStatus(mon.recovery_status, t)}</p>}
        </div>

        {(featureStats.length > 0 || classAreas.length > 0 || zone.classProbabilities) && (
          <div className="space-y-3 rounded-md border border-panel-line bg-black/20 p-3">
            <h3 className="text-xs font-semibold">{t('map.zoneModelAnalysis')}</h3>
            {zone.severityClass != null && (
              <p className="text-xs text-panel-muted">
                {locale === 'id' ? 'Kelas' : 'Class'} {zone.severityClass} · {zone.pixelCount?.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US') ?? '—'} {locale === 'id' ? 'piksel' : 'pixels'}
                {zone.lastRunId != null && ` · run #${zone.lastRunId}`}
              </p>
            )}
            {classAreas.length > 0 && (
              <div>
                <h4 className="mb-1 text-xs text-panel-muted">{t('map.classArea')}</h4>
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
                  {classAreas.map(([classId, area]) => (
                    <Row key={classId} label={SEVERITY_CLASSES[Number(classId)]?.short ?? `${locale === 'id' ? 'Kelas' : 'Class'} ${classId}`}>
                      {Number(area).toLocaleString(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 2 })}
                    </Row>
                  ))}
                </dl>
              </div>
            )}
            {zone.classProbabilities && Object.keys(zone.classProbabilities).length > 0 && (
              <div>
                <h4 className="mb-1 text-xs text-panel-muted">{t('map.classProbability')}</h4>
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
                  {Object.entries(zone.classProbabilities).map(([classId, probability]) => (
                    <Row key={classId} label={SEVERITY_CLASSES[Number(classId)]?.short ?? `${locale === 'id' ? 'Kelas' : 'Class'} ${classId}`}>
                      {(Number(probability) * 100).toFixed(1)}%
                    </Row>
                  ))}
                </dl>
              </div>
            )}
            {featureStats.length > 0 && (
              <div>
                <h4 className="mb-1 text-xs text-panel-muted">{t('map.featureAverage')}</h4>
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
                  {featureStats.map(([name, stats]) => (
                    <Row key={name} label={name}>
                      {Number(stats.mean).toFixed(3)} ± {Number.isFinite(stats.std) ? Number(stats.std).toFixed(3) : '—'}
                    </Row>
                  ))}
                </dl>
              </div>
            )}
          </div>
        )}

        <div className="rounded-md border border-panel-line bg-black/20 p-3">
          <h3 className="mb-2 text-xs font-semibold">{t('map.predictionHistory')}</h3>
          {historyLoading && <p className="text-xs text-panel-muted">{t('map.loadingHistory')}</p>}
          {historyError && <p className="text-xs text-danger">{historyError}</p>}
          {!historyLoading && !historyError && (!Array.isArray(history) || history.length === 0) && (
            <p className="text-xs text-panel-muted">{t('map.noHistory')}</p>
          )}
          {Array.isArray(history) && history.length > 0 && (
            <ol className="space-y-2 text-xs">
              {history.slice(0, 5).map((prediction) => (
                <li key={prediction.id} className="flex justify-between gap-3 border-b border-panel-line pb-1.5 last:border-0">
                  <span>
                    <span className="block font-medium">{prediction.severity_label ?? `Kelas ${prediction.predicted_class}`}</span>
                    <span className="text-panel-muted">
                      Run #{prediction.run_id ?? '—'} · {prediction.created_at ? new Date(prediction.created_at).toLocaleString(locale === 'id' ? 'id-ID' : 'en-US') : '—'}
                    </span>
                  </span>
                  <span className="whitespace-nowrap font-mono">
                    {prediction.confidence != null ? `${(prediction.confidence * 100).toFixed(1)}%` : '—'}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <p className="text-xs text-panel-muted">
          {t('map.observation')} {formatDate(zone.observedAt, locale)}
          {zone.confidence != null && ` · ${t('map.confidence')} ${(zone.confidence * 100).toFixed(1)}%`}
          {zone.eventId && ` · ${zone.eventId}`}
        </p>
      </div>

      <div className="space-y-2">
        <button
          onClick={onRecommend}
          className="flex w-full items-center justify-center gap-2 rounded-md bg-forest px-4 py-2.5 text-sm font-semibold text-[#002113] hover:bg-forest/90"
        >
          <Leaf className="size-4" /> {t('map.viewRecommendations')}
        </button>
        <p className="text-center text-xs text-panel-muted">{t('map.mapHint')}</p>
      </div>
    </aside>
  )
}

export default function GeospatialView() {
  const { locale, t } = useI18n()
  const router = useRouter()
  const { zones, selected, setSelected, source } = useZones()
  const [layer, setLayer] = useState('dnbr')
  const [opacity, setOpacity] = useState(85)
  const [tileOn, setTileOn] = useState(true)
  const [focusTick, setFocusTick] = useState(0)
  const [showContours, setShowContours] = useState(false)
  const [showHotspots, setShowHotspots] = useState(false)
  const [showBurnedArea, setShowBurnedArea] = useState(false)
  const { data: contours, error: contourError } = useApi(source === 'api' && showContours ? '/severity-contours' : null)
  const { data: hotspots, error: hotspotError } = useApi(source === 'api' && showHotspots ? '/hotspots?limit=1000' : null)
  const { data: burnedArea, error: burnedAreaError } = useApi(source === 'api' && showBurnedArea ? '/burned-area-reference?limit=1000' : null)

  const zone = zones.find((z) => z.id === selected) ?? zones[0]
  const {
    data: elevationHeatmap,
    error: elevationHeatmapError,
  } = useApi(source === 'api' && layer === 'elevation' && zone
    ? `/terrain/${encodeURIComponent(zone.id)}/elevation`
    : null)
  const totalArea = zones.reduce((sum, z) => sum + z.area, 0)
  const highCount = zones.filter((z) => z.high).length
  const criticalCount = zones.filter((z) => z.critical).length
  const priority1 = zones.filter((z) => z.priorityCode === 'PRIORITY_1').length
  const ndviZones = zones.filter((z) => z.ndvi != null)
  const avgNdvi = ndviZones.length
    ? ndviZones.reduce((sum, z) => sum + z.ndvi, 0) / ndviZones.length
    : null

  return (
    <div className="flex flex-1 flex-col lg:min-h-0 lg:flex-row">
      <section className="relative isolate flex flex-col bg-map lg:min-w-0 lg:flex-1">
        <div className="z-[1000] grid grid-cols-2 gap-2 p-2 lg:absolute lg:inset-x-3 lg:top-3 lg:grid-cols-4 lg:p-0">
          <Kpi
            icon={Flame} iconClass="text-orange-500" label={t('map.totalAffected')}
            value={`${totalArea.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} Ha`}
            sub={`${zones.length} ${t('monitor.zone')}`}
          />
          <Kpi
            icon={TriangleAlert} iconClass="text-danger" label={t('map.highSeverity')}
            value={`${highCount} ${t('monitor.zone')}`} valueClass="text-danger" sub={`${criticalCount} ${t('map.high')}`}
          />
          <Kpi
            icon={Sprout} iconClass="text-forest" label={t('map.avgPostNdvi')}
            value={avgNdvi != null ? avgNdvi.toFixed(2) : '—'} sub={t('map.postBurn')}
          />
          <Kpi
            icon={Droplet} iconClass="text-hydro" label={t('map.priorityOne')}
            value={`${priority1} ${t('monitor.zone')}`} valueClass="text-forest" sub={t('map.ofZones', { count: zones.length })}
          />
        </div>

        <div className="relative h-[58dvh] min-h-[380px] lg:absolute lg:inset-0 lg:h-auto">
          <ZoneMap
            zones={zones} selected={zone?.id} onSelect={setSelected} layer={layer}
            tileOpacity={tileOn ? opacity / 100 : 0.3} focusTick={focusTick}
            contours={contours} hotspots={hotspots} burnedArea={burnedArea}
            elevationHeatmap={elevationHeatmap}
            t={t}
          />
        </div>

        <LayerPanel
          layer={layer} setLayer={setLayer} tileOn={tileOn} setTileOn={setTileOn}
          opacity={opacity} setOpacity={setOpacity} source={source} observedAt={zone?.observedAt}
          showContours={showContours} setShowContours={setShowContours}
          showHotspots={showHotspots} setShowHotspots={setShowHotspots}
          showBurnedArea={showBurnedArea} setShowBurnedArea={setShowBurnedArea}
          contourCount={contours?.features?.length} hotspotCount={hotspots?.features?.length}
          burnedAreaCount={burnedArea?.features?.length}
          overlayError={elevationHeatmapError || contourError || hotspotError || burnedAreaError}
          elevationHeatmap={elevationHeatmap}
        />
      </section>

      {zone && (
        <Inspector
          zone={zone} source={source}
          onFocus={() => setFocusTick((n) => n + 1)}
          onRecommend={() => router.push('/eco-recommend')}
        />
      )}
    </div>
  )
}
