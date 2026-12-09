'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import * as THREE from 'three'

function LowPolyTree({ position, scale = 1, stressed = false }) {
  return (
    <group position={position} scale={scale}>
      <mesh castShadow position={[0, 0.38, 0]}>
        <cylinderGeometry args={[0.025, 0.045, 0.76, 7]} />
        <meshStandardMaterial color="#5e4933" roughness={1} />
      </mesh>
      <mesh castShadow position={[0, 0.95, 0]}>
        <coneGeometry args={[0.34, 0.82, 7]} />
        <meshStandardMaterial color={stressed ? '#6e7447' : '#1d6e45'} roughness={0.9} />
      </mesh>
      <mesh castShadow position={[0.02, 1.28, 0]}>
        <coneGeometry args={[0.24, 0.58, 7]} />
        <meshStandardMaterial color={stressed ? '#858451' : '#2b8250'} roughness={0.9} />
      </mesh>
    </group>
  )
}

const SHRUBS = [[-2.9, -1.9], [2.7, -1.55], [2.2, 1.5], [-1.8, 1.75], [0.2, -1.95]]
const ELEVATION_COLORS = [new THREE.Color('#185c66'), new THREE.Color('#58a871'), new THREE.Color('#e2b159')]
const TERRAIN_WIDTH = 7.4
const TERRAIN_DEPTH = 5.2
const TERRAIN_VERTICAL_EXAGGERATION = 1.5

// Pohon penyintas: posisi tetap, tidak bergantung tahun simulasi.
const SURVIVORS = [[-2.8, 1.9], [-2.1, 2.1], [-0.8, 2.0], [0.4, 2.1], [1.6, 1.95], [2.6, 2.05], [2.9, 0.6], [-2.9, 0.4]]

// Posisi pohon restorasi: grid 6 kolom × 4 baris = 24, sama dengan batas restored_tree_count backend.
const restoredPosition = (i, terrain) => {
  const x = -2.5 + (i % 6) * 0.95
  const z = -1.45 + Math.floor(i / 6) * 0.88
  return [x, heightAt(terrain, x, z) + 0.025, z]
}

// `scenario` = respons POST /api/scenarios (null bila belum ada / backend tidak tersedia).
function terrainColor(amount) {
  const value = Math.max(0, Math.min(1, amount))
  return value < 0.5
    ? ELEVATION_COLORS[0].clone().lerp(ELEVATION_COLORS[1], value * 2)
    : ELEVATION_COLORS[1].clone().lerp(ELEVATION_COLORS[2], (value - 0.5) * 2)
}

function terrainElevationScale(heatmap, min, max) {
  const bounds = heatmap?.bounds
  if (!(max > min) || !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) return 0

  const [west, south, east, north] = bounds
  if (east <= west || north <= south) return 0

  const latitude = ((south + north) / 2) * (Math.PI / 180)
  const widthMeters = (east - west) * 111_320 * Math.cos(latitude)
  const depthMeters = (north - south) * 110_574
  if (!(widthMeters > 0) || !(depthMeters > 0)) return 0

  const worldUnitsPerMeter = Math.min(TERRAIN_WIDTH / widthMeters, TERRAIN_DEPTH / depthMeters)
  return worldUnitsPerMeter * TERRAIN_VERTICAL_EXAGGERATION
}

