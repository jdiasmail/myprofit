import '@fontsource-variable/inter'
import './globals.css'
import './tax.css'
import type { ReactNode } from 'react'

export const metadata = {
  title: 'Vértice • Gestão patrimonial',
  description: 'Acompanhe posições, exposição econômica e resultados de investimentos.',
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}</body>
    </html>
  )
}
