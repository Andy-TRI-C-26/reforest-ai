'use client'

import { useState, useEffect } from 'react'
import { AlertTriangle, CheckCircle, LoaderCircle } from 'lucide-react'
import { DUMMY_CONTRIBUTION_DATA } from '@/data/contributionData'
import { apiGet } from '@/lib/api'

export default function ContributionPage() {
  const [data, setData] = useState(DUMMY_CONTRIBUTION_DATA)
  const [source, setSource] = useState('local')
  const [activeFilter, setActiveFilter] = useState('all')
  const [pledged, setPledged] = useState({})

  useEffect(() => {
    let active = true
    apiGet('/contributions')
      .then(res => {
        if (!active || !res) return
        setData(res)
        setSource('api')
      })
      .catch(() => {
        if (!active) return
        // fallback to DUMMY_CONTRIBUTION_DATA
        setSource('local')
      })
    return () => {
      active = false
    }
  }, [])

  const filteredPartners = (data?.partners || DUMMY_CONTRIBUTION_DATA.partners).filter(partner => {
    if (activeFilter === 'all') return true
    return partner.types.includes(activeFilter)
  })

  const handlePledge = (id, name) => {
    setPledged(prev => ({ ...prev, [id]: true }))
    alert(`Terima kasih! Kontribusi Anda untuk ${name} telah dicatat.`)
  }

  return (
    <div className="flex flex-col min-h-full">
      {/* Banner status */}
      <div className={`border-b px-4 py-2.5 lg:px-6 flex items-center justify-center gap-2.5 text-xs sm:text-sm font-medium shadow-xs ${
        source === 'api' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-amber-100/90 border-amber-300 text-amber-950'
      }`}>
        <AlertTriangle className={`size-4 shrink-0 ${source === 'api' ? 'text-emerald-600' : 'text-amber-600'}`} />
        <span>
          {source === 'api' ? (
            <strong>Terhubung ke Backend API:</strong>
          ) : (
            <strong>Peringatan:</strong>
          )}{' '}
          {source === 'api'
            ? 'Data kontribusi dimuat secara dinamis dari backend Rust (/api/contributions).'
            : 'Backend belum terjangkau; menggunakan data dummy lokal.'}
        </span>
      </div>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 lg:px-8 py-8 flex flex-col gap-8">
        
        {/* Page Header & Filter Bar */}
        <section className="flex flex-col gap-6 border-b border-line pb-6">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div className="flex flex-col gap-1.5 max-w-2xl">
              <h1 className="font-display text-2xl lg:text-3xl font-bold text-ink tracking-tight">
                {data?.title || DUMMY_CONTRIBUTION_DATA.title}
              </h1>
              <p className="text-sm lg:text-base text-muted">
                {data?.subtitle || DUMMY_CONTRIBUTION_DATA.subtitle}
              </p>
            </div>
            <span className="font-mono text-xs text-primary font-semibold tabular-nums bg-primary-soft/30 px-3 py-1.5 rounded-full self-start md:self-auto">
              Showing {filteredPartners.length} Active Partners
            </span>
          </div>

          {/* Filter Pills */}
          <div role="group" aria-label="Filter by contribution type" className="flex flex-wrap items-center gap-2">
            {(data?.filters || DUMMY_CONTRIBUTION_DATA.filters).map(filter => {
              const isActive = activeFilter === filter.id
              return (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setActiveFilter(filter.id)}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-primary text-white shadow-xs'
                      : 'bg-white border border-line text-muted hover:bg-surface hover:text-ink'
                  }`}
                >
                  <span>{filter.label}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* Partner Cards Grid */}
        <section aria-label="Available Contribution Partners" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 items-stretch">
          {filteredPartners.map(partner => {
            const isPledged = pledged[partner.id]
            return (
              <article
                key={partner.id}
                className="bg-white border border-line rounded-lg p-6 flex flex-col justify-between gap-6 shadow-xs hover:shadow-md transition-shadow"
              >
                <div className="flex flex-col gap-4">
                  <header className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono text-xs uppercase font-semibold text-primary block mb-1">
                        {partner.zone}
                      </span>
                      <h2 className="font-display text-lg font-bold text-ink">
                        {partner.name}
                      </h2>
                    </div>
                    {partner.verified && (
                      <span className="text-emerald-600 shrink-0" title="Verified Field Partner">
                        <CheckCircle className="size-5 fill-emerald-100" />
                      </span>
                    )}
                  </header>

                  <div className="flex flex-wrap gap-1.5">
                    {partner.typeLabels.map((lbl, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-primary-soft/40 text-primary text-xs font-semibold"
                      >
                        {lbl}
                      </span>
                    ))}
                  </div>

                  <p className="text-sm text-muted leading-relaxed">
                    {partner.description}
                  </p>

                  <div className="bg-surface rounded-md p-3 flex flex-col gap-2 border border-line/60">
                    <div className="flex justify-between font-mono text-xs tabular-nums">
                      <span className="text-muted">{partner.progressLabel}</span>
                      <span className="text-ink font-semibold">{partner.progressText}</span>
                    </div>
                    <div className="w-full h-2 bg-line/40 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${partner.progressColor}`}
                        style={{ width: `${partner.progressPercent}%` }}
                      ></div>
                    </div>
                  </div>
                </div>

                <footer className="pt-4 border-t border-line flex items-center justify-between gap-3">
                  <span className="font-mono text-xs text-muted tabular-nums font-medium">
                    {partner.footerInfo}
                  </span>
                  <button
                    type="button"
                    onClick={() => handlePledge(partner.id, partner.name)}
                    className={`inline-flex items-center justify-center px-4 py-2 rounded-md text-sm font-semibold transition-colors ${
                      isPledged
                        ? 'bg-emerald-700 text-white'
                        : 'bg-primary text-white hover:bg-primary/90'
                    }`}
                  >
                    {isPledged ? 'Terkontribusi ✓' : partner.actionLabel}
                  </button>
                </footer>
              </article>
            )
          })}
        </section>

      </main>
    </div>
  )
}
