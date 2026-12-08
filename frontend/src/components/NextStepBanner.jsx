'use client'

import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

export default function NextStepBanner({ prompt, ctaLabel, href, variant = 'mint' }) {
  const isDark = variant === 'dark'
  return (
    <section
      aria-label="Langkah berikutnya"
      className={`flex flex-col items-start justify-between gap-3 rounded-xl border px-5 py-4 sm:flex-row sm:items-center ${
        isDark
          ? 'border-panel-line bg-map text-white'
          : 'border-emerald-200 bg-emerald-50/90 text-emerald-950'
      }`}
    >
      <p className={`text-sm font-medium ${isDark ? 'text-slate-200' : 'text-emerald-950'}`}>
        {prompt}
      </p>
      <Link
        href={href}
        className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
          isDark
            ? 'bg-forest text-[#002113] hover:bg-forest/90'
            : 'bg-primary text-white hover:bg-primary/90'
        }`}
      >
        {ctaLabel}
        <ArrowRight className="size-4" />
      </Link>
    </section>
  )
}
