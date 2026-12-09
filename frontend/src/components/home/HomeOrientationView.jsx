'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, Compass, FlaskConical, HeartHandshake, Leaf, Map as MapIcon, Sprout, Users } from 'lucide-react'
import { useZones } from '@/components/ZonesProvider'
import { PageContainer } from '@/components/ui'
import { useI18n } from '@/i18n/I18nProvider'

const STORY_CARDS = [
  {
    step: '01',
    href: '/geospatial',
    titleId: 'Lihat Lokasi Rusak',
    titleEn: 'See Damaged Areas',
    descId: 'Peta interaktif 40 zona gambut dengan kode warna kerusakan yang mudah dipahami.',
    descEn: 'Interactive map of 40 peatland zones with intuitive severity color coding.',
    icon: MapIcon,
  },
  {
    step: '02',
    href: '/eco-recommend',
    titleId: 'Pahami Resep Pemulihan',
    titleEn: 'Understand Recovery Plan',
    descId: 'Strategi sekat kanal & 6 spesies pohon asli yang cocok dengan tanah dan air lokal.',
    descEn: 'Canal blocking & 6 native species matched to local peat soil and water table.',
    icon: Sprout,
  },
  {
    step: '03',
    href: '/forest-digital-twin',
    titleId: 'Lihat Bukti & Simulasi 3D',
    titleEn: 'View Evidence & 3D Twin',
    descId: 'Pantau kurva pemulihan vegetasi dan proyeksi pertumbuhan hutan hingga 10 tahun.',
    descEn: 'Track vegetation recovery curves and 10-year 3D forest growth projections.',
    icon: Compass,
  },
  {
    step: '04',
    href: '/contribution',
    titleId: 'Wujudkan Lewat Kontribusi',
    titleEn: 'Take Real Action',
    descId: 'Dukung bibit asli gambut, sekat kanal, atau gabung komunitas relawan MPA.',
    descEn: 'Support native seedlings, canal blocking, or local fire-care communities.',
    icon: HeartHandshake,
  },
]

