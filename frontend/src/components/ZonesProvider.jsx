'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { usePathname } from 'next/navigation'
import { LoaderCircle, TriangleAlert } from 'lucide-react'
import { fetchApiAction } from '@/app/actions/api'
import { normalizeZones } from '@/lib/zones'
import { useI18n } from '@/i18n/I18nProvider'

const ZonesContext = createContext(null)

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
  const [attempt, setAttempt] = useState(0)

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
        setSelected((current) => current ?? result.zones[0]?.id ?? null)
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

  const value = useMemo(
    () => ({ zones, status, source, origin, error, selected, setSelected, retry }),
    [zones, status, source, origin, error, selected, retry],
  )

  return <ZonesContext.Provider value={value}>{children}</ZonesContext.Provider>
}

// Menahan konten halaman sampai data zona siap (kecuali /admin yang memiliki fallback mandiri).
export function ZonesGate({ children }) {
  const pathname = usePathname()
  const { status, error, retry } = useZones()
  const { t } = useI18n()

  if (pathname?.startsWith('/admin')) {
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
