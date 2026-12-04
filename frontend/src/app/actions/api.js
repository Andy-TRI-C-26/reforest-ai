'use server'

const DATA_MODE = process.env.DATA_MODE || 'auto' // 'auto' | 'api' | 'static'
const BACKEND = (process.env.BACKEND_URL || 'http://backend:8080').replace(/\/$/, '')
const STATIC_BASE = (process.env.STATIC_BASE_URL || '').replace(/\/$/, '')

function mapPathToStaticFile(path) {
  const p = path.split('?')[0]
  if (p === '/zones' || p === '/zones/') return '/api/zones.json'
  if (p === '/model/metadata') return '/api/model/metadata.json'
  if (p === '/model/runs') return '/api/model/runs.json'
  if (p === '/severity-contours') return '/api/severity-contours.json'
  if (p === '/hotspots') return '/api/hotspots.json'
  if (p === '/burned-area-reference') return '/api/burned-area-reference.json'
  if (p === '/contributions') return '/api/contributions.json'
  if (p === '/burn-events') return '/api/burn-events.json'

  const predictionsMatch = p.match(/^\/zones\/([^/]+)\/predictions$/)
  if (predictionsMatch) return `/api/zones/${predictionsMatch[1]}/predictions.json`

  const monitoringMatch = p.match(/^\/zones\/([^\/]+)\/monitoring$/)
  if (monitoringMatch) return `/api/zones/${monitoringMatch[1]}/monitoring.json`

  const recommendationMatch = p.match(/^\/zones\/([^\/]+)\/recommendation$/)
  if (recommendationMatch) return `/api/zones/${recommendationMatch[1]}/recommendation.json`

  const zoneMatch = p.match(/^\/zones\/([^\/]+)$/)
  if (zoneMatch) return `/api/zones/${zoneMatch[1]}.json`

  const eventZonesMatch = p.match(/^\/burn-events\/([^\/]+)\/zones$/)
  if (eventZonesMatch) return `/api/burn-events/${eventZonesMatch[1]}/zones.json`

  const eventMatch = p.match(/^\/burn-events\/([^\/]+)$/)
  if (eventMatch) return `/api/burn-events/${eventMatch[1]}.json`

  const layerMatch = p.match(/^\/layers\/([^\/]+)$/)
  if (layerMatch) return `/api/layers/${layerMatch[1]}.json`

  const elevationMatch = p.match(/^\/terrain\/([A-Za-z0-9_-]+)\/elevation$/)
  if (elevationMatch) return `/api/terrain/${elevationMatch[1]}/elevation.json`

  return `/api${p}.json`
}

async function fetchStatic(staticPath) {
  if (!STATIC_BASE) {
    return { data: null, error: 'STATIC_BASE_URL belum dikonfigurasi untuk mode statis' }
  }
  const url = `${STATIC_BASE}${staticPath}`
  try {
    const res = await fetch(url, { cache: 'no-store' })
    if (!res.ok) {
      return { data: null, error: `File statis ${staticPath} tidak ditemukan (${res.status})` }
    }
    const data = await res.json()
    return { data, error: '', origin: 'static' }
  } catch (err) {
    return { data: null, error: `Gagal memuat file statis: ${err.message}` }
  }
}

export async function fetchApiAction(path) {
  if (DATA_MODE === 'static') {
    return fetchStatic(mapPathToStaticFile(path))
  }

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 2500)

    const res = await fetch(`${BACKEND}/api${path}`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    })
    clearTimeout(timeoutId)

    if (res.ok) {
      const data = await res.json()
      return { data, error: '', origin: 'live' }
    }

    if (res.status >= 400 && res.status < 500) {
      let message = `API ${path} gagal: ${res.status}`
      try {
        const body = await res.json()
        if (body?.error?.message) message = body.error.message
      } catch {}
      return { data: null, error: message, origin: 'live' }
    }

    if (DATA_MODE === 'api') {
      let message = `API ${path} gagal: ${res.status}`
      try {
        const body = await res.json()
        if (body?.error?.message) message = body.error.message
      } catch {}
      return { data: null, error: message, origin: 'live' }
    }
  } catch (err) {
    if (DATA_MODE === 'api') {
      return { data: null, error: err.message || 'Gagal terhubung ke backend', origin: 'live' }
    }
  }

  return fetchStatic(mapPathToStaticFile(path))
}

export async function postApiAction(path, bodyPayload) {
  if (DATA_MODE === 'static') {
    if (path === '/scenarios' && bodyPayload?.zone_id && bodyPayload?.year !== undefined) {
      const scenarioPath = `/api/scenarios/${bodyPayload.zone_id}/${bodyPayload.year}.json`
      return fetchStatic(scenarioPath)
    }
    return { data: null, error: 'Fitur tulis/impor dinonaktifkan dalam mode statis (read-only).' }
  }

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 3000)

    const res = await fetch(`${BACKEND}/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
      cache: 'no-store',
      signal: controller.signal,
    })
    clearTimeout(timeoutId)

    if (!res.ok) {
      if (DATA_MODE === 'auto' && res.status >= 500 && path === '/scenarios' && bodyPayload?.zone_id && bodyPayload?.year !== undefined) {
        return fetchStatic(`/api/scenarios/${bodyPayload.zone_id}/${bodyPayload.year}.json`)
      }
      let message = `API ${path} gagal: ${res.status}`
      try {
        const body = await res.json()
        if (body?.error?.message) message = body.error.message
      } catch {}
      return { data: null, error: message }
    }

    const data = await res.json()
    return { data, error: '' }
  } catch (err) {
    if (DATA_MODE === 'auto' && path === '/scenarios' && bodyPayload?.zone_id && bodyPayload?.year !== undefined) {
      return fetchStatic(`/api/scenarios/${bodyPayload.zone_id}/${bodyPayload.year}.json`)
    }
    return { data: null, error: err.message || 'Gagal terhubung ke backend' }
  }
}