export default function HomeOrientationView() {
  const router = useRouter()
  const { zones, status, setMode } = useZones()
  const { locale } = useI18n()

  const totalArea = zones.reduce((acc, z) => acc + (Number(z.area) || 0), 0)
  const criticalCount = zones.filter((z) => z.priorityCode === 'PRIORITY_1').length
  const zoneCountText = status === 'ready' ? `${zones.length}` : '40'
  const areaText = status === 'ready' && totalArea > 0
    ? `${totalArea.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 1 })} Ha`
    : '5.073,2 Ha'

  const startAsRole = (targetMode, href) => {
    setMode(targetMode)
    router.push(href)
  }

  return (
    <PageContainer>
      {/* Hero Split */}
      <section className="grid items-center gap-8 rounded-2xl border border-line bg-white p-6 shadow-sm lg:grid-cols-12 lg:p-10">
        <div className="space-y-5 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-3">
            <img
              src="/logo-mark.png"
              alt="Logo REFOREST AI — PKM Karsa Cipta 2026 PENS"
              className="size-12 shrink-0 rounded-lg bg-white object-contain p-0.5 ring-1 ring-line shadow-xs"
            />
            <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900 ring-1 ring-emerald-200">
              <Leaf className="size-3.5 text-forest" />
              PKM Karsa Cipta 2026 · PENS · KHDTK Tumbang Nusa
            </span>
          </div>

          <h1 className="font-display text-3xl font-bold leading-tight tracking-tight text-ink sm:text-4xl">
            {locale === 'en'
              ? 'Restore 5,073 Hectares of Burned Peatland with Science & Real Action.'
              : 'Pulihkan 5.073 Hektar Gambut Pascakebakaran dengan Data & Aksi Nyata.'}
          </h1>

          <p className="max-w-2xl text-sm leading-relaxed text-muted sm:text-base">
            {locale === 'en'
              ? 'Understand where fires hit hardest, which native trees survive local soil and water conditions, and how restoration transforms the forest over 10 years—no GIS background required.'
              : 'Pahami lokasi kerusakan terparah, jenis bibit asli yang cocok dengan kondisi tanah dan air gambut, hingga proyeksi hutan 10 tahun ke depan—tanpa perlu latar belakang GIS.'}
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link
              href="/geospatial"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary/90"
            >
              {locale === 'en' ? 'Start from Problem Map' : 'Mulai dari Peta Kerusakan'}
              <ArrowRight className="size-4" />
            </Link>
            <Link
              href="/contribution"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-primary bg-white px-5 py-2.5 text-sm font-semibold text-primary transition-colors hover:bg-emerald-50"
            >
              {locale === 'en' ? 'Contribute Directly' : 'Langsung Berkontribusi'}
            </Link>
          </div>
        </div>

        {/* Right Dark GIS Preview Card */}
        <div className="flex flex-col justify-between gap-6 rounded-xl border border-panel-line bg-map p-6 text-white lg:col-span-5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs uppercase tracking-wider text-forest">
              {locale === 'en' ? 'Peatland Restoration Scope' : 'Cakupan Pemulihan Gambut'}
            </span>
            <span className="rounded-full bg-panel px-2.5 py-1 font-mono text-[11px] text-slate-300 ring-1 ring-panel-line">
              Sentinel-2 + SoilGrids
            </span>
          </div>

          {/* Stylized grid silhouette representing 40 mapped peat zones */}
          <div className="grid grid-cols-8 gap-1.5 py-2" aria-hidden="true">
            {Array.from({ length: 32 }).map((_, idx) => {
              const tone =
                idx === 10 || idx === 11 || idx === 18 || idx === 19
                  ? 'bg-danger/80'
                  : idx % 5 === 0
                    ? 'bg-warn/75'
                    : 'bg-forest/55'
              return <span key={idx} className={`h-5 rounded-sm ${tone}`} />
            })}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border border-panel-line bg-panel p-3">
              <p className="font-mono text-lg font-bold text-white">{zoneCountText}</p>
              <p className="text-[11px] text-panel-muted">{locale === 'en' ? 'Mapped Zones' : 'Zona Dipetakan'}</p>
            </div>
            <div className="rounded-lg border border-panel-line bg-panel p-3">
              <p className="font-mono text-lg font-bold text-forest">{areaText}</p>
              <p className="text-[11px] text-panel-muted">{locale === 'en' ? 'Peatland Area' : 'Luas Gambut'}</p>
            </div>
            <div className="rounded-lg border border-panel-line bg-panel p-3">
              <p className="font-mono text-lg font-bold text-sky-400">
                {status === 'ready' ? `${criticalCount}` : '6'}
              </p>
              <p className="text-[11px] text-panel-muted">
                {status === 'ready'
                  ? (locale === 'en' ? 'Priority #1' : 'Prioritas #1')
                  : (locale === 'en' ? 'Native Species' : 'Spesies Asli')}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive 4-Step Story Strip */}
      <section aria-label={locale === 'en' ? 'Platform Journey' : 'Alur Jelajah Platform'} className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-display text-lg font-bold text-ink">
            {locale === 'en' ? 'How REFOREST AI Works (4 Steps)' : 'Alur Memahami & Memulihkan Gambut'}
          </h2>
          <span className="text-xs text-muted">
            {locale === 'en' ? 'Click any step to jump in' : 'Klik tahap mana saja untuk mulai'}
          </span>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {STORY_CARDS.map(({ step, href, titleId, titleEn, descId, descEn, icon: Icon }) => (
            <Link
              key={step}
              href={href}
              className="group flex flex-col justify-between gap-3 rounded-xl border border-line bg-white p-5 shadow-xs transition-all hover:border-forest hover:shadow-md"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-primary">
                    {locale === 'en' ? `STEP ${step}` : `LANGKAH ${step}`}
                  </span>
                  <Icon className="size-4 text-outline transition-colors group-hover:text-forest" />
                </div>
                <h3 className="font-display text-base font-bold text-ink">
                  {locale === 'en' ? titleEn : titleId}
                </h3>
                <p className="text-xs leading-relaxed text-muted">
                  {locale === 'en' ? descEn : descId}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary">
                {locale === 'en' ? 'Explore' : 'Buka tahap'} <ArrowRight className="size-3.5" />
              </span>
            </Link>
          ))}
        </div>
      </section>

      {/* Quick-Start Role Selector (Hick's Law: 3 clear paths) */}
      <section aria-label={locale === 'en' ? 'Choose Your Role' : 'Pilih Peran Anda'} className="space-y-3 pb-4">
        <h2 className="font-display text-lg font-bold text-ink">
          {locale === 'en' ? 'Choose How You Want to Start' : 'Pilih Jalur Sesuai Kebutuhan Anda'}
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          <button
            type="button"
            onClick={() => startAsRole('awam', '/geospatial')}
            className="flex min-h-[44px] flex-col items-start justify-between gap-3 rounded-xl border border-line bg-white p-5 text-left shadow-xs transition-all hover:border-primary"
          >
            <div className="space-y-1.5">
              <span className="inline-flex size-9 items-center justify-center rounded-lg bg-emerald-50 text-primary">
                <Users className="size-5" />
              </span>
              <h3 className="font-display text-base font-bold text-ink">
                {locale === 'en' ? 'Public & Donors' : 'Masyarakat & Donatur'}
              </h3>
              <p className="text-xs leading-relaxed text-muted">
                {locale === 'en'
                  ? 'Explore fire damage & recovery impact in plain language without GIS jargon.'
                  : 'Jelajahi peta kerusakan & dampak pemulihan secara ringkas tanpa istilah GIS berat.'}
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
              {locale === 'en' ? 'Enter Simple Mode' : 'Masuk Mode Awam'} <ArrowRight className="size-3.5" />
            </span>
          </button>

          <button
            type="button"
            onClick={() => startAsRole('awam', '/eco-recommend')}
            className="flex min-h-[44px] flex-col items-start justify-between gap-3 rounded-xl border border-line bg-white p-5 text-left shadow-xs transition-all hover:border-primary"
          >
            <div className="space-y-1.5">
              <span className="inline-flex size-9 items-center justify-center rounded-lg bg-sky-50 text-hydro">
                <Sprout className="size-5" />
              </span>
              <h3 className="font-display text-base font-bold text-ink">
                {locale === 'en' ? 'Field Volunteers & Partners' : 'Relawan & Mitra Lapangan'}
              </h3>
              <p className="text-xs leading-relaxed text-muted">
                {locale === 'en'
                  ? 'Review seedling species, canal blocking needs, and MPA community collaboration.'
                  : 'Lihat rekomendasi bibit, kebutuhan sekat kanal, & kolaborasi bersama MPA.'}
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
              {locale === 'en' ? 'View Field Plan' : 'Lihat Rencana Lapangan'} <ArrowRight className="size-3.5" />
            </span>
          </button>

          <button
            type="button"
            onClick={() => startAsRole('teknis', '/geospatial')}
            className="flex min-h-[44px] flex-col items-start justify-between gap-3 rounded-xl border border-line bg-white p-5 text-left shadow-xs transition-all hover:border-map"
          >
            <div className="space-y-1.5">
              <span className="inline-flex size-9 items-center justify-center rounded-lg bg-slate-100 text-ink">
                <FlaskConical className="size-5" />
              </span>
              <h3 className="font-display text-base font-bold text-ink">
                {locale === 'en' ? 'Researchers & GIS Analysts' : 'Peneliti & Analis GIS'}
              </h3>
              <p className="text-xs leading-relaxed text-muted">
                {locale === 'en'
                  ? 'Unlock Sentinel-2 dNBR/NDVI, SoilGrids chemistry, Random Forest metrics & CSV export.'
                  : 'Buka data satelit dNBR/NDVI, SoilGrids, metrik Random Forest & ekspor CSV.'}
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
              {locale === 'en' ? 'Activate Technical Mode' : 'Aktifkan Mode Teknis'} <ArrowRight className="size-3.5" />
            </span>
          </button>
        </div>
      </section>
    </PageContainer>
  )
}
