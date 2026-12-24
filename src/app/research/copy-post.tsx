"use client"
import { useState } from "react"

export function CopyPost({ text }: { text: string }) {
  const [state, setState] = useState<"" | "copied" | "failed">("")
  async function copy() {
    try { await navigator.clipboard.writeText(text); setState("copied") } catch { setState("failed") }
  }
  return <button type="button" className="cab-tool fs-no-print" onClick={copy} aria-live="polite">
    {state === "copied" ? "დაკოპირდა" : state === "failed" ? "მონიშნე და დააკოპირე" : "ტექსტის კოპირება"}</button>
}
