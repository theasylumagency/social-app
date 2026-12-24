import { mkdir, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { usageCost } from "../../src/application/admin-console/prices"
import { advanceDiscovery } from "../../src/application/brand-discovery/advance"
import { inspectSocialPresence } from "../../src/application/social-strategy/reconnaissance"
import { describeBuyers, editStudy, researchMarket, shortReport, strategyInput, writeSample } from "../../src/application/short-study/steps"
import { emptyDiscovery, type BrandDossier, type DiscoverySession } from "../../src/blueprints/social/brand-discovery/model"
import { STRATEGY_SCHEMA, validateStrategyProposal, type SocialStrategyProposal } from "../../src/blueprints/social/strategy/model"
import { siteConditions, withoutCaveats } from "../../src/blueprints/social/study/model"
import { STUDY_STRATEGY_PROMPT } from "../../src/blueprints/social/study/prompts"
import { createBrandReasoner, type BrandModelRun } from "../../src/infrastructure/models/brand-reasoning"
import { studyModel, type StudyStage } from "../../src/infrastructure/models/runtime-policy"
import { captureBrandWebsite } from "../../src/infrastructure/web/website-discovery"

// Runs the free study on one site without the database and prints what the owner
// would read, with the price of every request. Compare models with the two variables:
//   OPENAI_STUDY_HARD_MODEL=gpt-6.2-sol npm run eval:study -- https://example.com/
const [website = "", ...rest] = process.argv.slice(2).filter(x => x !== "--")
const notes = rest.join(" ")
if (!website && !notes) throw Error("Usage: npm run eval:study -- <website> [business description]")
if (!process.env.OPENAI_API_KEY) throw Error("OPENAI_API_KEY is required")

console.log("\n=== Strategy and post:", studyModel("post").model, "· the rest:", studyModel("buyers").model, "===")
const now = new Date(), costs: { step: string; model: string; usd: number | null; seconds: number; input: number; output: number; searches: number; errors: number; notes: string[] }[] = []
const record = async (run: BrandModelRun) => {
  const u = (run.usage ?? {}) as { input_tokens?: number; output_tokens?: number; web_search_calls?: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } }
  const input = u.input_tokens ?? 0, output = u.output_tokens ?? 0, searches = u.web_search_calls ?? 0
  costs.push({ step: run.step, model: run.model, input, output, searches, seconds: Math.round(run.durationMs / 1000), errors: run.validationErrors.length, notes: run.validationErrors,
    usd: usageCost({ model: run.model, day: now.toISOString().slice(0, 10), long: false, input, cached: u.input_tokens_details?.cached_tokens ?? 0,
      cacheWrite: u.input_tokens_details?.cache_write_tokens ?? 0, output, searches, seconds: 0 }) })
  const last = costs.at(-1)!
  console.log(run.step, "·", run.model, "·", last.seconds + "s", "·", last.usd === null ? "no listed price" : "$" + last.usd.toFixed(3))
  if (run.validationErrors.length) console.log("  asked again:", run.validationErrors.join(" | "))
}
const model = (stage: StudyStage) => createBrandReasoner(record, studyModel(stage))

let session: DiscoverySession = { id: randomUUID(), ownerId: "evaluation", brandId: null, revision: 1, status: "running", step: "sources",
  payload: emptyDiscovery({ website, notes, language: "ka" }), error: null, updatedAt: now.toISOString(), leaseUntil: null }
while (session.step !== "audiences") session = { ...session, ...await advanceDiscovery(session, { capture: captureBrandWebsite, reason: model("reading") }) }
const p = session.payload
console.log("Pages read:", p.sources.filter(s => s.url).map(s => decodeURIComponent(s.url!) + " (" + s.text.length + ")").join(", ") || "none")
console.log("Conditions found:", siteConditions(p.sources.filter(s => s.url).map(s => s.text)).length)
const market = await researchMarket(p, model("market"), now).catch(error => { console.warn("The market search failed:", error instanceof Error ? error.message : error); return null })
let buyers = await describeBuyers(p, market, model("buyers"))
const sources = await inspectSocialPresence({ sessionId: session.id, payload: p } as BrandDossier, market?.social ?? [])
const strategy = await model("strategy")<SocialStrategyProposal>({ step: "social_strategy", version: "study-strategy-v2", prompt: STUDY_STRATEGY_PROMPT,
  input: { ...strategyInput(p, market, buyers, now), socialSources: sources.map(({ channel, url, capturedAt, text, availability }) => ({ channel, url, capturedAt, text: text.slice(0, 4000), availability })) },
  schema: STRATEGY_SCHEMA, validate: value => validateStrategyProposal(value as SocialStrategyProposal, sources) })
let sample = await writeSample(p, market, buyers, strategy, "", "", model("post"), now)
const draft = sample.post.caption
const edited = await editStudy(p, market, buyers, sample, model("editor")).catch(() => null)
if (edited) ({ buyers, sample } = edited)
const r = shortReport(p, market, buyers, sample, strategy)

const usd = costs.reduce((sum, c) => sum + (c.usd ?? 0), 0)
const text = [
  "# " + p.understanding!.name, withoutCaveats(p.understanding!.summary),
  "## ვინ ყიდულობს და რა აჩერებს", ...r.buyers.map(b => ["### " + b.name, b.moment, "> " + b.question, "ადარებს: " + b.alternatives.join(" · "), "აჩერებს: " + b.hesitation, "პასუხი: " + b.answer,
    b.prices.length ? "ფასი: " + b.prices.map(x => x.name + " " + x.amount + " " + x.currency).join("; ") : ""].filter(Boolean).join("\n\n")),
  "## შენ და კონკურენტები", r.difference, ...r.competitors.map(c => "- **" + c.name + "** (" + c.url + ") " + [c.price, c.offer, c.contrast].filter(Boolean).join(" ")),
  "## სტრატეგია", strategy.objective, strategy.rationale, ...r.channels.map(c => "- **" + c.channel + "** · " + c.action + " · " + c.role + " " + c.reason),
  "## ერთი მზა პოსტი", "**" + r.post.title + "** (" + r.post.channel + ", " + r.post.format + ")", r.post.caption, ...r.post.frames.map((f, i) => (i + 1) + ". " + f), "ვიზუალი: " + r.post.visual, r.post.why,
  "## კიდევ იდეები", ...r.ideas.map(i => "- **" + i.title + "** " + i.idea),
].join("\n\n")
const prices = p.prices?.map(x => x.name + " = " + x.amount + " " + x.currency) ?? []
await mkdir(".local", { recursive: true })
const file = ".local/study-" + (website ? new URL(website).hostname : "notes") + "-" + studyModel("post").model + "-" + now.getTime()
await writeFile(file + ".json", JSON.stringify({ report: r, strategy, draft, prices, costs, usd }, null, 2))
await writeFile(file + ".md", text)
console.log(text + "\n")
if (draft !== r.post.caption) console.log("Post before the editor:\n" + draft + "\n")
console.log("Prices found:", prices.join(" | ") || "none")
console.table(costs.map(({ notes: _notes, usd, ...cost }) => { void _notes; return { ...cost, usd: usd === null ? "?" : usd.toFixed(3) } }))
console.log("Characters:", text.length, "Requests:", costs.length, "Cost: $" + usd.toFixed(3) + (costs.some(c => c.usd === null) ? " + models without a listed price" : ""), "Saved:", file + ".md")
