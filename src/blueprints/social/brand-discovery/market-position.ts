import { publicSourceUrl } from "./public-source-url"
import type { StudyCompetitor } from "../study/model"

export type MarketIdentity = {
  brand: string | null
  channel: string
  companyRole: "owner" | "supplier" | "unknown"
  company: string | null
  companyUrl: string | null
}

export const nullableText = (maxLength: number) => ({ type: ["string", "null"], minLength: 1, maxLength })
export function marketObject(properties: Record<string, unknown>) {
  return { type: "object", additionalProperties: false, properties, required: Object.keys(properties) }
}
export const identitySchema = marketObject({
  brand: nullableText(120), channel: { type: "string", minLength: 1, maxLength: 120 },
  companyRole: { type: "string", enum: ["owner", "supplier", "unknown"] },
  company: nullableText(160), companyUrl: nullableText(600),
})

export const IDENTITY_RULE = `Keep the company, customer-facing brand, sales channel and specific offer separate. Name the option as buyers see it. identity.brand is the public storefront or service brand the buyer deals with (null if unclear), never the equipment maker or product label unless the store itself uses that name. Put product brand and model in offer. identity.channel is the sales route such as its site domain or outlet. Record the exact relationship explicitly stated on a page inspected on the channel's own site. companyRole=owner only if the page directly says who owns the storefront. Terms naming the contracting seller or supplier establish supplier only, even if they say 'our website'. Prefer explicit ownership when available. Give the named company and exact companyUrl together for either role. Do not substitute a trading name for a legal entity if the latter is identified on the same page. If neither is established, use unknown and both null. Matching phone, price, stock, design or product code alone cannot establish ownership. Keep legal ownership out of the other fields.`

export const POSITION_RULE = `Treat market rows as buyer options. Never count rows or domains as independent companies. Shared ownership does not establish interchangeable brands. Keep uncertain alternatives visible. Treat positioning, buyer overlap and substitution as hypotheses unless supported by buyer evidence.`

// A model may already include the product brand or store in the option name.
export function marketTitle(row: StudyCompetitor) {
  const parts = [row.name]
  for (const term of [row.identity?.brand, row.identity?.channel]) {
    if (term && !parts.join(" ").toLowerCase().includes(term.toLowerCase())) parts.push(term)
  }
  return parts.join(" · ")
}

export function companyLabel(id: MarketIdentity) {
  if (!id.company || !id.companyUrl) return null
  if (id.companyRole === "owner") return "საიტის მფლობელი — " + id.company
  if (id.companyRole === "supplier") return "მიმწოდებელი — " + id.company
  return null
}

export function ownerHint(raw: unknown) {
  if (typeof raw !== "string") return ""
  const hint = raw.normalize().trim()
  return hint.length <= 500 && !/[\p{Cc}\p{Cs}]/u.test(hint) ? hint : ""
}

function page(raw: string) {
  const url = publicSourceUrl(raw)
  if (!url) return null
  const value = new URL(url)
  value.hostname = value.hostname.replace(/^www\./, "")
  value.searchParams.delete("utm")
  return value
}

// A source trace establishes URL provenance, not the truth of a claim.
// Deduplicate the same listing, never a seller or a whole domain.
export function marketFilter(visited: readonly string[], website: string) {
  const pages = new Set(visited.map(raw => page(raw)?.href).filter(Boolean))
  const self = page(website)?.hostname
  const seen = new Set<string>()
  return function keep<T extends StudyCompetitor>(row: T): T | null {
    const offer = page(row.url)
    if (!offer || offer.hostname === self || !pages.has(offer.href)) return null
    const key = JSON.stringify([offer.href, ...[row.identity?.brand, row.identity?.channel, row.offer]
      .map(s => s?.normalize().trim().toLowerCase().replace(/\s+/gu, " "))])
    if (seen.has(key)) return null
    seen.add(key)
    const identity = row.identity
    if (!identity) return row // previously stored studies
    const proof = identity.companyUrl && page(identity.companyUrl)
    if (companyLabel(identity) && identity.company?.trim() && proof && proof.hostname === offer.hostname && pages.has(proof.href)) return row
    return { ...row, identity: { ...identity, companyRole: "unknown", company: null, companyUrl: null } }
  }
}
