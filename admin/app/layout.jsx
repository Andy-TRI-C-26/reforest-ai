import '@fontsource-variable/archivo'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/plus-jakarta-sans'
import './globals.css'

export const metadata = {
  title: 'Admin Operasional | REFOREST AI',
  description: 'Dashboard admin operasional REFOREST AI',
}

export default function RootLayout({ children }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  )
}
