import { regularFeedPilot, regularFeedBrief, regularFeedPrinciples } from "../../blueprints/social/regular-feed"
import { commercialProjection } from "../../blueprints/social/brand-discovery/commercial"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import { creativeSituations, type CreativeExploration } from "../../blueprints/social/creative/model"
import { buildIdeaBank, retrieveIdeas, usableIdeas, IDEA_REVIEW_SCHEMA, IDEA_REVIEW_PROMPT, validateIdeaReviews, type BankIdea, type IdeaQueue, type IdeaReviews, type ClaimEvidence } from "../../blueprints/social/ideas"
import { planningCandidates } from "../../blueprints/social/ideas/preparation"
import { editorialWeek, reviewCalendarPost } from "../../blueprints/social/calendar/editorial"
import { currentMourningDeclarations } from "../../blueprints/social/calendar/declarations.server"
import type { PostsPayload, PostsReview } from "../../blueprints/social/weekly-planning/posts"

export const CALENDAR_INSTRUCTIONS = `Calendar entries are opportunities, not assignments. Independently consider what each occasion means to this audience and brand. A shared experience, timing or relationship can make a connection without a product pitch. Use a fitting idea, an ordinary post or a pause at your discretion. Mention an occasion only when it fits both the audience and the brand. A greeting is optional and allowed only when ifRelevant is congratulate. Assess simultaneous occasions separately. Never infer the audience’s religion or assume national relevance from an empty region list. Community commemorations are optional context only for a specifically relevant audience or region. The client decides whether to proceed. An international observance alone never restricts publication. Only public mourning imposes a date-wide review. On noDiscounts days, avoid any discount in captions, speech, media or overlays, including unrelated promotions. No acknowledgement overrides this prohibition. An indicative month is not an event date.`
export function planningDays(week: string) {
  return editorialWeek(week, [], currentMourningDeclarations()).map(d => ({
    date: d.date, sensitive: d.sensitive, noDiscounts: d.noDiscounts,
    // Empty proposals carry a review fallback. It is not a recommendation for the authors.
    events: d.events.map(e => ({ id: e.id, title: e.title, tone: e.tone, category: e.category,
      regions: e.regions, scope: e.scope, commercialFit: e.commercialFit,
      ifRelevant: e.whenBrandAndAudienceFit, doNot: e.doNot })),
  }))
}
export type { IdeaQueue } from "../../blueprints/social/ideas"
export type ReviewContext = { brandId: string; week: string; at: string; strategy: unknown; evidence?: ClaimEvidence[]; clientApprovalRequired?: boolean }
export function startIdeaQueue(creative: CreativeExploration, ctx: ReviewContext, history: BankIdea[] = [], usedIds: string[] = []): IdeaQueue {
  const signals = [
    ...planningDays(ctx.week).flatMap(d => d.events.flatMap(e => [e.id, e.title])),
    ...(creative.input.offers ?? []).map(o => o.name), ...creative.input.audiences.map(a => a.name),
    ...(creative.input.audienceHypotheses ?? []).map(a => a.name),
    ...(creative.input.assortment?.categories ?? []),
  ]
  const unique = [...new Map(history.filter(row=>row.brandId===ctx.brandId).map(row=>[row.id,row])).values()]
  const eligible = retrieveIdeas(unique, { brandId: ctx.brandId, at: ctx.at, signals, usedIds })
    .sort((a,b) => (a.revisitOn ?? a.origin.at).localeCompare(b.revisitOn ?? b.origin.at))
  // The recall budget does not limit new ideas. Never contaminate independent exploration with past material.
  const recalled = eligible.slice(0, 4).map((prior,i) => ({ key: "r" + (i+1), coreThought: prior.raw, prior }))
  const transform = recalled.filter(r=>r.prior.recall==="transform").map(r=>({...r.prior,key:r.key}))
  const recheck = recalled.filter(r=>r.prior.recall==="review")
  return { pending: [...creative.directions.map(({key,coreThought}) => ({key,coreThought})), ...recheck], reviewed: [], transform, adapted: false }
}
const ADAPT_SCHEMA = {type:"object",additionalProperties:false,required:["versions"],properties:{versions:{type:"array",items:{
  type:"object",additionalProperties:false,required:["key","idea"],properties:{key:{type:"string"},idea:{type:["string","null"]}},
}}}}
export function adaptationCandidates(rows: BankIdea[]) {
  return rows.filter(row => row.strategy.priority === "use" && row.verdict.state !== "approved" &&
    row.verdict.state !== "in_review" && row.verdict.suggestedOps.length > 0).slice(0, 3)
}
/** One independent review or one adaptation per durable checkpoint. No self-approval. */
export async function advanceIdeaQueue(queue: IdeaQueue, creative: CreativeExploration, ctx: ReviewContext, reason: BrandReasoner) {
  const situations = creativeSituations(creative.input)
  const indices = new Map(creative.directions.map(d => [creative.id + "/" + d.key, d.situationIndex]))
  const hypothesis = (id: string) => {
    const i = indices.get(id)
    return i === undefined ? {} : { buyerHypothesis: situations[i] }
  }
  const context = { week:ctx.week, business:creative.input.business, audiences:creative.input.audiences,
    ...commercialProjection(creative.input),
    strategy:ctx.strategy, editorialDays:planningDays(ctx.week), evidence:ctx.evidence ?? [],
    clientApprovalRequired:ctx.clientApprovalRequired === true }
  if (queue.pending.length) {
    const chunk = queue.pending.slice(0, 6)
    const keys = chunk.map(d => d.key)
    const {reviews} = await reason<IdeaReviews>({step:"idea_review", version:"idea-review-v4", prompt:IDEA_REVIEW_PROMPT + (regularFeedPilot ? "\n" + regularFeedPrinciples : "") + "\n" + CALENDAR_INSTRUCTIONS,
      input:{...context, directions:chunk.map(({key,coreThought,prior})=>({
        key, coreThought, ...hypothesis(prior?.id ?? creative.id + "/" + key),
      }))}, schema:IDEA_REVIEW_SCHEMA,
      validate:value=>validateIdeaReviews(value,keys)})
    const rows = buildIdeaBank({...ctx, explorationId:creative.id, directions:chunk, reviews})
    queue.reviewed.push(...rows)
    queue.pending.splice(0,chunk.length)
  } else if (!queue.adapted) {
    const candidates = [...(queue.transform ?? []), ...adaptationCandidates(queue.reviewed)]
    if (candidates.length) {
      const result = await reason<{versions:{key:string;idea:string|null}[]}>({
        step:"idea_adaptation",version:"idea-adaptation-v2",
        prompt:(regularFeedPilot ? regularFeedBrief + "\n" : "") + "As an editor, try to preserve each idea's most valuable part. Resolve the documented issues without making new promises. Change connected parts together if needed. Return each key once, with a revised idea or null if there is no worthwhile change. Each version will be independently reassessed. " + CALENDAR_INSTRUCTIONS,
        input:{...context,candidates:candidates.map(r=>({key:r.key,idea:r.raw,issues:r.verdict.findings,salvage:r.verdict.salvage,...hypothesis(r.id)}))},
        schema:ADAPT_SCHEMA,validate:value=>{
          const rows = (value as {versions:{key:string}[]}).versions
          return rows.length === candidates.length && candidates.every(c=>rows.some(r=>r.key===c.key))?[]:["Return the assigned keys exactly once"]
        }
      })
      for (const prior of candidates) {
        const revised=result.versions.find(v=>v.key===prior.key)?.idea?.trim()
        if (revised && revised!==prior.raw) queue.pending.push({key:"v"+prior.key,coreThought:revised,prior})
      }
    }
    queue.adapted = true
  }
  if (queue.pending.length) return false
  if (!queue.adapted && (queue.transform?.length || adaptationCandidates(queue.reviewed).length)) return false
  // Original fragments remain unchanged. Only independently reviewed alternatives are added here.
  for (const row of queue.reviewed) if (!creative.directions.some(d=>d.key===row.key)) {
    const index = row.parentId ? indices.get(row.parentId) : undefined
    creative.directions.push({key:row.key,coreThought:row.raw,platforms:[...creative.input.platforms],
      ...(index === undefined ? {} : { situationIndex: index })})
  }
  return true
}

