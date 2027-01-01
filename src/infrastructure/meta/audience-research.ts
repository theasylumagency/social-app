import { createHmac } from "node:crypto"
import { MetaGraphError, type MetaConfig } from "./graph"

type Group = { mode: "broad" | "any" | "all"; terms: string[] }
type Failure = "unavailable" | "expired" | "denied"
type Search = {
  term: string
  status: "matched" | "ambiguous" | "not_found" | Failure
  interests: string[]
}
type Estimate = Group & {
  status: "ready" | "unresolved" | Failure
  lower?: number
  upper?: number
}
export type AudiencePlan = { country: string; groups: Group[] }
export type AudienceEvidence = {
  source: "Meta"
  checkedAt: string
  country: string
  ageMin: 18
  placement: "unspecified"
  advantageAudienceRequested: false
  metric: "monthly_active_people"
  searches: Search[]
  estimates: Estimate[]
}

// ISO 3166-1 alpha-2. Whether Meta supports targeting in this market is a
// separate question. Never guess a country from the brand or the user's locale.
const countries = new Set(`AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS
MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO
RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/))
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const canonical = (term: string) => term.normalize("NFKC").toLowerCase().replace(/ +/g, " ")
const id = (v: unknown): v is string => typeof v === "string" && /^[1-9]\d{0,31}$/.test(v)
const opaque = (v: unknown): v is string => typeof v === "string" && /^[!-~]{1,8192}$/.test(v)

// A plan contains public interest labels only. No free-form prompts, customer
// identifiers, contact details, advertiser IDs, pixels or targeting objects.
function safeTerm(s: unknown): s is string {
  return typeof s === "string" && s.length >= 2 && s.length <= 64 && s.trim() === s &&
    /^[\p{L}][\p{L}\p{M} '&()’-]*$/u.test(s) && /\p{L}.*\p{L}/u.test(s) &&
    !/\p{L}{33}|\b(?:token|bearer|password|secret|authorization|api key|access key)\b/iu.test(s)
}
export function validAudiencePlan(plan: unknown): plan is AudiencePlan {
  if (!record(plan) || Object.keys(plan).length !== 2 || !Object.hasOwn(plan, "country") || !Object.hasOwn(plan, "groups") ||
      typeof plan.country !== "string" || !countries.has(plan.country) ||
      !Array.isArray(plan.groups) || plan.groups.length < 1 || plan.groups.length > 6) return false
  const unique = new Set<string>()
  for (const g of plan.groups) {
    if (!record(g) || Object.keys(g).length !== 2 || !Object.hasOwn(g, "terms") || !Object.hasOwn(g, "mode") ||
        (g.mode !== "broad" && g.mode !== "any" && g.mode !== "all") || !Array.isArray(g.terms) ||
        g.terms.length > 10 || ((g.mode === "broad") !== (g.terms.length === 0))) return false
    const group = new Set<string>()
    for (const term of g.terms) {
      if (!safeTerm(term)) return false
      const key = canonical(term)
      if (group.has(key)) return false
      group.add(key)
      unique.add(key)
    }
  }
  return unique.size <= 10
}

const maxBytes = 128 * 1024
async function readData(response: Response): Promise<unknown[] | Failure> {
  if (response.redirected || ![200, 400, 401, 403].includes(response.status) ||
      Number(response.headers.get("content-length")) > maxBytes) {
    void response.body?.cancel().catch(() => undefined)
    return "unavailable"
  }
  const reader = response.body?.getReader()
  if (!reader) return "unavailable"
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > maxBytes) return "unavailable"
      chunks.push(part.value)
    }
    const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!record(result)) return "unavailable"
    const code = record(result.error) ? result.error.code : undefined
    if (code === 190 || code === 102 || response.status === 401) return "expired"
    if (code === 10 || code === 200 || response.status === 403) return "denied"
    if (response.status !== 200 || "error" in result || !Array.isArray(result.data) || result.data.length > 100 ||
        (result.paging != null && (!record(result.paging) || result.paging.next != null))) return "unavailable"
    return result.data
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

type Lookup = { result: Search; match?: string }
function resolve(term: string, data: unknown[] | Failure, protectedValues: string[]): Lookup {
  const missing = (status: Search["status"]): Lookup => ({ result: { term, status, interests: [] } })
  if (typeof data === "string") return missing(data)
  const candidates = new Map<string, string>()
  for (const row of data) {
    if (!record(row) || typeof row.type !== "string") return missing("unavailable")
    // An employer or a job title with precisely the same name isn't an interest.
    if (row.type !== "interests") continue
    const { name, id: key } = row
    if (!id(key) || typeof name !== "string" || !name.trim() || name.length > 150 ||
        /[\p{Cc}\p{Cf}<>@]|https?:|access_token|appsecret_proof/iu.test(name) ||
        protectedValues.some(s => name.includes(s)) || (row.valid !== undefined && row.valid !== true) ||
        (candidates.has(key) && candidates.get(key) !== name)) return missing("unavailable")
    candidates.set(key, name)
  }
  if (!candidates.size) return missing("not_found")
  const wanted = canonical(term)
  // Accept a unique parenthesized taxonomy suffix such as "Tractor (vehicles)".
  // Never auto-pick an approximate suggestion or infer a synonym.
  const matches = [...candidates].filter(([, label]) => {
    const normalized = canonical(label)
    return normalized === wanted || normalized.replace(/ \([^()]+\)$/u, "") === wanted
  })
  if (matches.length === 1) {
    const [match, label] = matches[0]!
    return { result: { term, status: "matched", interests: [label] }, match }
  }
  return { result: { term, status: "ambiguous", interests: [...candidates.values()].slice(0, 3) } }
}

/** Caller verifies the brand's active connection, portfolio and revision before
 * research and again before persisting evidence. Only the two fixed read edges
 * receive this transient grant. No identifiers or upstream errors in the output. */
export async function researchMetaAudiences(config: Pick<MetaConfig, "appSecret" | "version">, token: string,
  accountId: string, plan: AudiencePlan, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<AudienceEvidence> {
  if (!opaque(config.appSecret) || typeof config.version !== "string" || !/^v[1-9]\d\.0$/.test(config.version))
    throw new MetaGraphError("configuration")
  if (!opaque(token) || !id(accountId) || !validAudiencePlan(plan)) throw new MetaGraphError("input")
  const { country } = plan
  const groups = plan.groups.map(({ mode, terms }) => ({ mode, terms: [...terms] }))
  const terms = new Map<string, string>()
  for (const g of groups) for (const t of g.terms) if (!terms.has(canonical(t))) terms.set(canonical(t), t)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  const proof = createHmac("sha256", config.appSecret).update(token).digest("hex")
  const base = "https://graph.facebook.com/" + config.version + "/act_" + accountId + "/"
  let stopped: Failure | undefined
  async function get(edge: "targetingsearch" | "delivery_estimate", params: Record<string, string>): Promise<unknown[] | Failure> {
    if (stopped || deadline.aborted) return stopped ?? "unavailable"
    try {
      const url = new URL(base + edge)
      url.search = new URLSearchParams({ ...params, appsecret_proof: proof }).toString()
      const response = await fetchImpl(url, { method: "GET", signal: deadline, redirect: "manual", cache: "no-store",
        credentials: "omit", headers: { Accept: "application/json", Authorization: "Bearer " + token } })
      const data = await readData(response)
      if (deadline.aborted) return "unavailable"
      if (data === "denied" || data === "expired") stopped = data
      if (response.status === 429) stopped = "unavailable"
      return data
    } catch {
      return "unavailable"
    }
  }

  const lookups = new Map<string, Lookup>()
  const queries = [...terms]
  // Limited concurrency keeps the callback short without unbounded fan-out.
  for (let i = 0; i < queries.length; i += 3) {
    await Promise.all(queries.slice(i, i + 3).map(async ([key, term]) => {
      const data = await get("targetingsearch", { q: term, fields: "id,name,type,valid", limit: "100",
        countries: JSON.stringify([country]), whitelisted_types: '["interests"]', locale: "en_US" })
      lookups.set(key, resolve(term, data, [token, config.appSecret, proof]))
    }))
  }
  const estimates: Estimate[] = []
  const cache = new Map<string, Omit<Estimate, keyof Group>>()
  for (const group of groups) {
    const inputs = group.terms.map(t => lookups.get(canonical(t))!)
    // No partial OR/AND, automatic broadening or duplicate-ID intersections.
    const ids = new Set(inputs.map(x => x.match))
    if (ids.has(undefined) || ids.size !== inputs.length) {
      const failure = inputs.map(x => x.result.status).find(s => s === "expired" || s === "denied" || s === "unavailable")
      estimates.push({ ...group, status: failure ?? "unresolved" })
      continue
    }
    const interests = [...ids].sort().map(key => ({ id: key }))
    const spec = JSON.stringify({ geo_locations: { countries: [country] }, age_min: 18, age_max: 65,
      targeting_automation: { advantage_audience: 0 },
      ...(group.mode === "broad" ? {} : { flexible_spec: group.mode === "all"
        ? interests.map(item => ({ interests: [item] })) : [{ interests }] }) })
    let result = cache.get(spec)
    if (!result) {
      const data = await get("delivery_estimate", { targeting_spec: spec, optimization_goal: "REACH",
        fields: "estimate_ready,estimate_mau_lower_bound,estimate_mau_upper_bound" })
      result = { status: typeof data === "string" ? data : "unavailable" }
      if (Array.isArray(data) && data.length === 1 && record(data[0]) && data[0].estimate_ready === true) {
        const { estimate_mau_lower_bound: lower, estimate_mau_upper_bound: upper } = data[0]
        if (typeof lower === "number" && typeof upper === "number" && Number.isSafeInteger(lower) &&
            Number.isSafeInteger(upper) && lower >= 0 && lower <= upper) result = { status: "ready", lower, upper }
      }
      cache.set(spec, result)
    }
    estimates.push({ ...group, ...result })
  }
  return { source: "Meta", checkedAt: new Date().toISOString(), country, ageMin: 18, placement: "unspecified",
    advantageAudienceRequested: false, metric: "monthly_active_people",
    searches: queries.map(([key]) => lookups.get(key)!.result), estimates }
}
