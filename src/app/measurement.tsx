"use client"

import Link from "next/link"
import { usePathname, useSearchParams } from "next/navigation"
import { useEffect, type ReactNode } from "react"

type Signal = { name: "registration_start" | "research_complete" | "view_research_result" }
  | { name: "select_plan"; plan: "free" | "solo" | "studio" | "agency" }

function optedIn() {
  return /(?:^|;\s*)unda_choice_v1=(?:10|01|11)(?:;|$)/.test(document.cookie)
}

export function measure(detail: Signal) {
  try {
    if (!optedIn()) return false
    window.dispatchEvent(new CustomEvent("unda:measure", { detail }))
    return true
  } catch {
    return false
  }
}

type PlanProps = { href: string; plan: string; label?: string; children: ReactNode }
export function PlanLink({ href, plan, label, children }: PlanProps) {
  return <Link className="cab-button" href={href} prefetch={false} aria-label={label} onNavigate={() => {
    if (plan === "free" || plan === "solo" || plan === "studio" || plan === "agency") {
      measure({ name: "select_plan", plan })
    }
  }}>{children}</Link>
}

// Rendered only for a ready, server-confirmed study. A summary can establish
// completion. Only a visible full result counts as the first report view.
export function ResearchResult({ receipt, full = false }: { receipt: string; full?: boolean }) {
  useEffect(() => {
    function observe() {
      try {
        const stage = () => document.cookie.match(/(?:^|;\s*)unda_study_stage=([^;]*)/)?.[1]
        const clear = "unda_study_stage=; Max-Age=0; Path=/; Secure; SameSite=Lax"
        if (!optedIn()) {
          if (stage()) document.cookie = clear
          return
        }
        if (stage() === "p." + receipt) {
          document.cookie = "unda_study_stage=c." + receipt + "; Max-Age=1800; Path=/; Secure; SameSite=Lax"
          if (stage() === "c." + receipt) measure({ name: "research_complete" })
        }
        if (full && document.visibilityState === "visible" && stage() === "c." + receipt) {
          document.cookie = clear
          if (!stage()) measure({ name: "view_research_result" })
        }
      } catch {
        // Storage may be unavailable. Never count a history view as a new study.
      }
    }
    observe()
    if (!full) return
    document.addEventListener("visibilitychange", observe)
    return () => document.removeEventListener("visibilitychange", observe)
  }, [receipt, full])
  return null
}

// Notify only after an App Router navigation, including back/forward.
// The loader reads the current page from an allowlist, never the search string.
export function MeasurementRoute() {
  const path = usePathname()
  const search = useSearchParams()
  useEffect(() => {
    window.dispatchEvent(new Event("unda:navigation"))
  }, [path, search])
  return null
}
