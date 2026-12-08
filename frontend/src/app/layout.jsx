import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource-variable/archivo'
import '@fontsource-variable/jetbrains-mono'
import './globals.css'
import { ZonesProvider, ZonesGate } from '@/components/ZonesProvider'
import TopNav from '@/components/TopNav'
import ZoneContextBar from '@/components/ZoneContextBar'
import { I18nProvider } from '@/i18n/I18nProvider'
import { cookies } from 'next/headers'

export const metadata = {
  title: { default: 'REFOREST AI — Tumbang Nusa', template: '%s · REFOREST AI' },
  description: 'Intelijen restorasi gambut KHDTK Tumbang Nusa: peta keparahan kebakaran, rekomendasi restorasi, pemantauan vegetasi, dan digital twin hutan.',
}

export const viewport = { themeColor: '#0b1311' }

export default async function RootLayout({ children }) {
  const cookieStore = await cookies()
  const locale = cookieStore.get('reforest-locale')?.value === 'en' ? 'en' : 'id'

  return (
    <html lang={locale}>
      <body>
        <I18nProvider initialLocale={locale}>
          <ZonesProvider>
            <div className="flex min-h-dvh flex-col lg:h-dvh">
              <TopNav />
              <main className="flex flex-1 flex-col lg:min-h-0">
                <ZonesGate>
                  <ZoneContextBar />
                  {children}
                </ZonesGate>
              </main>
            </div>
          </ZonesProvider>
        </I18nProvider>
      </body>
    </html>
  )
}
