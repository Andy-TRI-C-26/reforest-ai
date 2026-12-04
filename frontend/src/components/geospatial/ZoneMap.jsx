'use client'

import { useEffect, useMemo, useState } from 'react'
import { CircleMarker, GeoJSON, ImageOverlay, MapContainer, Polygon, TileLayer, Tooltip, ZoomControl, useMap, useMapEvents } from 'react-leaflet'
import 'leaflet/dist/leaflet.css'

const FALLBACK_CENTER = [-2.3456, 114.089]

const PRIORITY_COLORS = { PRIORITY_1: '#EF4444', PRIORITY_2: '#F59E0B', PRIORITY_3: '#10B981' }
const CONTOUR_COLORS = { 1: '#55b5a1', 2: '#eab308', 3: '#f97316', 4: '#ef4444' }
const NDVI_CLASSES = [
  { min: 0.6, color: '#22c55e', label: 'Tinggi', range: '> 0.60' },
  { min: 0.45, color: '#84cc16', label: 'Sedang', range: '0.45 – 0.60' },
  { min: 0.3, color: '#F59E0B', label: 'Rendah', range: '0.30 – 0.45' },
  { min: -Infinity, color: '#EF4444', label: 'Sangat rendah', range: '< 0.30' },
]
const ndviClass = (ndvi) => {
  if (ndvi == null) return { color: '#94A3B8', label: 'N/A', range: '—' }
  return NDVI_CLASSES.find((c) => ndvi > c.min) ?? NDVI_CLASSES.at(-1)
}

export function fillFor(zone, layer) {
  if (layer === 'priority') return PRIORITY_COLORS[zone.priorityCode] ?? '#94A3B8'
  if (layer === 'ndvi') return ndviClass(zone.ndvi).color
  return zone.severityColor
}

// Legenda mengikuti layer yang sedang tampil di peta.
export function legendFor(layer, severityClasses, priorityLabels, elevationHeatmap) {
  if (layer === 'elevation') {
    const min = elevationHeatmap?.min_elevation_m
    const max = elevationHeatmap?.max_elevation_m
    const range = (value) => Number.isFinite(value) ? `${value.toFixed(1)} m` : ''
    return {
      title: 'Elevasi per piksel',
      rows: [
        { color: '#185c66', label: 'Rendah', range: range(min) },
        { color: '#58a871', label: 'Sedang', range: range(Number.isFinite(min) && Number.isFinite(max) ? (min + max) / 2 : null) },
        { color: '#e2b159', label: 'Tinggi', range: range(max) },
      ],
    }
  }
  if (layer === 'ndvi') return { title: 'Legenda NDVI', rows: NDVI_CLASSES.map((c) => ({ color: c.color, label: c.label, range: c.range })) }
  if (layer === 'priority') return { title: 'Legenda prioritas restorasi', rows: priorityLabels.map((p) => ({ color: PRIORITY_COLORS[p.code], label: p.label, range: '' })) }
  return { title: 'Legenda keparahan', rows: severityClasses.map((c) => ({ color: c.color, label: c.short, range: c.range })) }
}

function elevationColor(value, min, max) {
  const amount = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0.5
  const colors = [[24, 92, 102], [88, 168, 113], [226, 177, 89]]
  const segment = amount < 0.5 ? 0 : 1
  const progress = amount < 0.5 ? amount * 2 : (amount - 0.5) * 2
  return colors[segment].map((start, index) => Math.round(start + (colors[segment + 1][index] - start) * progress))
}

function FocusZone({ zone, tick }) {
  const map = useMap()
  useEffect(() => {
    const pts = zone?.points ?? zone?.coords
    if (tick > 0 && pts?.length) map.flyToBounds(pts, { padding: [48, 48], maxZoom: 14, duration: 0.8 })
  }, [map, tick]) // eslint-disable-line -- hanya saat tombol "fokus" ditekan
  return null
}

function Readout() {
  const map = useMap()
  const [pos, setPos] = useState(null)
  const [zoom, setZoom] = useState(map.getZoom())
  useMapEvents({
    mousemove: (e) => setPos(e.latlng),
    mouseout: () => setPos(null),
    zoomend: () => setZoom(map.getZoom()),
  })
  const c = pos ?? map.getCenter()
  const lat = `${Math.abs(c.lat).toFixed(4)}° ${c.lat < 0 ? 'LS' : 'LU'}`
  const lng = `${Math.abs(c.lng).toFixed(4)}° ${c.lng < 0 ? 'BB' : 'BT'}`
  return (
    <div className="pointer-events-none absolute bottom-3 right-14 z-[1000] hidden items-center gap-2 rounded-full border border-panel-line bg-panel/95 px-3 py-1 font-mono text-[11px] text-panel-muted sm:flex">
      <span>{lat}, {lng}</span>
      <span aria-hidden>|</span>
      <span>Zoom {zoom}</span>
    </div>
  )
}

