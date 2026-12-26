// USD per million tokens, OpenAI standard tier. Checked on 22 December 2026 against
// developers.openai.com/api/docs/pricing and the model pages. Add a dated row when a
// price changes and keep the old one, so past months keep the price they were paid at.
export type ModelPrice = {
  model: string
  from: string // YYYY-MM-DD
  input: number
  cached: number
  cacheWrite: number
  output: number
  perMinute?: number
}

export const MODEL_PRICES: readonly ModelPrice[] = [
  { model: "gpt-5.6-sol", from: "2026-08-21", input: 4, cached: 0.4, cacheWrite: 5, output: 20 },
  // The Sol promotion ran until 30 November 2026.
  { model: "gpt-5.6-sol", from: "2026-12-01", input: 5, cached: 0.5, cacheWrite: 6.25, output: 30 },
  { model: "gpt-5.6-terra", from: "2026-07-30", input: 2, cached: 0.2, cacheWrite: 2.5, output: 12 },
  { model: "gpt-5.4-nano", from: "2026-01-01", input: 0.2, cached: 0.02, cacheWrite: 0.2, output: 1.25 },
  // The GPT-6 family. A row starts on the release day, or on 1 September 2026 when the
  // model is older: UNDA made its first model call on 6 September.
  { model: "gpt-6-astra", from: "2026-09-01", input: 10, cached: 1, cacheWrite: 12.5, output: 50 },
  { model: "gpt-6.2-astra", from: "2026-11-17", input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
  { model: "gpt-6.3-astra", from: "2026-12-11", input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
  { model: "gpt-6.1-sol", from: "2026-09-01", input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  { model: "gpt-6.2-sol", from: "2026-11-17", input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  { model: "gpt-6.1-terra", from: "2026-10-26", input: 1, cached: 0.05, cacheWrite: 1.25, output: 5 },
  { model: "gpt-6-luna", from: "2026-09-01", input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 },
  // Text prompts in, image tokens out.
  { model: "gpt-image-2.5-sunburst", from: "2026-09-08", input: 5, cached: 1.25, cacheWrite: 5, output: 30 },
  { model: "gpt-4o-mini-transcribe", from: "2026-01-01", input: 1.25, cached: 1.25, cacheWrite: 1.25, output: 5, perMinute: 0.003 },
]

/** Above this many input tokens OpenAI charges the whole request 2x for input and 1.5x for output. */
export const LONG_CONTEXT_TOKENS = 272_000

export function priceFor(model: string, day: string, prices: readonly ModelPrice[] = MODEL_PRICES): ModelPrice | null {
  // A dated snapshot costs the same as its alias.
  const name = model.replace(/-\d{4}-\d{2}-\d{2}$/, "")
  return prices.filter(p => p.model === name && p.from <= day).sort((a, b) => b.from.localeCompare(a.from))[0] ?? null
}

export type UsageCounts = {
  model: string; day: string; long: boolean
  input: number; cached: number; cacheWrite: number; output: number
  /** Audio length of calls that returned no token counts. */
  seconds: number
  searches?: number
  /** Summed list-price estimate captured at request time for Gemini video jobs. */
  invoiceUsd?: number | null
}

/** OpenAI web search, USD per call. Checked on 24 December 2026. Page content is billed as input tokens. */
export const WEB_SEARCH_USD = 0.01

/** Null means that the model has no known price, never that the call was free. */
export function usageCost(u: UsageCounts, prices: readonly ModelPrice[] = MODEL_PRICES): number | null {
  // The video creator and observer have different modality rates. Their stored
  // estimates already include thinking tokens and must not go through OpenAI rates.
  if (u.model === "gemini-omni-1.2-flash" || u.model === "gemini-3.5-flash-lite") {
    return typeof u.invoiceUsd === "number" && Number.isFinite(u.invoiceUsd) && u.invoiceUsd >= 0 ? u.invoiceUsd : null
  }
  const p = priceFor(u.model, u.day, prices)
  if (!p) return null
  const written = Math.min(u.cacheWrite, u.input)
  const cached = Math.min(u.cached, u.input - written)
  const plain = u.input - written - cached
  const inputRate = u.long ? 2 : 1, outputRate = u.long ? 1.5 : 1
  return ((plain * p.input + cached * p.cached + written * p.cacheWrite) * inputRate + u.output * p.output * outputRate) / 1_000_000
    + u.seconds / 60 * (p.perMinute ?? 0) + (u.searches ?? 0) * WEB_SEARCH_USD
}
