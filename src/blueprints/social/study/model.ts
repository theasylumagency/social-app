import type { JsonSchema } from "../brand-discovery/schemas"
import type { PriceRecord } from "../brand-discovery/commercial"

/** The free study. Everything here is shown to the owner, so a stage that has
 * nothing to say stays silent. No weekly plan is made before a subscription. */
export type StudyCompetitor = { name: string; url: string; offer: string; price: string | null; contrast: string }
export type StudyMarket = { competitors: StudyCompetitor[]; social: string[]; patterns: string[]; searchedAt: string }
export type StudyBuyerDraft = {
  name: string; moment: string; question: string; alternatives: string[]
  hesitation: string; answer: string; offerKeys: string[]; priceIds: string[]
}
export type StudyBuyers = { buyers: StudyBuyerDraft[]; difference: string; questions: string[] }
export type StudyChannel = "facebook" | "instagram" | "linkedin"
export type StudyPost = {
  channel: StudyChannel; format: "text" | "image" | "carousel"
  title: string; caption: string; frames: string[]; visual: string; why: string
}
export type StudyIdea = { title: string; idea: string; anchor: string }
export type StudySample = { ideas: StudyIdea[]; chosen: number; post: StudyPost }

/** Checkpoints of one study. A retry never repeats a finished paid stage. */
export type StudyWork = { market?: StudyMarket | null; buyers?: StudyBuyers; sample?: StudySample; edited?: boolean }

export type ShortReport = {
  buyers: (Omit<StudyBuyerDraft, "offerKeys" | "priceIds"> & {
    offers: string[]; prices: Pick<PriceRecord, "name" | "kind" | "amount" | "currency">[]
  })[]
  difference: string
  competitors: StudyCompetitor[]
  searchedAt: string
  post: StudyPost
  ideas: { title: string; idea: string }[]
  channels: { channel: string; action: string; role: string; reason: string }[]
  horizon: string
  pages: string[]
}

const text = (maxLength: number, minLength = 1) => ({ type: "string", minLength, maxLength })
const object = (properties: Record<string, JsonSchema>): JsonSchema =>
  ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) })
const list = (items: JsonSchema, minItems: number, maxItems: number): JsonSchema => ({ type: "array", minItems, maxItems, items })

export const MARKET_SCHEMA = object({
  competitors: list(object({
    name: text(90), url: text(300), offer: text(180), price: { type: ["string", "null"], maxLength: 90 }, contrast: text(200),
  }), 0, 4),
  social: list(text(300), 0, 4),
  patterns: list(object({ fact: text(200), url: text(300) }), 0, 3),
})
export const BUYERS_SCHEMA = object({
  buyers: list(object({
    name: text(110), moment: text(260), question: text(200), alternatives: list(text(110), 1, 3),
    hesitation: text(230), answer: text(420),
    offerKeys: { ...list(text(24), 1, 8) }, priceIds: { ...list(text(24), 0, 6) },
  }), 1, 2),
  difference: text(520),
  questions: list(text(200), 0, 2),
})
export const SAMPLE_SCHEMA = object({
  ideas: list(object({ title: text(90), idea: text(280), anchor: text(110) }), 3, 4),
  chosen: { type: "integer", enum: [0, 1, 2, 3] },
  post: object({
    channel: { type: "string", enum: ["facebook", "instagram", "linkedin"] },
    format: { type: "string", enum: ["text", "image", "carousel"] },
    title: text(90), caption: text(1300, 120), frames: list(text(170), 0, 6), visual: text(360), why: text(260),
  }),
})
export const EDITOR_SCHEMA = object({
  buyers: list(object({
    name: text(110), moment: text(260), question: text(200), alternatives: list(text(110), 1, 3), hesitation: text(230), answer: text(420),
  }), 1, 2),
  difference: text(520),
  ideas: list(object({ title: text(90), idea: text(280) }), 3, 4),
  post: object({ title: text(90), caption: text(1300, 120), frames: list(text(170), 0, 6), visual: text(360), why: text(260) }),
  fixes: list(text(200), 0, 12),
})
export type StudyEdit = {
  buyers: Pick<StudyBuyerDraft, "name" | "moment" | "question" | "alternatives" | "hesitation" | "answer">[]
  difference: string; ideas: { title: string; idea: string }[]
  post: Pick<StudyPost, "title" | "caption" | "frames" | "visual" | "why">; fixes: string[]
}

