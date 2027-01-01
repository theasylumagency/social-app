import { ownerHint } from "../../blueprints/social/brand-discovery/market-position"
import { shift } from "../analytics/brand-overview"
import { localDate } from "../../lib/brand/week"
import { currentWeek } from "../dashboard/model"
import { commercialContext, type PriceRecord } from "../../blueprints/social/brand-discovery/commercial"
import type { DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import { compileBrandVoice } from "../../blueprints/social/brand-voice"
import { culturalContext } from "../../blueprints/social/calendar"
import { operatingChannels, type SocialStrategyProposal } from "../../blueprints/social/strategy/model"
import {
  BUYERS_SCHEMA, EDITOR_SCHEMA, MARKET_SCHEMA, SAMPLE_SCHEMA, adviseBuyers, adviseMarket, adviseSample, applyEdit, groundMarket, hedged, siteConditions, validateBuyers, validateSample,
  type ShortReport, type StudyBuyers, type StudyChannel, type StudyEdit, type StudyMarket, type StudySample,
} from "../../blueprints/social/study/model"
import { BUYERS_PROMPT, EDITOR_PROMPT, MARKET_PROMPT, SAMPLE_PROMPT } from "../../blueprints/social/study/prompts"
import { sourceFacts } from "../../blueprints/social/study/source-facts"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"

export type StudyVoice = "formal" | "informal" | ""
const known = (p: DiscoveryPayload) => { if (!p.understanding) throw Error("Business understanding required"); return p.understanding }
const offers = (p: DiscoveryPayload) => known(p).offers.map(({ name, description }, i) => ({ offerKey: "o" + (i + 1), name, description }))

// Prices only. The study has its own two buyers and never fills buyerResearch,
// which the paid discovery still prepares in full.
// The date and status of a reading are for the paid stages. Here they turned into
// a disclaimer next to a price that the site shows today.
function priceList(p: DiscoveryPayload) {
  const { prices } = commercialContext(p.prices ? { prices: p.prices } : {})
  return prices ? { prices: { items: prices.items, omitted: prices.omitted } } : {}
}
const conditionsOf = (p: DiscoveryPayload) => siteConditions(p.sources.filter(s => s.url).map(s => s.text))

// Inspect the supplied pages before shortening the text sent to each role.
function evidenceOf(p: DiscoveryPayload) {
  const facts = sourceFacts(p.sources)
  return facts.length ? { sourceFacts: facts } : {}
}

/** Two weeks ahead of the actual day, not the rest of the calendar week. */
export function upcomingDates(now: Date) {
  const today = localDate(now), last = shift(today, 14)
  return culturalContext(currentWeek(now)).events.flatMap(event =>
    "date" in event && event.date && event.date >= today && event.date <= last ? [{ date: event.date, title: event.title, tone: event.tone }] : [],
  ).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 8)
}

// The site's own words, long enough to include conditions and guarantees.
function sources(p: DiscoveryPayload, budget = 14000) {
  return p.sources.flatMap(s => {
    const text = s.text.slice(0, Math.max(0, budget))
    budget -= text.length
    return text ? [{ title: s.title, url: s.url, text }] : []
  })
}

export async function researchMarket(p: DiscoveryPayload, reason: BrandReasoner, now: Date, ownerComparisons?: string): Promise<StudyMarket> {
  const u = known(p), own = p.input.website, conditions = conditionsOf(p)
  const hint = ownerHint(ownerComparisons)
  const found = await reason<Parameters<typeof groundMarket>[0]>({
    step: "study_market", version: "study-market-v6", prompt: MARKET_PROMPT, schema: MARKET_SCHEMA,
    search: { maxCalls: 4, country: "GE" },
    ground: (value, visited) => groundMarket(value as Parameters<typeof groundMarket>[0], visited, own),
    input: { ...evidenceOf(p), today: localDate(now), business: { name: u.name, website: own, summary: u.summary, positioning: u.positioning },
      ...(hint ? { ownerComparisons: hint } : {}),
      offers: offers(p).map(({ name, description }) => ({ name, description })), ...priceList(p), ...(conditions.length ? { conditions } : {}), notes: p.input.notes },
    advise: value => adviseMarket(value as Pick<StudyMarket, "competitors">),
  })
  return { competitors: found.competitors, social: found.social, patterns: found.patterns.map(x => x.fact), searchedAt: now.toISOString() }
}

export async function describeBuyers(p: DiscoveryPayload, market: StudyMarket | null, reason: BrandReasoner): Promise<StudyBuyers> {
  const u = known(p), lines = offers(p), prices = priceList(p).prices, conditions = conditionsOf(p), evidence = evidenceOf(p)
  return reason<StudyBuyers>({
    step: "study_buyers", version: "study-buyers-v6", prompt: BUYERS_PROMPT, schema: BUYERS_SCHEMA,
    input: { ...evidence, business: { name: u.name, summary: u.summary, positioning: u.positioning }, offers: lines, prices: prices ?? null,
      audienceSignals: u.audienceSignals.map(s => s.statement), market: market && { competitors: market.competitors },
      ...(conditions.length ? { conditions } : {}), sources: sources(p) },
    validate: value => validateBuyers(value as StudyBuyers, { offerKeys: lines.map(o => o.offerKey), priceIds: prices?.items.map(x => x.id) ?? [] }),
    advise: value => adviseBuyers(value as StudyBuyers, evidence.sourceFacts?.some(f => f.field === "warranty" && f.possibleConflict) ? [] : conditions),
  })
}

