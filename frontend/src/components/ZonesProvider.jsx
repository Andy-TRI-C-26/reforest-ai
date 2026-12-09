'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { usePathname } from 'next/navigation'
import { LoaderCircle, TriangleAlert } from 'lucide-react'
import { fetchApiAction } from '@/app/actions/api'
import { normalizeZones } from '@/lib/zones'
import { useI18n } from '@/i18n/I18nProvider'

const ZonesContext = createContext(null)
const STORAGE_KEY = 'reforest-journey-context-v1'

const DEFAULT_DRAFT = {
  partnerId: null,
  pathway: 'seedlings',
  amount: 500,
  donorName: '',
  donorContact: '',
  note: '',
}

function readStoredContext() {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function useZones() {
  const ctx = useContext(ZonesContext)
  if (!ctx) throw new Error('useZones harus dipakai di dalam <ZonesProvider>')
  return ctx
}

export function ZonesProvider({ children }) {
  const [zones, setZones] = useState([])
  const [status, setStatus] = useState('loading') // loading | ready | error
  const [source] = useState('api') // api | local
  const [origin, setOrigin] = useState('live') // live | static
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)
  const [mode, setMode] = useState('awam') // awam | teknis
  const [simYear, setSimYear] = useState(5)
  const [simScenario, setSimScenario] = useState('rewetting') // rewetting | no_intervention
  const [contributionDraft, setContributionDraft] = useState(DEFAULT_DRAFT)
  const [hydrated, setHydrated] = useState(false)
  const [attempt, setAttempt] = useState(0)

  // Hydrate persisted cross-journey state on client mount
  useEffect(() => {
    const saved = readStoredContext()
    if (saved) {
      if (saved.selected) setSelected(saved.selected)
      if (saved.mode === 'awam' || saved.mode === 'teknis') setMode(saved.mode)
      if (typeof saved.simYear === 'number' && saved.simYear >= 0 && saved.simYear <= 10) {
        setSimYear(saved.simYear)
      }
      if (saved.simScenario === 'rewetting' || saved.simScenario === 'no_intervention') {
        setSimScenario(saved.simScenario)
      }
      if (saved.contributionDraft && typeof saved.contributionDraft === 'object') {
        setContributionDraft((prev) => ({ ...prev, ...saved.contributionDraft }))
      }
    }
    setHydrated(true)
  }, [])

  // Persist cross-journey state
  useEffect(() => {
    if (!hydrated || typeof window === 'undefined') return
    try {
      window.sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ selected, mode, simYear, simScenario, contributionDraft }),
      )
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [hydrated, selected, mode, simYear, simScenario, contributionDraft])

  useEffect(() => {
    let active = true

    async function load() {
      const res = await fetchApiAction('/zones')
      if (res.error) throw new Error(res.error)
      return {
        zones: normalizeZones(res.data),
        origin: res.origin || 'live',
        note: '',
      }
    }

    load()
      .then((result) => {
        if (!active) return
        setZones(result.zones)
        setOrigin(result.origin)
        setError(result.note)
        setSelected((current) => {
          if (current && result.zones.some((z) => z.id === current)) return current
          return result.zones[0]?.id ?? null
        })
        setStatus('ready')
      })
      .catch((err) => {
        if (!active) return
        setError(err.message)
        setStatus('error')
      })

    return () => {
      active = false
    }
  }, [attempt])

  const retry = useCallback(() => {
    setStatus('loading')
    setAttempt((n) => n + 1)
  }, [])

  const activeZone = useMemo(
    () => zones.find((z) => z.id === selected) ?? zones[0] ?? null,
    [zones, selected],
  )

  const value = useMemo(
    () => ({
      zones,
      activeZone,
      status,
      source,
      origin,
      error,
      selected,
      setSelected,
      mode,
      setMode,
      simYear,
      setSimYear,
      simScenario,
      setSimScenario,
      contributionDraft,
      setContributionDraft,
      retry,
    }),
    [zones, activeZone, status, source, origin, error, selected, mode, simYear, simScenario, contributionDraft, retry],
  )

  return <ZonesContext.Provider value={value}>{children}</ZonesContext.Provider>
}

// Menahan konten halaman sampai data zona siap (kecuali / dan /admin yang non-blocking).
export function ZonesGate({ children }) {
  const pathname = usePathname()
  const { status, error, retry } = useZones()
  const { t } = useI18n()

  if (pathname === '/' || pathname?.startsWith('/admin')) {
    return children
  }

  if (status === 'loading') {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 p-10 text-sm text-muted" role="status">
        <LoaderCircle className="size-4 animate-spin" />
        {t('common.loadingZones')}
      </div>
    )
  }

  if (status === 'error') {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="max-w-md rounded-lg border border-danger bg-danger-soft p-5 text-danger-ink">
          <p className="flex items-center gap-2 font-semibold">
            <TriangleAlert className="size-4" /> {t('common.loadZonesError')}
          </p>
          <p className="mt-1 text-sm">{error}</p>
          <button
            onClick={retry}
            className="mt-3 rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-white hover:bg-primary/90"
          >
            {t('common.retry')}
          </button>
        </div>
      </div>
    )
  }

  return children
}
