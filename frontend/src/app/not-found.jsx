'use client'

import Link from 'next/link'
import { useI18n } from '@/i18n/I18nProvider'

export default function NotFound() {
  const { t } = useI18n()
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="font-display text-2xl font-bold">{t('common.notFound')}</h1>
      <Link href="/geospatial" className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white">
        {t('common.backToMap')}
      </Link>
    </div>
  )
}
