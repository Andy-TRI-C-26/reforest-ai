// Kelas keparahan: label dan ambang dNBR sama persis dengan backend
// (services/severity.rs). Warna sama dengan `severity_color` dari backend,
// supaya legenda dan poligon peta selalu cocok.
export const SEVERITY_CLASSES = [
  { label: 'Tidak Terbakar', short: 'Tidak terbakar', range: '< 0.10', color: '#2dd4bf', tone: 'success' },
  { label: 'Keparahan Rendah', short: 'Rendah', range: '0.10 – 0.26', color: '#55b5a1', tone: 'success' },
  { label: 'Keparahan Sedang-Rendah', short: 'Sedang-rendah', range: '0.27 – 0.43', color: '#eab308', tone: 'warning' },
  { label: 'Keparahan Sedang-Tinggi', short: 'Sedang-tinggi', range: '0.44 – 0.65', color: '#f97316', tone: 'warning' },
  { label: 'Keparahan Tinggi', short: 'Tinggi', range: '≥ 0.66', color: '#ef4444', tone: 'error' },
]

const BY_LABEL = Object.fromEntries(SEVERITY_CLASSES.map((c) => [c.label, c]))
const HIGH_LABELS = new Set(['Keparahan Sedang-Tinggi', 'Keparahan Tinggi'])

const PRIORITY_LABELS = {
  PRIORITY_1: 'Prioritas 1 - Kritis',
  PRIORITY_2: 'Prioritas 2 - Sedang',
  PRIORITY_3: 'Prioritas 3 - Alami',
}
const PRIORITY_TONES = { PRIORITY_1: 'error', PRIORITY_2: 'warning', PRIORITY_3: 'success' }
export const priorityTone = (code) => PRIORITY_TONES[code] ?? 'success'

// Hanya dipakai bila data tidak membawa label keparahan (mode data lokal).
function labelFromDnbr(dnbr) {
  if (dnbr == null || Number.isNaN(dnbr)) return 'Keparahan Sedang-Rendah'
  if (dnbr < 0.1) return 'Tidak Terbakar'
  if (dnbr <= 0.26) return 'Keparahan Rendah'
  if (dnbr <= 0.43) return 'Keparahan Sedang-Rendah'
  if (dnbr <= 0.65) return 'Keparahan Sedang-Tinggi'
  return 'Keparahan Tinggi'
}

// Aturan yang sama dengan repository backend: prioritas diturunkan dari keparahan.
function priorityFromSeverity(label) {
  if (HIGH_LABELS.has(label)) return 'PRIORITY_1'
  if (label === 'Keparahan Sedang-Rendah') return 'PRIORITY_2'
  return 'PRIORITY_3'
}

function geometryToLeaflet(geometry) {
  if (!geometry) return { coords: [], points: [] }
  if (geometry.type === 'MultiPolygon') {
    const coords = geometry.coordinates.map((poly) =>
      poly.map((ring) => ring.map(([lng, lat]) => [lat, lng]))
    )
    const points = coords.flat(2)
    return { coords, points }
  }
  const coords = (geometry.coordinates ?? []).map((ring) =>
    ring.map(([lng, lat]) => [lat, lng])
  )
  const points = coords.flat(1)
  return { coords, points }
}

// GeoJSON FeatureCollection -> daftar zona untuk UI.
// Keparahan dan prioritas SELALU dipercaya dari backend (bisa berasal dari prediksi model,
// jadi tidak boleh dihitung ulang dari dNBR di frontend).
export function normalizeZones(collection) {
  return (collection?.features ?? []).map((feature) => {
    const p = feature.properties ?? {}
    const label = p.severity_label ?? p.severity ?? labelFromDnbr(p.dnbr)
    const cls = BY_LABEL[label] ?? BY_LABEL[labelFromDnbr(p.dnbr)]
    const priorityCode = p.priority ?? priorityFromSeverity(label)
    const { coords, points } = geometryToLeaflet(feature.geometry)
    return {
      id: p.id,
      name: p.name ?? p.id,
      area: p.area_ha,
      nbrPre: p.nbr_pre ?? null,
      nbrPost: p.nbr_post ?? null,
      dnbr: p.dnbr ?? null,
      ndvi: p.ndvi ?? null,
      depth: p.peat_depth_m ?? null,
      distance: p.canal_distance_m ?? null,
      watertable: p.water_table_cm ?? null,
      elevationM: p.elevation_m ?? null,
      slopeDeg: p.slope_deg ?? null,
      rainPostMm: p.rain_post_mm ?? null,
      dnbrMean: p.dnbr_mean ?? null,
      ndviPreMean: p.ndvi_pre_mean ?? null,
      ndviPostMean: p.ndvi_post_mean ?? null,
      severityClass: p.severity_class ?? null,
      featureMeans: p.feature_means ?? null,
      classProbabilities: p.class_probabilities ?? null,
      areaByClassHa: p.area_by_class_ha ?? null,
      lastRunId: p.last_run_id ?? p.model_run_id ?? null,
      origin: p.origin ?? null,
      eventId: p.event_id ?? null,
      predictionSource: p.prediction_source ?? null,
      pixelCount: p.pixel_count ?? null,
      classShare: p.class_share ?? null,
      severity: label,
      severityShort: cls.short,
      severityColor: p.severity_color ?? cls.color,
      tone: cls.tone,
      high: HIGH_LABELS.has(label),
      critical: label === 'Keparahan Tinggi',
      priorityCode,
      priorityLabel: p.priority_label ?? PRIORITY_LABELS[priorityCode],
      observedAt: p.observed_at ?? null,
      confidence: p.model_confidence ?? null,
      soilType: p.soil_type ?? null,
      soilWrbClass: p.soil_wrb_class ?? null,
      soilPh: p.soil_ph ?? null,
      soilSocGKg: p.soil_soc_g_kg ?? null,
      soilClayPct: p.soil_clay_pct ?? null,
      soilSandPct: p.soil_sand_pct ?? null,
      soilSource: p.soil_source ?? null,
      coords,
      points,
    }
  })
}

export function formatDate(iso, locale = 'id') {
  if (!iso) return '—'
  return new Date(`${iso}T00:00:00`).toLocaleDateString(locale === 'id' ? 'id-ID' : 'en-US', { day: 'numeric', month: 'short', year: 'numeric' })
}