function createTerrain(heatmap) {
  const values = heatmap?.values
  const width = Array.isArray(values?.[0]) ? values[0].length : 0
  const height = Array.isArray(values) ? values.length : 0
  const validGrid = width >= 2 && height >= 2
    && values.every((row) => Array.isArray(row) && row.length === width)
  const geometry = new THREE.PlaneGeometry(TERRAIN_WIDTH, TERRAIN_DEPTH, validGrid ? width - 1 : 24, validGrid ? height - 1 : 18)
  const positions = geometry.attributes.position

  if (!validGrid) {
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i)
      const y = positions.getY(i)
      positions.setZ(i, Math.sin(x * 1.7) * 0.035 + Math.cos(y * 2.1) * 0.028 + Math.sin((x + y) * 2.8) * 0.018)
    }
    geometry.computeVertexNormals()
    return { geometry, values: null, min: 0, scale: 0 }
  }

  const min = Number(heatmap.min_elevation_m)
  const max = Number(heatmap.max_elevation_m)
  const scale = terrainElevationScale(heatmap, min, max)
  const colors = new Float32Array(positions.count * 3)
  const valid = new Array(positions.count)
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const i = row * width + col
      const value = values[row][col]
      const isValid = Number.isFinite(value)
      valid[i] = isValid
      positions.setZ(i, isValid ? (value - min) * scale : 0)
      terrainColor(isValid && max > min ? (value - min) / (max - min) : 0.5)
        .toArray(colors, i * 3)
    }
  }

  const indices = []
  for (let row = 0; row < height - 1; row++) {
    for (let col = 0; col < width - 1; col++) {
      const a = row * width + col
      const b = (row + 1) * width + col
      const c = b + 1
      const d = a + 1
      if (valid[a] && valid[b] && valid[c] && valid[d]) indices.push(a, b, d, b, c, d)
    }
  }
  geometry.setIndex(indices)
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return { geometry, values, min, scale }
}

function heightAt(terrain, x, z) {
  if (!terrain.values) {
    return Math.sin(x * 1.7) * 0.035 + Math.cos(z * 2.1) * 0.028 + Math.sin((x - z) * 2.8) * 0.018
  }
  const rows = terrain.values.length
  const cols = terrain.values[0].length
  const row = Math.max(0, Math.min(rows - 1, Math.round(((z + TERRAIN_DEPTH / 2) / TERRAIN_DEPTH) * (rows - 1))))
  const col = Math.max(0, Math.min(cols - 1, Math.round(((x + TERRAIN_WIDTH / 2) / TERRAIN_WIDTH) * (cols - 1))))
  const value = terrain.values[row][col]
  return Number.isFinite(value) ? (value - terrain.min) * terrain.scale : 0
}