// The owner paid with attention, not for a list of what we failed to learn.
const hedge = /უცნობია|უცნობი რჩება|დაუდგენელ|დაუზუსტებელ|ვერ დგინდება|არ დასტურდება|დასადასტურებელია|გადასამოწმებელია/u
export const hedged = (value: string) => hedge.test(value)
export const finished = (value: string) => /[.!?…:][“”"»)]*$/u.test(value.trim())

export function validateBuyers(value: StudyBuyers, input: { offerKeys: string[]; priceIds: string[] }): string[] {
  const errors: string[] = []
  const offers = new Set(input.offerKeys), prices = new Set(input.priceIds)
  for (const b of value.buyers) {
    if (b.offerKeys.some(k => !offers.has(k))) errors.push("Use only supplied offerKeys.")
    if (b.priceIds.some(k => !prices.has(k))) errors.push("Use only supplied priceIds.")
    for (const field of ["moment", "hesitation", "answer"] as const) if (!finished(b[field])) errors.push("Finish the sentence in " + field + ".")
  }
  if (new Set(value.buyers.map(b => b.name.trim())).size !== value.buyers.length) errors.push("Describe two different buyers.")
  if (!finished(value.difference)) errors.push("Finish the sentence in difference.")
  const visible = [value.difference, ...value.buyers.flatMap(b => [b.name, b.moment, b.question, ...b.alternatives, b.hesitation, b.answer])]
  if (visible.some(hedged)) errors.push("Leave out whatever is not known. Do not tell the owner that something is unknown or unconfirmed.")
  return [...new Set(errors)]
}

export function validateSample(value: StudySample, channels: readonly string[]): string[] {
  const { post, ideas, chosen } = value, errors: string[] = []
  if (!ideas[chosen]) errors.push("chosen must point to one of the returned ideas.")
  if (!channels.includes(post.channel)) errors.push("Use one of the supplied channels.")
  if (post.format === "carousel" ? post.frames.length < 3 : post.frames.length > 0) errors.push("Only a carousel has frames, and it needs 3–6 of them.")
  if (post.channel === "instagram" && post.format === "text") errors.push("Instagram needs an image or a carousel.")
  if (new Set(ideas.map(i => i.title.trim())).size !== ideas.length) errors.push("Return different ideas.")
  if (!finished(post.caption)) errors.push("Finish the caption.")
  return errors
}

const promise = /გარანტი|თანხ\S*\s+(?:სრულ\S*\s+)?დაბრუნებ|დაიბრუნ|guarantee|warranty|money[- ]back|refund/iu
const service = /უფასო\S*\s+(?:მიწოდ|მიტან|ტრანსპორტ)|(?:მიწოდ|მიტან)\S*[^\n]*₾|განვადებ|თვითგატან|free (?:delivery|shipping)|instal+ment/iu
/** What the site itself says about guarantees, refunds, delivery and payment, in its own words. */
export function siteConditions(texts: readonly string[]): string[] {
  const lines = [...new Set(texts.flatMap(t => t.split("\n")).map(line => line.trim()).filter(line => line.length >= 20))]
  // A line with a term or an amount says more than a heading.
  const pick = (pattern: RegExp, limit: number) => lines.filter(line => pattern.test(line))
    .sort((a, b) => Number(/\d/u.test(b)) - Number(/\d/u.test(a))).slice(0, limit)
  return [...new Set([...pick(promise, 4), ...pick(service, 4)])].map(line => line.length > 360 ? line.slice(0, 360).replace(/\s+\S*$/u, "") + "…" : line)
}
// Remarks about our own reading of the site. The owner needs the finding, not the method.
const caveat = /ამონაწერ|არ იკითხება|არ არის მითითებულ|არ მიუთითებ|იმ დღის ფას|მიმდინარე შეთავაზებ|მოცემული (?:გვერდ|წყარო|მასალ)|\d{4} წლის \d{1,2} \p{L}+ს[^.!?]*(?:იყო|მითითებ|ღირ|ფას)/u
export function withoutCaveats(text: string): string {
  const kept = text.split(/(?<=[.!?…])\s+/u).map(sentence => !caveat.test(sentence) && !hedged(sentence) ? sentence :
    sentence.replace(/,?\s+(?:თუმცა|მაგრამ)\s[^.!?…]*/u, "")).filter(sentence => !caveat.test(sentence) && !hedged(sentence))
  return kept.join(" ") || text
}
export function adviseMarket(value: { competitors: Pick<StudyCompetitor, "contrast">[] }): string[] {
  return value.competitors.some(c => caveat.test(c.contrast) || hedged(c.contrast))
    ? ["A contrast talks about missing data. Compare only what both sides state, and choose another difference when this business is silent."] : []
}
export function adviseBuyers(value: StudyBuyers, conditions: readonly string[]): string[] {
  const told = [value.difference, ...value.buyers.map(b => b.answer)]
  return [
    ...(conditions.some(line => promise.test(line)) && !told.some(t => promise.test(t))
      ? ["The site makes a promise in conditions that no answer uses. Give it, with its exact term, to the buyer whose doubt it removes."] : []),
    ...(told.some(t => caveat.test(t)) ? ["Remove remarks about dates of prices, excerpts and what a page does not show. State the fact alone."] : []),
  ]
}
/** A post that names the brand almost always explains the service instead of telling a story. */
export function adviseSample({ post }: StudySample, brand: string, website: string): string[] {
  const label = host(website).split(".")[0] ?? "", text = [post.caption, ...post.frames].join("\n").toLowerCase()
  const named = (name: string) => name.length > 2 &&
    new RegExp("(?<![\\p{L}\\p{N}])" + name.toLowerCase().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + "(?![a-z0-9])", "u").test(text)
  return [
    ...(named(brand.trim()) || named(label) ? ["The caption names the brand and advertises it. Write the same scene as a story: what happens to the person, without the brand's name, how the service works or what the reader gets."] : []),
    ...(/გამოგონილ/u.test(text) ? ["Do not announce inside the caption that the scene is invented. Leave that remark out and keep the scene obviously everyday."] : []),
    ...(/წარმოიდგინე/u.test(text) ? ["Begin inside the event instead of asking the reader to imagine it."] : []),
  ]
}

const labelled = (edited: string, draft: string) => /გამოგონილ/u.test(edited) && !/გამოგონილ/u.test(draft)
export function applyEdit(buyers: StudyBuyers, sample: StudySample, edit: StudyEdit): { buyers: StudyBuyers; sample: StudySample } | null {
  // An editor may not drop a buyer, an idea or a slide. In that case the draft stands.
  if (edit.buyers.length !== buyers.buyers.length || edit.ideas.length !== sample.ideas.length ||
      edit.post.frames.length !== sample.post.frames.length || !finished(edit.post.caption)) return null
  return {
    buyers: { ...buyers, difference: edit.difference, buyers: buyers.buyers.map((b, i) => ({ ...b, ...edit.buyers[i]! })) },
    // A fact checker tends to label the scene as invented. That remark kills the story, so the writer's version stays.
    sample: { ...sample, ideas: sample.ideas.map((idea, i) => labelled(edit.ideas[i]!.idea, idea.idea) ? idea : { ...idea, ...edit.ideas[i]! }),
      post: labelled(edit.post.caption, sample.post.caption) ? sample.post : { ...sample.post, ...edit.post } },
  }
}

const host = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, "") } catch { return "" } }
type MarketDraft = Omit<StudyMarket, "patterns" | "searchedAt"> & { patterns: { fact: string; url: string }[] }

/** A company, a price or a habit counts only when the search itself visited its site. */
export function groundMarket(value: MarketDraft, visited: readonly string[], own: string): MarketDraft {
  const seen = new Set(visited.map(host).filter(Boolean)), self = host(own)
  const known = (url: string) => /^https?:\/\//i.test(url) && seen.has(host(url))
  const names = new Set<string>()
  return {
    competitors: value.competitors.filter(c => {
      const name = c.name.trim().toLowerCase()
      if (!known(c.url) || host(c.url) === self || names.has(name)) return false
      names.add(name)
      return true
    }),
    social: value.social.filter(url => /(^|\.)(facebook|instagram|linkedin)\.com$/.test(host(url)) && known(url)),
    patterns: value.patterns.filter(p => known(p.url)),
  }
}
