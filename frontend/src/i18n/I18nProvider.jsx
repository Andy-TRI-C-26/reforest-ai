'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { messages } from './messages'

const I18nContext = createContext(null)

export function I18nProvider({ children, initialLocale = 'id' }) {
  const [locale, setLocale] = useState(initialLocale === 'en' ? 'en' : 'id')

  useEffect(() => {
    document.documentElement.lang = locale
    document.cookie = `reforest-locale=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`
  }, [locale])

  const t = useCallback((key, values) => {
    const text = messages[locale][key] ?? messages.id[key] ?? key
    if (!values) return text
    return text.replace(/\{(\w+)\}/g, (match, name) => (
      Object.hasOwn(values, name) ? String(values[name]) : match
    ))
  }, [locale])

  const value = useMemo(() => ({ locale, setLocale, t }), [locale, t])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  const context = useContext(I18nContext)
  if (!context) throw new Error('useI18n must be used within an I18nProvider')
  return context
}