export default function ZoneMap({
  zones, selected, onSelect, layer, tileOpacity, focusTick, contours, hotspots, burnedArea,
  elevationHeatmap,
}) {
  const [tileFallback, setTileFallback] = useState(false)
  const selectedZone = zones.find((z) => z.id === selected)
  const elevationOverlay = useMemo(() => {
    const values = elevationHeatmap?.values
    const bounds = elevationHeatmap?.bounds
    if (layer !== 'elevation' || !Array.isArray(values) || !values.length || !Array.isArray(bounds) || bounds.length !== 4) {
      return null
    }
    const height = values.length
    const width = Array.isArray(values[0]) ? values[0].length : 0
    if (!width || values.some((row) => !Array.isArray(row) || row.length !== width)) return null

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return null
    const image = context.createImageData(width, height)
    const min = elevationHeatmap.min_elevation_m
    const max = elevationHeatmap.max_elevation_m
    values.forEach((row, y) => row.forEach((value, x) => {
      const offset = (y * width + x) * 4
      if (!Number.isFinite(value)) return
      const color = elevationColor(value, min, max)
      image.data[offset] = color[0]
      image.data[offset + 1] = color[1]
      image.data[offset + 2] = color[2]
      image.data[offset + 3] = 220
    }))
    context.putImageData(image, 0, 0)
    return {
      url: canvas.toDataURL('image/png'),
      bounds: [[bounds[1], bounds[0]], [bounds[3], bounds[2]]],
    }
  }, [elevationHeatmap, layer])

  // Bingkai awal = seluruh zona, dengan ruang untuk panel layer (kiri) dan KPI (atas) di layar lebar.
  const [initialView] = useState(() => {
    const points = zones.flatMap((z) => z.points ?? z.coords)
    if (!points.length) return { center: FALLBACK_CENTER, zoom: 12 }
    const wide = window.innerWidth >= 1024
    return {
      bounds: points,
      boundsOptions: { paddingTopLeft: [wide ? 320 : 24, wide ? 100 : 24], paddingBottomRight: [24, 24], maxZoom: 14 },
    }
  })

  return (
    <MapContainer {...initialView} minZoom={10} zoomControl={false} className="h-full w-full bg-map!">
      {tileFallback ? (
        <TileLayer
          attribution="Tiles &copy; Esri"
          url="https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
        />
      ) : (
        <TileLayer
          attribution="&copy; OpenStreetMap contributors"
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          opacity={tileOpacity}
          eventHandlers={{ tileerror: () => setTileFallback(true) }}
        />
      )}
      <ZoomControl position="bottomright" />
      {elevationOverlay && (
        <ImageOverlay
          url={elevationOverlay.url}
          bounds={elevationOverlay.bounds}
          opacity={0.82}
          interactive={false}
        />
      )}
      {zones.map((zone) => {
        const isSelected = zone.id === selected
        const color = fillFor(zone, layer)
        return (
          <Polygon
            key={zone.id}
            positions={zone.coords}
            pathOptions={{
              color: isSelected ? '#FFFFFF' : color,
              fillColor: color,
              fillOpacity: layer === 'elevation' ? 0.04 : isSelected ? 0.55 : 0.35,
              weight: isSelected ? 2.5 : 1.5,
            }}
            eventHandlers={{ click: () => onSelect(zone.id) }}
          >
            <Tooltip direction="top" offset={[0, -8]} opacity={1}>
              <b className="font-mono">{zone.id}</b>
              <br />
              dNBR {zone.dnbr != null ? zone.dnbr.toFixed(2) : '—'} · {zone.severity}<br />{zone.priorityLabel}
            </Tooltip>
          </Polygon>
        )
      })}
      {burnedArea?.features?.length > 0 && (
        <GeoJSON
          key={`burned-area-${burnedArea.features.length}`}
          data={burnedArea}
          style={{ color: '#d946ef', fillColor: '#d946ef', fillOpacity: 0.06, weight: 1.5, dashArray: '5 4' }}
        />
      )}
      {contours?.features?.length > 0 && (
        <GeoJSON
          key={`contours-${contours.features.length}`}
          data={contours}
          style={(feature) => {
            const color = CONTOUR_COLORS[feature?.properties?.severity_class] ?? '#f97316'
            return { color, fillColor: color, fillOpacity: 0.2, weight: 1 }
          }}
        />
      )}
      {(hotspots?.features ?? []).map((feature) => {
        const coordinates = feature.geometry?.type === 'Point' ? feature.geometry.coordinates : null
        if (!Array.isArray(coordinates) || coordinates.length < 2) return null
        const [longitude, latitude] = coordinates
        const props = feature.properties ?? {}
        return (
          <CircleMarker
            key={feature.id ?? `${latitude}-${longitude}-${props.acq_date}-${props.acq_time}`}
            center={[latitude, longitude]}
            radius={4}
            pathOptions={{ color: '#f97316', fillColor: '#ef4444', fillOpacity: 0.85, weight: 1 }}
          >
            <Tooltip>
              Hotspot · {props.acq_date ?? 'tanggal tidak diketahui'}
              <br />FRP {props.frp ?? '—'} MW · confidence {props.confidence ?? '—'}
            </Tooltip>
          </CircleMarker>
        )
      })}
      <FocusZone zone={selectedZone} tick={focusTick} />
      <Readout />
    </MapContainer>
  )
}