export function usableExploration(payload: PostsPayload, at: string) {
  const creative = payload.creative
  if (!creative || !creative.mode) return creative
  if (!payload.ideaBank) return {...creative,directions:[]}
  const allowed = new Set(usableIdeas(payload.ideaBank,at).map(row=>row.key))
  return {...creative,directions:creative.directions.filter(d=>allowed.has(d.key))}
}

/** The working plan can carry unresolved work. This grants no release authority. */
export function planningExploration(payload: PostsPayload, at: string, brandId: string) {
  const creative = payload.creative
  const candidates = planningCandidates(payload, at, brandId)
  const keys = new Set(candidates.map(c => c.key))
  const available = creative?.mode
    ? { ...creative, directions: creative.directions.filter(d => keys.has(d.key)) }
    : creative
  return { available, candidates }
}

export function calendarIssues(week: string, payload: PostsPayload): PostsReview["issues"] {
  const declarations = currentMourningDeclarations()
  return (payload.outline?.posts ?? []).flatMap((post, i) => {
    const postKey = "p"+(i+1)
    const date = new Date(Date.parse(week)+post.dayOffset*86400000).toISOString().slice(0,10)
    const copy = payload.copies[postKey]
    const content = [post.visual.description,...post.visual.frames,...(copy?.variants ?? []).flatMap(v=>[
      v.caption,v.script,...v.onScreenText,...v.frames.flatMap(f=>[f.heading,f.body]),
    ])]
    const result = reviewCalendarPost({date,content,declarations})
    return result.reasons.map(message=>({postKey,severity:result.state==="blocked"?"blocking" as const:"advisory" as const,message:date+" · "+message}))
  })
}
