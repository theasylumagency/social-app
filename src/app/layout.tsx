import type { Metadata } from "next"

import Script from "next/script"
import { Suspense } from "react"
import { MeasurementRoute } from "./measurement"
import { FieldDictation } from "./dictation"

import "./globals.css"
import "./cabinet/cabinet.css"
import "./graphite/shell.css"
import "./graphite/brand.css"
import "./graphite/research.css"
import "./graphite/settings.css"
import "./graphite/admin.css"
import "./dictation.css"

export const metadata: Metadata = {
  title: "UNDA Social",
  description: "თქვენი სოციალური მედიის AI გუნდი",
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ka" data-scroll-behavior="smooth">
      <body>
        <Script src="/unda-analytics.js" strategy="beforeInteractive" />
        {children}
        <FieldDictation />
        <Suspense fallback={null}><MeasurementRoute /></Suspense>
      </body>
    </html>
  )
}