/** What the strategist sees in addition to the inspected social pages. */
export function strategyInput(p: DiscoveryPayload, market: StudyMarket | null, buyers: StudyBuyers, now: Date) {
  const u = known(p)
  return {
    business: { name: u.name, summary: u.summary, positioning: u.positioning, valueProposition: u.valueProposition },
    offers: offers(p).map(({ name, description }) => ({ name, description })), ...priceList(p), conditions: conditionsOf(p), ...evidenceOf(p),
    strengths: u.distinctiveSignals.map(s => s.statement), constraints: u.constraints,
    buyers: buyers.buyers.map(({ offerKeys: _offers, priceIds: _prices, ...buyer }) => { void _offers; void _prices; return buyer }),
    difference: buyers.difference, competitors: market?.competitors ?? [], categoryPatterns: market?.patterns ?? [],
    today: localDate(now), upcomingDates: upcomingDates(now), contentLanguage: p.input.language,
  }
}

export async function writeSample(p: DiscoveryPayload, market: StudyMarket | null, buyers: StudyBuyers, strategy: SocialStrategyProposal,
  topic: string, voice: StudyVoice, reason: BrandReasoner, now: Date): Promise<StudySample> {
  const u = known(p)
  const chosen = strategy.channels.filter(c => ["continue", "activate", "add"].includes(c.action)).map(c => c.channel)
  const ready = operatingChannels(strategy).filter(c => chosen.includes(c))
  const channels: StudyChannel[] = ready.length ? ready : ["facebook"]
  return reason<StudySample>({
    step: "study_post", version: "study-post-v4", prompt: SAMPLE_PROMPT, schema: SAMPLE_SCHEMA,
    input: {
      today: localDate(now), upcomingDates: upcomingDates(now), contentLanguage: p.input.language,
      ...evidenceOf(p), address: voice === "formal" ? "თქვენ" : voice === "informal" ? "შენ" : "as the brand's own site speaks",
      business: { name: u.name, summary: u.summary, positioning: u.positioning }, offers: offers(p).map(({ name, description }) => ({ name, description })),
      strengths: u.distinctiveSignals.map(s => s.statement), constraints: u.constraints, voice: compileBrandVoice(u.voice, p.sources),
      buyers: buyers.buyers.map(b => ({ name: b.name, moment: b.moment, question: b.question, hesitation: b.hesitation })),
      objective: strategy.objective, audienceChange: strategy.plan.audienceChange, channels: channels.map(channel => ({
        channel, role: strategy.channels.find(c => c.channel === channel)?.role ?? "" })),
      categoryPatterns: market?.patterns ?? [], ...(topic ? { ownerTopic: topic } : {}),
    },
    validate: value => validateSample(value as StudySample, channels),
    advise: value => adviseSample(value as StudySample, u.name, p.input.website),
  })
}

export async function editStudy(p: DiscoveryPayload, market: StudyMarket | null, buyers: StudyBuyers, sample: StudySample, reason: BrandReasoner) {
  const u = known(p)
  const edit = await reason<StudyEdit>({
    step: "study_editor", version: "study-editor-v3", prompt: EDITOR_PROMPT, schema: EDITOR_SCHEMA,
    input: {
      facts: { ...evidenceOf(p), business: u.summary, offers: offers(p).map(({ name, description }) => ({ name, description })), ...priceList(p),
        constraints: u.constraints, competitors: market?.competitors ?? [], sources: sources(p, 9000) },
      texts: {
        buyers: buyers.buyers.map(({ name, moment, question, alternatives, hesitation, answer }) => ({ name, moment, question, alternatives, hesitation, answer })),
        difference: buyers.difference, ideas: sample.ideas.map(({ title, idea }) => ({ title, idea })),
        post: { title: sample.post.title, caption: sample.post.caption, frames: sample.post.frames, visual: sample.post.visual, why: sample.post.why },
      },
    },
  })
  return applyEdit(buyers, sample, edit)
}

const publicPrice = ({ name, kind, amount, currency }: PriceRecord) => ({ name, kind, amount, currency })

/** Only finished stages reach the owner. A gap is dropped, never announced. */
export function shortReport(p: DiscoveryPayload, market: StudyMarket | null, buyers: StudyBuyers, sample: StudySample, strategy: SocialStrategyProposal): ShortReport {
  const names = new Map(offers(p).map(o => [o.offerKey, o.name])), prices = new Map(p.prices?.map(x => [x.id, x]))
  const conflicts = sourceFacts(p.sources).filter(f => f.possibleConflict && /^https?:\/\//i.test(f.url))
  return {
    ...(conflicts.length ? { conflicts } : {}),
    buyers: buyers.buyers.map(({ offerKeys, priceIds, ...buyer }) => ({ ...buyer,
      offers: offerKeys.flatMap(k => names.get(k) ?? []), prices: priceIds.flatMap(k => { const price = prices.get(k); return price ? [publicPrice(price)] : [] }) })),
    difference: buyers.difference, competitors: market?.competitors ?? [], searchedAt: market?.competitors.length ? market.searchedAt : "",
    post: sample.post,
    ideas: sample.ideas.filter((_, i) => i !== sample.chosen).slice(0, 2).map(({ title, idea }) => ({ title, idea })),
    channels: strategy.channels.map(({ channel, action, role, reason }) => ({ channel, action, role, reason })).filter(c => !hedged(c.reason) || c.action !== "doNotUse"),
    horizon: strategy.horizon,
    pages: [...new Set(p.sources.filter(s => s.url).map(s => s.title))],
  }
}
