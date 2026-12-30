import { isClipSeconds, legacyClipSeconds } from "../../blueprints/social/reels/duration"
// Gemini Interactions reports separate totals for answer and thinking tokens.
// Retain only metering data. Never persist echoed media, prompts or provider messages.
export type OmniMeter = { usage: Record<string, unknown>; costUsd: number | null }
type Counts = Record<string, number>
const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 2_147_483_647 ? n : null
const sum = (parts: Counts) => Object.values(parts).reduce((a,b) => a+b, 0)

function modalities(value: unknown): Counts | null {
  if (value === undefined) return {}
  if (!Array.isArray(value) || value.length > 5) return null
  const counts: Counts = {}
  for (const part of value) {
    const name = typeof part?.modality === "string" ? part.modality.toLowerCase() : ""
    const tokens = count(part?.tokens)
    if (!["text","image","video","audio","document"].includes(name) || name in counts || tokens === null) return null
    counts[name] = tokens
  }
  return counts
}

// https://aistudio.google.com/docs/pricing#gemini-omni-1.2-flash
// Standard 720p only. Unknown or conflicting usage stays unpriced.
export function omniMeter(raw: unknown, mode: "render" | "observe" = "render", seconds = legacyClipSeconds): OmniMeter {
  const u = raw && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const usage: Record<string, unknown> = {}
  for (const key of ["total_input_tokens", "total_output_tokens", "total_thought_tokens",
    "total_tokens", "total_cached_tokens", "total_tool_use_tokens"]) {
    if (count(u[key]) !== null) usage[key] = u[key]
  }
  function parse(key: string) {
    const parts = modalities(u[key])
    if (parts && key in u) usage[key] = Object.entries(parts).map(([modality,tokens]) => ({modality,tokens}))
    return parts
  }
  const inputs = parse("input_tokens_by_modality")
  const outputs = parse("output_tokens_by_modality")
  const unknown = { usage, costUsd: null }
  if (!inputs || !outputs) return unknown
  const input = "total_input_tokens" in u ? count(u.total_input_tokens) : count(sum(inputs))
  const output = "total_output_tokens" in u ? count(u.total_output_tokens) : count(sum(outputs))
  if (!input || !output || (Object.keys(inputs).length && sum(inputs) !== input)) return unknown
  // If only a modality breakdown was returned the SQL ledger still needs
  // normalized totals. Never substitute totals for malformed explicit counts.
  usage.total_input_tokens = input
  usage.total_output_tokens = output
  const total = count(u.total_tokens)
  const thought = "total_thought_tokens" in u ? count(u.total_thought_tokens) : total === input + output ? 0 : null
  if (thought === null || ("total_tokens" in u && total !== input + output + thought)
      || ("total_tool_use_tokens" in u && count(u.total_tool_use_tokens) !== 0)) return unknown
  const cached = "total_cached_tokens" in u ? count(u.total_cached_tokens) : 0
  if (cached === null || cached > input) return unknown
  if (mode === "observe") {
    // https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite
    // Standard. Input $0.30/M across modalities, cached $0.03/M, output $2.50/M.
    if (inputs.document || (Object.keys(outputs).length && (outputs.text !== output || sum(outputs) !== output))) return unknown
    return { usage, costUsd: ((input - cached) * 30 + cached * 3 + (output + thought) * 250) / 100_000_000 }
  }
  if (cached || (inputs.text ?? 0) + (inputs.image ?? 0) !== sum(inputs)) return unknown
  if (!Object.keys(outputs).length && isClipSeconds(seconds) && output === 5792 * seconds) {
    outputs.video = output
    usage.video_tokens_inferred = true
  }
  const { video, text = 0 } = outputs
  if (!video || video + text !== output || sum(outputs) !== output) return unknown
  // Half-microdollar units avoid cumulative rounding and double counting.
  return { usage, costUsd: (3 * input + 18 * (text + thought) + 24 * video) / 2_000_000 }
}
