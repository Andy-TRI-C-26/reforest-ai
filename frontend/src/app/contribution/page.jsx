'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, CheckCircle, HeartHandshake, ShieldCheck, X } from 'lucide-react'
import { DUMMY_CONTRIBUTION_DATA } from '@/data/contributionData'
import { useZones } from '@/components/ZonesProvider'
import { apiGet } from '@/lib/api'
import { useI18n } from '@/i18n/I18nProvider'

function PledgeModal({ open, partner, onClose, onConfirm, draft, setDraft, locale }) {
  const [step, setStep] = useState(1)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setStep(1)
    setError('')
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open || !partner) return null

  const nextStep = () => {
    if (step === 1) {
      if (!draft.amount || Number(draft.amount) <= 0) {
        setError(locale === 'en' ? 'Enter a valid support amount.' : 'Masukkan jumlah dukungan yang valid.')
        return
      }
      setError('')
      setStep(2)
      return
    }
    if (step === 2) {
      if (!draft.donorName.trim() || !draft.donorContact.trim()) {
        setError(locale === 'en' ? 'Please fill in your name and email/phone.' : 'Mohon isi nama dan kontak (email/HP).')
        return
      }
      setError('')
      setStep(3)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'en' ? 'Contribution Pledge' : 'Konfirmasi Dukungan'}
      className="fixed inset-0 z-[2200] flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-line bg-white p-6 text-ink shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
          <div>
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
              {locale === 'en' ? `Step ${step} of 3` : `Langkah ${step} dari 3`} · {partner.zone}
            </span>
            <h2 className="font-display text-lg font-bold text-ink">{partner.name}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={locale === 'en' ? 'Close modal' : 'Tutup dialog'}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-line text-muted hover:bg-surface"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {step === 1 && (
            <div className="space-y-3">
              <label className="block text-xs font-semibold text-ink">
                {locale === 'en' ? 'Support Pathway' : 'Jalur Dukungan'}
                <select
                  value={draft.pathway}
                  onChange={(e) => setDraft((d) => ({ ...d, pathway: e.target.value }))}
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-line bg-white px-3 text-sm"
                >
                  <option value="seedlings">{locale === 'en' ? 'Native Peatland Seedlings' : 'Pendanaan Bibit Asli Gambut'}</option>
                  <option value="canal">{locale === 'en' ? 'Canal Blocking Unit' : 'Pembangunan Sekat Kanal'}</option>
                  <option value="mpa">{locale === 'en' ? 'MPA Community Volunteer' : 'Relawan & Patroli MPA'}</option>
                  <option value="csr">{locale === 'en' ? 'Research / CSR Partnership' : 'Kemitraan Riset & CSR'}</option>
                </select>
              </label>
              <label className="block text-xs font-semibold text-ink">
                {locale === 'en' ? 'Target Units / Seedlings' : 'Jumlah Unit / Bibit Dukungan'}
                <input
                  type="number"
                  min="1"
                  value={draft.amount}
                  onChange={(e) => setDraft((d) => ({ ...d, amount: Number(e.target.value) }))}
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-line px-3 font-mono text-sm"
                />
              </label>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <label className="block text-xs font-semibold text-ink">
                {locale === 'en' ? 'Your Name / Organization' : 'Nama Lengkap / Instansi'}
                <input
                  type="text"
                  value={draft.donorName}
                  onChange={(e) => setDraft((d) => ({ ...d, donorName: e.target.value }))}
                  placeholder="Contoh: Komunitas Peduli Gambut"
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-line px-3 text-sm"
                />
              </label>
              <label className="block text-xs font-semibold text-ink">
                {locale === 'en' ? 'Email or WhatsApp' : 'Email atau Nomor WhatsApp'}
                <input
                  type="text"
                  value={draft.donorContact}
                  onChange={(e) => setDraft((d) => ({ ...d, donorContact: e.target.value }))}
                  placeholder="nama@email.com / 08..."
                  className="mt-1 min-h-[42px] w-full rounded-lg border border-line px-3 text-sm"
                />
              </label>
              <label className="block text-xs font-semibold text-ink">
                {locale === 'en' ? 'Notes (Optional)' : 'Catatan (Opsional)'}
                <textarea
                  rows={2}
                  value={draft.note}
                  onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-line p-2.5 text-sm"
                />
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-950">
              <p className="font-semibold">
                {locale === 'en' ? 'Review Your Pledge Summary' : 'Ringkasan Komitmen Dukungan'}
              </p>
              <dl className="grid grid-cols-2 gap-y-1.5">
                <dt className="text-emerald-800">Program:</dt>
                <dd className="font-semibold">{partner.name}</dd>
                <dt className="text-emerald-800">{locale === 'en' ? 'Amount:' : 'Jumlah:'}</dt>
                <dd className="font-mono font-semibold">{draft.amount} unit/bibit</dd>
                <dt className="text-emerald-800">{locale === 'en' ? 'Supporter:' : 'Pendukung:'}</dt>
                <dd className="font-semibold">{draft.donorName}</dd>
              </dl>
              <p className="border-t border-emerald-200 pt-2 text-[11px] text-emerald-900">
                {locale === 'en'
                  ? 'Note: This submission records a demonstration pledge in your session (not a live payment transaction).'
                  : 'Catatan: Pengiriman ini mencatat komitmen dukungan demonstrasi pada sesi Anda (bukan transaksi pembayaran langsung).'}
              </p>
            </div>
          )}

          {error && <p role="alert" className="text-xs font-semibold text-danger-ink">{error}</p>}
        </div>

        <div className="mt-6 flex items-center justify-between gap-3 border-t border-line pt-4">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => s - 1)}
              className="min-h-[42px] rounded-lg border border-line px-4 py-2 text-xs font-semibold text-ink hover:bg-surface"
            >
              {locale === 'en' ? 'Back' : 'Kembali'}
            </button>
          ) : (
            <span />
          )}

          {step < 3 ? (
            <button
              type="button"
              onClick={nextStep}
              className="min-h-[42px] rounded-lg bg-primary px-5 py-2 text-xs font-semibold text-white hover:bg-primary/90"
            >
              {locale === 'en' ? 'Continue' : 'Lanjutkan'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onConfirm(partner.id)}
              className="min-h-[42px] rounded-lg bg-primary px-5 py-2 text-xs font-semibold text-white hover:bg-primary/90"
            >
              {locale === 'en' ? 'Confirm Pledge' : 'Konfirmasi Dukungan'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export default function ContributionPage() {
  const { locale, t } = useI18n()
  const { activeZone, contributionDraft, setContributionDraft } = useZones()
  const [data, setData] = useState(DUMMY_CONTRIBUTION_DATA)
  const [source, setSource] = useState('local')
  const [activeFilter, setActiveFilter] = useState('all')
  const [pledged, setPledged] = useState({})
  const [modalPartner, setModalPartner] = useState(null)

  useEffect(() => {
    let active = true
    apiGet('/contributions')
      .then((res) => {
        if (!active || !res) return
        setData(res)
        setSource('api')
      })
      .catch(() => {
        if (!active) return
        setSource('local')
      })
    return () => {
      active = false
    }
  }, [])

  const filteredPartners = (data?.partners || DUMMY_CONTRIBUTION_DATA.partners).filter((partner) => {
    if (activeFilter === 'all') return true
    return partner.types.includes(activeFilter)
  })

  const handleConfirm = (id) => {
    setPledged((prev) => ({ ...prev, [id]: true }))
    setModalPartner(null)
  }

  return (
    <div className="flex min-h-full flex-col">
      {/* Banner status */}
      <div
        className={`flex items-center justify-center gap-2.5 border-b px-4 py-2 text-xs font-medium sm:text-sm lg:px-6 ${
          source === 'api' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-100/90 text-amber-950'
        }`}
      >
        <AlertTriangle className={`size-4 shrink-0 ${source !== 'api' && 'text-amber-600'}`} />
        <span>
          {source !== 'api' && <strong>{t('contribution.warning')}</strong>}
          {source !== 'api' && t('contribution.unavailable')}
          {source === 'api' && (locale === 'en' ? 'Connected to live restoration partner registry' : 'Terhubung ke daftar program mitra restorasi aktif')}
        </span>
      </div>

      <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-7 lg:px-8">
        {/* Contextual Impact Header */}
        {activeZone && (
          <section className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-5 text-emerald-950">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
                  <HeartHandshake className="size-3.5" />
                  05 / {locale === 'en' ? 'TAKE REAL ACTION' : 'AKSI NYATA'} · {activeZone.name}
                </span>
                <h2 className="font-display text-lg font-bold text-ink">
                  {locale === 'en'
                    ? `Support Recovery for ${activeZone.name} (${activeZone.area.toFixed(1)} Ha)`
                    : `Wujudkan Pemulihan ${activeZone.name} (${activeZone.area.toFixed(1)} Ha)`}
                </h2>
                <p className="text-xs leading-relaxed text-emerald-900">
                  {locale === 'en'
                    ? 'Your support directly accelerates native seedling planting, canal blocking, and MPA community patrols.'
                    : 'Dukungan Anda mempercepat penanaman bibit asli gambut, pembangunan sekat kanal, dan patroli komunitas MPA.'}
                </p>
              </div>
              <Link
                href="/green-monitor"
                className="inline-flex min-h-[38px] items-center rounded-lg border border-emerald-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-primary hover:bg-emerald-50"
              >
                {locale === 'en' ? 'Track Satellite Progress' : 'Pantau Progres di Satelit'}
              </Link>
            </div>
          </section>
        )}

        {/* Page Header & Filter Bar */}
        <section className="flex flex-col gap-5 border-b border-line pb-5">
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="flex max-w-2xl flex-col gap-1.5">
              <h1 className="font-display text-2xl font-bold tracking-tight text-ink lg:text-3xl">
                {data?.title || DUMMY_CONTRIBUTION_DATA.title}
              </h1>
              <p className="text-sm text-muted lg:text-base">
                {data?.subtitle || DUMMY_CONTRIBUTION_DATA.subtitle}
              </p>
            </div>
            <span className="self-start rounded-full bg-primary-soft/30 px-3 py-1.5 font-mono text-xs font-semibold text-primary tabular-nums md:self-auto">
              {t('contribution.showing', { count: filteredPartners.length })}
            </span>
          </div>

          <div role="group" aria-label={t('contribution.filter')} className="flex flex-wrap items-center gap-2">
            {(data?.filters || DUMMY_CONTRIBUTION_DATA.filters).map((filter) => {
              const isActive = activeFilter === filter.id
              return (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setActiveFilter(filter.id)}
                  className={`inline-flex min-h-[40px] items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-primary text-white shadow-xs'
                      : 'border border-line bg-white text-muted hover:bg-surface hover:text-ink'
                  }`}
                >
                  <span>{filter.label}</span>
                </button>
              )
            })}
          </div>
        </section>

        {/* Partner Cards Grid */}
        <section aria-label={t('contribution.partners')} className="grid grid-cols-1 items-stretch gap-6 md:grid-cols-2 lg:grid-cols-3">
          {filteredPartners.map((partner) => {
            const isPledged = pledged[partner.id]
            return (
              <article
                key={partner.id}
                className="flex flex-col justify-between gap-6 rounded-xl border border-line bg-white p-6 shadow-xs transition-shadow hover:shadow-md"
              >
                <div className="flex flex-col gap-4">
                  <header className="flex items-start justify-between gap-2">
                    <div>
                      <span className="mb-1 block font-mono text-xs font-semibold uppercase text-primary">
                        {partner.zone}
                      </span>
                      <h2 className="font-display text-lg font-bold text-ink">{partner.name}</h2>
                    </div>
                    {partner.verified && (
                      <span className="shrink-0 text-emerald-600" title={t('contribution.verified')}>
                        <CheckCircle className="size-5 fill-emerald-100" />
                      </span>
                    )}
                  </header>

                  <div className="flex flex-wrap gap-1.5">
                    {partner.typeLabels.map((lbl, idx) => (
                      <span
                        key={idx}
                        className="inline-flex items-center rounded-full bg-primary-soft/40 px-2.5 py-0.5 text-xs font-semibold text-primary"
                      >
                        {lbl}
                      </span>
                    ))}
                  </div>

                  <p className="text-sm leading-relaxed text-muted">{partner.description}</p>

                  <div className="flex flex-col gap-2 rounded-lg border border-line/60 bg-surface p-3">
                    <div className="flex justify-between font-mono text-xs tabular-nums">
                      <span className="text-muted">{partner.progressLabel}</span>
                      <span className="font-semibold text-ink">{partner.progressText}</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-line/40">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${partner.progressColor}`}
                        style={{ width: `${partner.progressPercent}%` }}
                      />
                    </div>
                  </div>
                </div>

                <footer className="flex items-center justify-between gap-3 border-t border-line pt-4">
                  <span className="font-mono text-xs font-medium text-muted tabular-nums">
                    {partner.footerInfo}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setContributionDraft((d) => ({ ...d, partnerId: partner.id }))
                      setModalPartner(partner)
                    }}
                    className={`inline-flex min-h-[42px] items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
                      isPledged
                        ? 'bg-emerald-700 text-white'
                        : 'bg-primary text-white hover:bg-primary/90'
                    }`}
                  >
                    {isPledged ? t('contribution.pledged') : partner.actionLabel}
                  </button>
                </footer>
              </article>
            )
          })}
        </section>

        {/* Trust & Transparency Strip */}
        <section
          aria-label={locale === 'en' ? 'Trust & Transparency' : 'Transparansi & Kepercayaan'}
          className="grid gap-3 rounded-xl border border-line bg-white p-4 sm:grid-cols-3"
        >
          <div className="flex items-center gap-2.5 text-xs font-semibold text-ink">
            <ShieldCheck className="size-4 shrink-0 text-forest" />
            <span>{locale === 'en' ? '1. Transparent Allocation Tracking' : '1. Alokasi Dukungan Transparan'}</span>
          </div>
          <div className="flex items-center gap-2.5 text-xs font-semibold text-ink">
            <ShieldCheck className="size-4 shrink-0 text-forest" />
            <span>{locale === 'en' ? '2. Satellite-Monitored Recovery' : '2. Progres Terpantau Satelit di Pantau Pulih'}</span>
          </div>
          <div className="flex items-center gap-2.5 text-xs font-semibold text-ink">
            <ShieldCheck className="size-4 shrink-0 text-forest" />
            <span>{locale === 'en' ? '3. Managed with Local MPA & KHDTK' : '3. Dikelola Bersama Komunitas MPA & KHDTK'}</span>
          </div>
        </section>
      </main>

      <PledgeModal
        open={Boolean(modalPartner)}
        partner={modalPartner}
        onClose={() => setModalPartner(null)}
        onConfirm={handleConfirm}
        draft={contributionDraft}
        setDraft={setContributionDraft}
        locale={locale}
      />
    </div>
  )
}
