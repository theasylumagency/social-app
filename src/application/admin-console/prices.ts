// USD per million tokens, OpenAI standard tier. Checked on 22 December 2026 against
// developers.openai.com/api/docs/pricing and the model pages. Add a dated row when a
// price changes and keep the old one, so past months keep the price they were paid at.
export type ModelPrice = {
  model: string
  from: string // YYYY-MM-DD
  input: number
  cached: number
  cacheWrite: number
  cacheWrite12h?: number
  output: number
  perMinute?: number
}

export const MODEL_PRICES: readonly ModelPrice[] = [
  { model: "gpt-5.6-sol", from: "2026-08-21", input: 4, cached: 0.4, cacheWrite: 5, output: 20 },
  // The Sol promotion ran until 30 November 2026.
  { model: "gpt-5.6-sol", from: "2026-12-01", input: 5, cached: 0.5, cacheWrite: 6.25, output: 30 },
  { model: "gpt-5.6-terra", from: "2026-07-30", input: 2, cached: 0.2, cacheWrite: 2.5, output: 12 },
  { model: "gpt-5.4-nano", from: "2026-01-01", input: 0.2, cached: 0.02, cacheWrite: 0.2, output: 1.25 },
  // Standard 12h rates from developers.openai.com/api/docs/pricing on 31 December 2026.
  // The GPT-6 family. A row starts on the release day, or on 1 September 2026 when the
  // model is older: UNDA made its first model call on 6 September.
  { model: "gpt-6-astra", from: "2026-09-01", input: 10, cached: 1, cacheWrite: 12.5, output: 50 },
  { model: "gpt-6.2-astra", from: "2026-11-17", input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
  { model: "gpt-6.3-astra", from: "2026-12-11", input: 8, cached: 0.4, cacheWrite: 10, cacheWrite12h: 20, output: 40 },
  { model: "gpt-6.1-sol", from: "2026-09-01", input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
  { model: "gpt-6.2-sol", from: "2026-11-17", input: 2, cached: 0.1, cacheWrite: 2.5, cacheWrite12h: 5, output: 10 },
  { model: "gpt-6.1-terra", from: "2026-10-26", input: 1, cached: 0.05, cacheWrite: 1.25, cacheWrite12h: 2.5, output: 5 },
  { model: "gpt-6-luna", from: "2026-09-01", input: 0.1, cached: 0.01, cacheWrite: 0.125, cacheWrite12h: 0.25, output: 0.5 },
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
  /** Subset of cacheWrite covered by 12-hour writes. The default is 30 minutes. */
  cacheWrite12h?: number
  /** Audio length of calls that returned no token counts. */
  seconds: number
  searches?: number
  /** Summed list-price estimate captured at request time for Gemini video jobs. */
  invoiceUsd?: number | null
}

/** OpenAI web search, USD per call. Checked on 24 December 2026. Page content is billed as input tokens. */
export const WEB_SEARCH_USD = 0.01

// Compare exactly the same input with all its tokens at the ordinary rate.
// Reads and writes are disjoint subsets. A 12h write replaces a 30m write,
// including when the provider reports a TTL upgrade on an existing prefix.
function inputCharges(u: UsageCounts, p: ModelPrice) {
  const written = Math.min(u.cacheWrite, u.input)
  const extended = Math.min(u.cacheWrite12h ?? 0, written)
  if (extended && p.cacheWrite12h === undefined) return null
  const cached = Math.min(u.cached, u.input - written)
  const unit = u.long ? 500_000 : 1_000_000
  const baselineUsd = u.input * p.input / unit
  const readDiscountUsd = cached * (p.input - p.cached) / unit
  const writePremiumUsd = ((written - extended) * (p.cacheWrite - p.input) +
    extended * ((p.cacheWrite12h ?? p.input) - p.input)) / unit
  const netUsd = readDiscountUsd - writePremiumUsd
  const inputUsd = ((u.input - written - cached) * p.input + cached * p.cached +
    (written - extended) * p.cacheWrite + extended * (p.cacheWrite12h ?? 0)) / unit
  return { baselineUsd, inputUsd, readDiscountUsd, writePremiumUsd, netUsd }
}

export function validCacheCounts(u: UsageCounts) {
  return [u.input, u.cacheWrite, u.cached, u.cacheWrite12h ?? 0].every(n => Number.isSafeInteger(n) && n >= 0) &&
    u.input > 0 && u.cached + u.cacheWrite <= u.input && (u.cacheWrite12h ?? 0) <= u.cacheWrite
}

/** A negative net means the reported write premiums exceeded the read discounts.
 * The caller must supply actual provider counts, never an application cache hit. */
export function cacheEconomics(u: UsageCounts, prices: readonly ModelPrice[] = MODEL_PRICES) {
  const p = priceFor(u.model, u.day, prices)
  if (!p || !validCacheCounts(u)) return null
  return inputCharges(u, p)
}

/** Null means that the model has no known price, never that the call was free. */
export function usageCost(u: UsageCounts, prices: readonly ModelPrice[] = MODEL_PRICES): number | null {
  // The video creator and observer have different modality rates. Their stored
  // estimates already include thinking tokens and must not go through OpenAI rates.
  if (u.model === "gemini-omni-1.2-flash" || u.model === "gemini-3.5-flash-lite") {
    return typeof u.invoiceUsd === "number" && Number.isFinite(u.invoiceUsd) && u.invoiceUsd >= 0 ? u.invoiceUsd : null
  }
  const p = priceFor(u.model, u.day, prices)
  if (!p) return null
  const input = inputCharges(u, p)
  if (!input) return null
  return input.inputUsd + u.output * p.output * (u.long ? 1.5 : 1) / 1_000_000
    + u.seconds / 60 * (p.perMinute ?? 0) + (u.searches ?? 0) * WEB_SEARCH_USD
}
