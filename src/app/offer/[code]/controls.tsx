"use client"

import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { authClient } from "../../../lib/auth/client"

export function ChangeAccount({ login }: { login: string }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return <>
    <button className="cab-tool" type="button" disabled={busy} onClick={async () => {
      setBusy(true)
      setFailed(false)
      try {
        const result = await authClient.signOut()
        if (!result.error) {
          window.location.replace(login)
          return
        }
      } catch { /* A failed sign-out leaves this offer on the same account. */ }
      setFailed(true)
      setBusy(false)
    }}>{busy ? "ანგარიშიდან გასვლა…" : "ანგარიშის შეცვლა"}</button>
    {failed && <span role="alert">გასვლა ვერ მოხერხდა. სცადე ხელახლა.</span>}
  </>
}

export function Action({ path, actor, action, label }: {
  path: string
  actor: string
  action: "claim" | "pay"
  label: string
}) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  // In particular, show the live order when Back restores a pre-checkout page.
  useEffect(() => {
    function restored(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload()
    }
    window.addEventListener("pageshow", restored)
    return () => window.removeEventListener("pageshow", restored)
  }, [])
  return <form method="post" action={path + "/action"} onSubmit={event => {
    if (submitting.current) return event.preventDefault()
    submitting.current = true
    setBusy(true)
  }}>
    <input type="hidden" name="actor" value={actor} />
    <input type="hidden" name="action" value={action} />
    <button type="submit" disabled={busy} className="cab-button">
      {busy ? (action === "claim" ? "იგზავნება…" : "მოწმდება…") : label}
    </button>
  </form>
}

export function RefreshStatus({ pending }: { pending: "approval" | "payment" }) {
  const router = useRouter()
  useEffect(() => {
    let remaining = pending === "payment" ? 6 : 15
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh()
      if (--remaining === 0) clearInterval(timer)
    }, pending === "payment" ? 5000 : 20000)
    return () => clearInterval(timer)
  }, [pending, router])
  return null
}
