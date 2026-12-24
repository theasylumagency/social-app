import { usageCost } from "./prices"

/** One row per settled generation. Retrying delivery, reusing an attachment,
 * or showing the same image in multiple slots must not multiply provider cost. */
export type ImageAttempt = {
  owner: string | null
  brand: string | null
  name: string | null
  day: string
  model: string
  quality: string
  aspect: string
  input: unknown
  output: unknown
  billed: string | null
  rate: unknown
  delivered: boolean
  used: boolean | null
  sandbox: boolean
  debited: boolean
}

const validToken = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0

export function imageCharge(a: ImageAttempt) {
  // A confirmed provider amount, when available, supersedes the listed tariff.
  if (a.billed !== null && a.billed.trim() && Number.isFinite(Number(a.billed)) && Number(a.billed) >= 0)
    return { usd: Number(a.billed), confirmed: true }
  // The direct /images/generations adapter accepts text only, with no cached
  // inputs. A partial usage object is not evidence of a zero-cost request.
  const usd = validToken(a.input) && validToken(a.output) && (a.input > 0 || a.output > 0)
    ? usageCost({ day: a.day, model: a.model, long: false, input: a.input, output: a.output, cached: 0, cacheWrite: 0, seconds: 0 })
    : null
  return { usd, confirmed: false }
}

function bucket(key: string, label: string) {
  return {
    key, label, calls: 0, delivered: 0, used: 0, untracked: 0, credits: 0,
    unknown: 0, confirmed: 0, missingRates: 0, usd: 0, gel: 0,
  }
}
export type ImageBucket = ReturnType<typeof bucket>
export type ImageAmount = { usd: number; gel: number | null; incomplete: boolean } | null

/** Only the sum may be expressed as a lower bound. Preserve a real zero. */
export function imageAmount(row: ImageBucket, denominator?: number): ImageAmount {
  if (!row.calls || row.calls === row.unknown || (denominator !== undefined && (denominator <= 0 || row.unknown))) return null
  return { usd: row.usd / (denominator ?? 1), gel: row.missingRates ? null : row.gel / (denominator ?? 1), incomplete: row.unknown > 0 }
}

export function summarizeImages(rows: readonly ImageAttempt[]) {
  const all = bucket("all", "სულ")
  const test = bucket("test", "სატესტო გადახდებით")
  const owners = new Map<string, { summary: ImageBucket; brands: Map<string, ImageBucket> }>()
  const formats = new Map<string, ImageBucket>()
  for (const r of rows) {
    const charge = imageCharge(r)
    const add = (s: ImageBucket) => {
      s.calls++
      if (r.delivered) {
        s.delivered++
        if (r.used === null) s.untracked++
        else if (r.used) s.used++
      }
      if (r.debited) s.credits++
      if (charge.usd === null) s.unknown++
      else {
        s.usd += charge.usd
        if (charge.confirmed) s.confirmed++
        if (typeof r.rate === "number" && r.rate > 1 && r.rate < 10) s.gel += charge.usd * r.rate
        else s.missingRates++
      }
    }
    add(all)
    if (r.sandbox) add(test)
    const id = r.owner ?? "", key = r.brand ?? ""
    if (!owners.has(id)) owners.set(id, { summary: bucket(id, ""), brands: new Map() })
    const owner = owners.get(id)!
    add(owner.summary)
    if (!owner.brands.has(key)) owner.brands.set(key, bucket(key, r.name || (r.brand ? "უსახელო ბრენდი" : "ბრენდი არ არის მითითებული")))
    add(owner.brands.get(key)!)
    const label = [r.model, r.quality, r.aspect].join(" · ")
    if (!formats.has(label)) formats.set(label, bucket(label, label))
    add(formats.get(label)!)
  }
  const desc = (a: ImageBucket, b: ImageBucket) => b.usd - a.usd || b.calls - a.calls
  const accounts = Array.from(owners.values(), o => ({ summary: o.summary, brands: [...o.brands.values()].sort(desc) }))
  return {
    all, test, byOwner: accounts.sort((a, b) => desc(a.summary, b.summary)), formats: [...formats.values()].sort(desc),
    // There may be multiple deleted users behind a single anonymous group.
    perOwner: owners.has("") ? null : imageAmount(all, owners.size),
  }
}
export type ImageSummary = ReturnType<typeof summarizeImages>
