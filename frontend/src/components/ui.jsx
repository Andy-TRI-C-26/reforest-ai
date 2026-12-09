'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, HelpCircle } from 'lucide-react'
import { useZones } from './ZonesProvider'

const TONES = {
  success: 'bg-primary-soft text-[#002111]',
  soil: 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200',
  warning: 'bg-warn-soft text-warn-ink',
  error: 'bg-danger-soft text-danger-ink',
  hydro: 'bg-[#cce5ff] text-[#001d31]',
}

export function Badge({ tone = 'success', dot, children, className = '' }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold leading-none ${TONES[tone]} ${className}`}
    >
      {dot && <span className="size-2 shrink-0 rounded-full" style={{ background: dot }} />}
      {children}
    </span>
  )
}

export function PageContainer({ children }) {
  return (
    <div className="w-full lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 py-5 lg:px-6">{children}</div>
    </div>
  )
}

/**
 * Formats measured numeric values without ever conflating `0` with missing data.
 */
export function formatMeasured(value, formatter, locale = 'id') {
  if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) {
    return locale === 'en' ? 'Not available' : 'Belum tersedia'
  }
  return formatter ? formatter(value) : String(value)
}

/**
 * Accessible tooltip triggered by click/tap or keyboard focus (never hover-only),
 * dismissible with Escape or outside click.
 */
export function InfoTooltip({ term, definition, dark = false }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onOutside)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onOutside)
    }
  }, [open])

  return (
    <span ref={ref} className="relative inline-flex items-center align-middle">
      <button
        type="button"
        aria-label={`Info: ${term}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex size-6 items-center justify-center rounded-full transition-colors ${
          dark
            ? 'text-panel-muted hover:bg-white/10 hover:text-white'
            : 'text-outline hover:bg-surface hover:text-ink'
        }`}
      >
        <HelpCircle className="size-3.5" />
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={term}
          className="absolute bottom-full left-1/2 z-50 mb-2 w-64 -translate-x-1/2 rounded-lg border border-panel-line bg-map p-3 text-left text-xs text-white shadow-xl"
        >
          <p className="font-semibold text-forest">{term}</p>
          <p className="mt-1 leading-relaxed text-slate-200">{definition}</p>
        </div>
      )}
    </span>
  )
}

/**
 * Two-layer progressive disclosure accordion: opens automatically in global `teknis` mode,
 * and can also be expanded locally in `awam` mode.
 */
export function TechnicalAccordion({ title, summary, defaultOpen = false, dark = false, children }) {
  const { mode } = useZones()
  const [localOpen, setLocalOpen] = useState(defaultOpen)
  const isOpen = mode === 'teknis' || localOpen

  return (
    <div
      className={`rounded-lg border ${
        dark ? 'border-panel-line bg-black/25 text-white' : 'border-line bg-surface/60 text-ink'
      }`}
    >
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setLocalOpen((v) => !v)}
        className="flex min-h-[44px] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs font-semibold"
      >
        <span className="min-w-0">
          <span className="block">{title}</span>
          {summary && (
            <span className={`mt-0.5 block font-mono text-[11px] font-normal ${dark ? 'text-panel-muted' : 'text-outline'}`}>
              {summary}
            </span>
          )}
        </span>
        <ChevronDown className={`size-4 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>
      {isOpen && (
        <div className={`border-t px-3.5 py-3 ${dark ? 'border-panel-line' : 'border-line bg-white/80'}`}>
          {children}
        </div>
      )}
    </div>
  )
}
