import type { FollowerLocations, LanguageEvidence, PublicLanguages } from "./language"
import type { BrandDossier } from "../brand-discovery/model"
import type { JsonSchema } from "../brand-discovery/schemas"

export const REVISION_REASONS = ["founderFeedback", "performanceEvidence", "businessPriority", "marketChange", "brandEvidence", "approachFailure"] as const
export type RevisionReason = typeof REVISION_REASONS[number]
export type SocialPresence = "active" | "infrequent" | "empty" | "notFound" | "unknown"
export type ReconSource = { publicLanguages?: PublicLanguages; channel: string; url: string | null; capturedAt: string; text: string; availability: "accessible" | "notFound" | "unknown" }
export type ChannelAudience = { channel: string; audience: string }
/** An association to test. It carries neither research findings nor claim permission. */
export type BrandMemory = {
  audience: string
  moment: string
  desiredFeeling: string
  reason: string
  voice: string
  test: string
  reconsiderIf: string
}
export type SocialStrategyProposal = {
  /** Missing on older recommendations. Null records a deliberate decision to defer. */
  brandMemory?: BrandMemory | null
  weeklyBrief?: { week: string; goal: string; audience: string; byChannel: ChannelAudience[] }
  objective: string; rationale: string; horizon: string
  reconnaissance: { channel: string; status: SocialPresence; observation: string; sourceUrl: string | null; excerpt: string | null }[]
  channels: { channel: string; action: "continue" | "activate" | "add" | "deprioritize" | "doNotUse"; role: string; reason: string; languageEvidence?: LanguageEvidence }[]
  plan: { audienceChange: string; barriers: string[]; proofNeeds: string[]; contentRoles: string[]; journey: string; commercialBridge: string; mustNotClaim: string[] }
  measurement: { level: "public" | "connected" | "downstream"; signal: string; interpretation: string }[]
}
export type WeekEvidence = {
  followerLocations?: FollowerLocations[]
  inquiries?: import("./small-account").InquiryCase[]
  channelReviews?: import("./small-account").ChannelReview[]
  week: string; reviewedAt: string; availability: "available" | "unavailable"
  observations: { level: "public" | "connected" | "downstream"; observation: string; source: string }[]
  execution: string[]; unknowns: string[]; businessContext: string
}
export type StrategyPayload = {
  conversation?: import("./director-dialogue").DirectorTurn[]
  channelStudy?: import("./channel-study").ChannelStudy
  council?: import("./council").StrategyCouncil
  basis: BrandDossier; sources: ReconSource[] | null; proposal: SocialStrategyProposal | null
  previousProposal: SocialStrategyProposal | null; reason: RevisionReason | null; comment: string
  approvedAt: string | null
}
export type SocialStrategy = {
  id: string; brandId: string; ownerId: string; revision: number
  status: "queued" | "running" | "proposed" | "approved" | "superseded" | "failed"
  payload: StrategyPayload; error: string | null; createdAt: string; updatedAt: string
}
export type StrategyView = { latest: SocialStrategy | null; active: SocialStrategy | null; legacy: boolean }
export function operatingChannels(proposal: SocialStrategyProposal | null | undefined): ("facebook" | "instagram" | "linkedin")[] {
  return (["facebook", "instagram", "linkedin"] as const).filter((channel) => proposal?.channels.some((c) => c.channel === channel && c.action !== "doNotUse"))
}
const text = { type: "string", minLength: 1, maxLength: 1200 }
const nullableText = { type: ["string", "null"], maxLength: 1200 }
const list = { type: "array", minItems: 1, maxItems: 8, items: text }
const object = (properties: Record<string, unknown>): JsonSchema => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) })
export const STRATEGY_SCHEMA = object({
  objective: text, rationale: { ...text, maxLength: 2200 }, horizon: text,
  reconnaissance: { type: "array", minItems: 2, maxItems: 8, items: object({ channel: text, status: { type: "string", enum: ["active", "infrequent", "empty", "notFound", "unknown"] }, observation: text, sourceUrl: nullableText, excerpt: nullableText }) },
  channels: { type: "array", minItems: 2, maxItems: 8, items: object({ channel: text, action: { type: "string", enum: ["continue", "activate", "add", "deprioritize", "doNotUse"] }, role: text, reason: text }) },
  plan: object({ audienceChange: text, barriers: list, proofNeeds: list, contentRoles: list, journey: text, commercialBridge: text, mustNotClaim: list }),
  measurement: { type: "array", minItems: 1, maxItems: 12, items: object({ level: { type: "string", enum: ["public", "connected", "downstream"] }, signal: text, interpretation: text }) },
})
/** The strategy can allocate work only to the exact account set studied. */
export function operatingStrategySchema(active: readonly string[]): JsonSchema {
  if (!active.length) throw Error("ერთი სოციალური გვერდი მაინც დააკავშირეთ.")
  const schema = structuredClone(STRATEGY_SCHEMA) as { properties: Record<string, { minItems:number; maxItems:number; items:{properties:Record<string, unknown>} }> }
  for (const key of ["reconnaissance", "channels"]) {
    const field = schema.properties[key]!
    field.minItems = field.maxItems = active.length
    field.items.properties.channel = { type:"string", enum:[...active] }
  }
  schema.properties.channels!.items.properties.action = { type:"string", enum:["continue","activate","deprioritize","doNotUse"] }
  return schema
}
export function assertStrategyRevision(active: SocialStrategy | null, reason: unknown, comment: unknown): asserts reason is RevisionReason {
  if (!REVISION_REASONS.includes(reason as RevisionReason) || typeof comment !== "string" || comment.trim().length < 10 || comment.length > 3000) throw Error("მიუთითეთ ცვლილების მიზეზი და 10–3000 სიმბოლოს განმარტება.")
  if (active && reason === "founderFeedback") throw Error("მოქმედი სტრატეგიის ცვლილებას ახალი მტკიცებულება ან ბიზნესკონტექსტი სჭირდება.")
}
export function validateStrategyProposal(p: SocialStrategyProposal, sources: ReconSource[], active?: readonly string[]) {
  const errors: string[] = []
  if (p.rationale.length >= 1200 && !/[.!?…]["“”»]?$/u.test(p.rationale.trim()))
    errors.push("Finish the clipped rationale in complete sentences. Keep your original recommendation.")
  const seen = new Set<string>()
  for (const r of p.reconnaissance) {
    if (seen.has(r.channel)) errors.push("Assess each channel once")
    seen.add(r.channel)
    const source = sources.find((s) => s.channel === r.channel)
    if (!source || source.availability === "unknown") {
      if (r.status !== "unknown" || r.excerpt !== null) errors.push("Missing or inaccessible input must remain unknown")
    } else if (source.availability === "notFound") {
      if (r.status !== "notFound") errors.push("Search absence is not evidence of nonexistence")
    } else if (r.status === "notFound") errors.push("An accessible account cannot be labeled not-found")
    else if (r.status !== "unknown" && (!r.excerpt || !source.text.includes(r.excerpt))) errors.push("Observed presence requires a verbatim public source excerpt")
    if (r.sourceUrl !== (source?.url ?? null)) errors.push("Use only the supplied channel source URL")
  }
  for (const channel of active ?? ["facebook", "instagram", ...(sources.some(s => s.channel === "linkedin") ? ["linkedin"] : [])]) {
    if (!seen.has(channel) || !p.channels.some((c) => c.channel === channel)) errors.push(`Assess and recommend ${channel}`)
  }
  if (active && (!active.length || [...p.channels,...p.reconnaissance].some(row => !active.includes(row.channel))))
    errors.push("Only assess connected networks in the strategy")
  if (new Set(p.channels.map((c) => c.channel)).size !== p.channels.length) errors.push("Recommend each channel once")
  // Private metrics can be future measurement criteria, never reconnaissance claims.
  if (p.reconnaissance.some((r) => /\b(reach|impressions|saves|attribution|demographics)\b\s*[:=]\s*\d/iu.test(r.observation))) errors.push("Public observations cannot assert private metrics")
  return errors
}
