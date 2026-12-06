'use client'

import { useI18n } from '@/i18n/I18nProvider'

export default function Error({ error, reset }) {
  const { t } = useI18n()
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <div className="max-w-md rounded-lg border border-danger bg-danger-soft p-5 text-danger-ink">
        <p className="font-semibold">{t('common.pageError')}</p>
        <p className="mt-1 text-sm">{error.message}</p>
        <button onClick={reset} className="mt-3 rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-white">
          {t('common.retry')}
        </button>
      </div>
    </div>
  )
}