export default function GambutScene({ zone, scenario, terrainHeatmap }) {
  const [contextLost, setContextLost] = useState(false)
  const [sceneKey, setSceneKey] = useState(0)
  const cleanupRef = useRef(null)

  const terrain = useMemo(() => {
    return createTerrain(terrainHeatmap)
  }, [terrainHeatmap])

  useEffect(() => () => terrain.geometry.dispose(), [terrain])
  useEffect(() => () => cleanupRef.current?.(), [])

  const burnOpacity = scenario?.burn_scar_opacity ?? 1
  const vegetationScale = scenario?.vegetation_scale ?? 0.35
  const blocksVisible = scenario?.canal_blocks_visible ?? false
  const restoredCount = Math.min(24, scenario?.restored_tree_count ?? 0)
  const canopy = (scenario?.canopy_recovery_percent ?? 0) / 100

  // Warna tanah mengikuti keparahan dari backend.
  const soilColor = zone.critical ? '#2c251f' : zone.high ? '#4a3528' : '#60472f'
  const burnColor = zone.critical ? '#171614' : zone.high ? '#3a2c23' : '#3e3228'

  return (
    <div className="relative h-full w-full">
      <Canvas
        key={sceneKey}
        shadows
        dpr={[1, 1.5]}
        camera={{ position: [6.8, 5.8, 7.2], fov: 38 }}
        gl={{ alpha: true, antialias: true, powerPreference: 'default' }}
        onCreated={({ gl }) => {
          cleanupRef.current?.()
          const canvas = gl.domElement
          const onLost = (event) => {
            event.preventDefault()
            setContextLost(true)
          }
          const onRestored = () => {
            setContextLost(false)
          }
          canvas.addEventListener('webglcontextlost', onLost, false)
          canvas.addEventListener('webglcontextrestored', onRestored, false)
          cleanupRef.current = () => {
            canvas.removeEventListener('webglcontextlost', onLost, false)
            canvas.removeEventListener('webglcontextrestored', onRestored, false)
          }
        }}
      >
      <ambientLight intensity={1.35} />
      <directionalLight castShadow position={[5, 9, 6]} intensity={2.2} color="#fff1d2" shadow-mapSize-width={512} shadow-mapSize-height={512} />

      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow geometry={terrain.geometry}>
        <meshStandardMaterial color={terrain.values ? '#ffffff' : soilColor} vertexColors={Boolean(terrain.values)} roughness={0.96} />
      </mesh>

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, heightAt(terrain, 0, 0) + 0.035, 0]} receiveShadow>
        <circleGeometry args={[2.18, 48]} />
        <meshStandardMaterial color={burnColor} transparent opacity={burnOpacity} roughness={1} depthWrite={burnOpacity > 0.05} />
      </mesh>

      {canopy > 0 && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0.65, heightAt(terrain, 0.65, -0.12) + 0.05, -0.12]}>
          <circleGeometry args={[2.65, 48]} />
          <meshStandardMaterial color="#35573d" transparent opacity={Math.min(0.82, canopy)} roughness={1} />
        </mesh>
      )}

      {SURVIVORS.map(([x, z], i) => (
        <LowPolyTree key={`survivor-${i}`} position={[x, heightAt(terrain, x, z) + 0.03, z]} scale={0.55 + (i % 4) * 0.06} stressed />
      ))}

      {Array.from({ length: restoredCount }, (_, i) => (
        <LowPolyTree
          key={`restored-${i}`}
          position={restoredPosition(i, terrain)}
          scale={vegetationScale * (0.72 + (i % 3) * 0.08)}
        />
      ))}

      {canopy >= 0.4 && SHRUBS.map(([x, z], i) => (
        <mesh key={`shrub-${i}`} castShadow position={[x, heightAt(terrain, x, z) + 0.12, z]}>
          <dodecahedronGeometry args={[0.19, 0]} />
          <meshStandardMaterial color="#2f7044" roughness={1} />
        </mesh>
      ))}

      <mesh position={[0, -0.04, 0]} receiveShadow>
        <boxGeometry args={[TERRAIN_WIDTH, 0.08, TERRAIN_DEPTH]} />
        <meshStandardMaterial color="#263027" roughness={1} />
      </mesh>

      {zone.high && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, heightAt(terrain, 0, 0) + 0.02, 0]}>
          <boxGeometry args={[0.18, 4.8, 0.025]} />
          <meshStandardMaterial color="#6ba99a" transparent opacity={blocksVisible ? 0.72 : 0.12} roughness={0.2} />
        </mesh>
      )}

      {blocksVisible && [-1.8, 0, 1.8].map((z, i) => (
        <mesh key={`block-${i}`} castShadow position={[0, heightAt(terrain, 0, z) + 0.23, z]}>
          <boxGeometry args={[1.05, 0.38, 0.14]} />
          <meshStandardMaterial color="#7a5535" roughness={0.82} />
        </mesh>
      ))}

      <OrbitControls makeDefault enablePan minDistance={6} maxDistance={13} minPolarAngle={Math.PI / 5} maxPolarAngle={Math.PI / 2.08} />
    </Canvas>
    {contextLost && (
      <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-map/95 p-6 text-center text-white">
        <p className="font-display text-base font-semibold">Konteks WebGL 3D terputus oleh browser/GPU</p>
        <p className="max-w-md text-xs text-panel-muted">
          Biasanya terjadi saat tab lama ditinggal, memori GPU penuh, atau perangkat lunak akselerasi grafis di-reset.
        </p>
        <button
          type="button"
          onClick={() => {
            setContextLost(false)
            setSceneKey((k) => k + 1)
          }}
          className="min-h-[40px] rounded-lg bg-forest px-4 py-2 text-xs font-bold text-[#002113] hover:bg-forest/90"
        >
          Muat Ulang Tampilan 3D
        </button>
      </div>
    )}
    </div>
  )
}
