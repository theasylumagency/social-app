import { marketObject, nullableText } from "./market-position"
import { publicSourceUrl } from "./public-source-url"

const levels = ["overview", "comparison", "deep"] as const
type Depth = typeof levels[number]
export const depthNames: Record<Depth, string> = {
  overview: "მიმოხილვა", comparison: "შედარებითი კვლევა", deep: "სიღრმისეული კვლევა",
}
export const coverageNames = {
  unverified: "ადგილობრივი ალტერნატივა ვერ გადამოწმდა",
  partial: "საჭირო წყაროების მხოლოდ ნაწილი მოიძებნა",
  supported: "შედარებისთვის წყაროები მოიძებნა",
}
export const factorNames = {
  commercial: "კომერციული მნიშვნელობა", strategic: "სტრატეგიული მნიშვნელობა",
  potential: "ზრდის შესაძლებლობა", timing: "აქტუალურობა", errorRisk: "შეცდომის ფასი",
}
type MarketPlan = {
  key: string; name: string; need: string; offers: string[]; supports: string[]
  plannedDepth: Depth; factors: Record<keyof typeof factorNames, string | null>
  why: string; nextCheck: string; affects: string[]; evidence: string[]
}
type Investigation = {
  marketKey: string; trendUrl: string; trend: string; unmetNeed: string
  hypothesis: string; counterEvidence: string
}
export type ResearchMarket = MarketPlan & {
  depth: Depth; coverage: keyof typeof coverageNames; investigation?: Investigation
}
export type ResearchDraft = { markets: MarketPlan[]; investigations: Investigation[] }

const text = (maxLength: number) => ({ type:"string", minLength:1, maxLength })
const ids = (minItems = 0) => ({ type:"array", minItems, items:text(16) })
const plan = marketObject({
  key:text(16), name:text(100), need:text(210), offers:ids(1), supports:ids(),
  plannedDepth:{ type:"string", enum:levels },
  factors:marketObject(Object.fromEntries(Object.keys(factorNames).map(key => [key, nullableText(140)]))),
  why:text(240), nextCheck:text(200), affects:ids(), evidence:ids(),
})
const investigation = marketObject({
  marketKey:text(16), trendUrl:text(600), trend:text(250), unmetNeed:text(200),
  hypothesis:text(210), counterEvidence:text(210),
})
export const researchProperties = {
  markets:{ type:"array", minItems:1, items:plan },
  investigations:{ type:"array", minItems:0, items:investigation },
}

export const DEPTH_RULES = `Your job is to allocate research effort. The director makes the business choice separately.
Map each supplied offer to the buyer's actual task and plausible alternatives. Revise the grouping as you discover new evidence. Use keys m1,m2,... and offer keys o1,o2,... in input order. Put independently chosen items in offers, bundled conditions and enabling services in supports. Each market needs a core offer. Use affects for OTHER market keys where this choice may influence purchase or trust.
Choose your own route within ten web calls. Seek useful breadth across distinct needs and follow a consequential lead whenever it emerges. Combined searches, related sellers, substitutes or hiring may help. Leave unverified needs visible. Stop when another search is unlikely to change a decision. A question about private capacity or owner priorities can go directly in nextCheck if public sources cannot answer it.
In need describe the buyer, job and alternative. Assess commercial importance, strategic dependencies, growth opportunity, timing and cost of error independently. Use null where unknown. Distinguish hypotheses from observed facts. Catalog prominence, price and listing counts cannot establish demand or profit. In why name the decision at stake. In nextCheck give the smallest useful check or explain why to stop.
plannedDepth expresses the effort warranted, even when evidence falls short. Choose overview for orientation, comparison to evaluate a local alternative or deep to investigate a consequential hypothesis. Use evidence for relevant listings (local1, international1 etc.) or [] if none were verified.
For a deep investigation choose evidence suited to the question. A technical specification, service policy, buyer study or dated trend can be relevant. Use foreign examples only where they help. In investigations give the exact inspected source in trendUrl and its concrete finding, scope and limits in trend. Date and locate actual trends. State the buyer problem or possible unmetNeed, the hypothesis and what counterEvidence would overturn it. Never infer actual buyer behaviour from a specification or listing. Omit unsupported investigations. Depth describes the work done, never proof of the hypothesis. Keep each field brief.`

// Only the model groups offers. A dropped listing must never leave an assessment
// referring to a different row, or turn an intended investigation into a finding.
export function groundResearch(input: ResearchDraft, refs: ReadonlyMap<string,string>, visited: readonly string[]): ResearchMarket[] {
  const urls = new Set(visited.map(publicSourceUrl).filter(Boolean))
  return input.markets.map(row => {
    const evidence = [...new Set(row.evidence.flatMap(ref => refs.get(ref) ?? []))]
    const local = evidence.some(ref => ref.startsWith("local"))
    const detail = input.investigations.find(item => item.marketKey === row.key)
    const source = detail && publicSourceUrl(detail.trendUrl)
    // A traced investigation may answer a technical question without a foreign
    // analogue or even a rival listing. Local coverage remains separate.
    const investigation = row.plannedDepth === "deep" && detail && source && urls.has(source)
      ? { ...detail, trendUrl:source } : undefined
    const depth = investigation ? "deep" : local && row.plannedDepth !== "overview" ? "comparison" : "overview"
    const coverage = !local ? "unverified"
      : depth !== row.plannedDepth || row.evidence.some(key => !refs.has(key)) ? "partial" : "supported"
    return { ...row, evidence, depth, coverage, ...(investigation ? {investigation} : {}) }
  })
}

// A revision uses the recorded search trace. It cannot buy a second web search.
export function researchIssues(rows: ResearchMarket[] | undefined, offerCount: number) {
  if (!rows?.length) return ["Provide the buyer markets for all supplied offers."]
  const valid = new Set(Array.from({length:offerCount}, (_,i) => "o" + (i+1)))
  const seen = new Set<string>(), ids = new Set(rows.map(r => r.key))
  const problems = new Set<string>()
  if (ids.size !== rows.length) problems.add("Use unique market keys.")
  for (const row of rows) {
    if (!/^m[1-9]\d*$/.test(row.key)) problems.add("Use market keys m1, m2, ...")
    if (!row.offers.length) problems.add("Each market needs an independently chosen offer.")
    for (const id of [...row.offers,...row.supports]) {
      if (!valid.has(id)) problems.add("Unknown offer: "+id)
      else seen.add(id)
    }
    if (row.supports.some(id => row.offers.includes(id))) problems.add("Choose one role per offer within the same market.")
    if (row.affects.some(id => id === row.key || !ids.has(id))) problems.add("Link only other listed markets.")
  }
  const missing = [...valid].filter(id => !seen.has(id))
  if (missing.length) problems.add("Assign missing offers to their markets: "+missing.join(", "))
  return [...problems]
}
