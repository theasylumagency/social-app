import type { Metadata } from "next"

import Script from "next/script"
import { Suspense } from "react"
import { MeasurementRoute } from "./measurement"

import "./globals.css"
import "./cabinet/cabinet.css"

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
        <Suspense fallback={null}><MeasurementRoute /></Suspense>
      </body>
    </html>
  )
}
