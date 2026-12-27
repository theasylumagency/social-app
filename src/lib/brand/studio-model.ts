import type { PostSchedule, PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import type { WeeklyEditorialDecision } from "../../blueprints/social/weekly-planning/channel-plan"
import { isSocialChannel } from "../../core/domain/operating-policy"

/** Explicit owner-facing fields only, including for older JSON snapshots. */
export function cabinetEditorialDecision(value: WeeklyEditorialDecision | null | undefined, week?: string, outline?: PostSchedule | null): WeeklyEditorialDecision | undefined {
  if (!value?.commercial || !value.promotion) return
  const { audience, reach, commercial, promotion } = value
  if (![audience, reach, commercial.offerOrReason, commercial.nextStepOrReview, promotion.rationale, promotion.timingAndReview]
    .every(field => typeof field === "string" && field.trim()) ||
    (commercial.channel !== null && !isSocialChannel(commercial.channel)) ||
    (promotion.channel !== null && !isSocialChannel(promotion.channel)) ||
    !Number.isFinite(promotion.budgetGel) || promotion.budgetGel < 0 ||
    (promotion.channel === null) !== (promotion.budgetGel === 0)) return
  // Link recommendations to the executable calendar at read time. Never infer
  // permission, spend, or delivery from either the draft or its proposed date.
  function reference(paid: boolean) {
    const channel = paid ? promotion.channel : commercial.channel
    if (!week || !outline || !channel) return ""
    const matches = outline.posts.filter(post => post.channels.some(c => c.channel === channel)
      && (paid ? post.consideration?.boost?.decision === "test" : post.consideration?.purchaseStep?.trim()))
    if (!matches.length) return paid ? "გასავრცელებელი პოსტი საბოლოო გეგმაში ჯერ არ არის. " : "შეთავაზების პოსტი საბოლოო გეგმაში ჯერ არ არის. "
    return matches.map(post => {
      const d = new Date(week+"T12:00:00Z")
      d.setUTCDate(d.getUTCDate()+post.dayOffset)
      const date = d.toLocaleDateString("ka-GE", {day:"numeric", month:"long", timeZone:"Asia/Tbilisi"})
      return date + " · „" + post.title + "“"
    }).join(" / ") + (paid ? ". რეკლამა მხოლოდ პოსტის გამოქვეყნების შემდეგ შეიძლება დაიწყოს. " : ". ")
  }
  return {
    audience, reach,
    commercial: { channel: commercial.channel, offerOrReason: reference(false) + commercial.offerOrReason, nextStepOrReview: commercial.nextStepOrReview },
    promotion: { channel: promotion.channel, budgetGel: promotion.budgetGel, rationale: promotion.rationale, timingAndReview: reference(true) + promotion.timingAndReview },
  }
}

type HeldDrafts = { items: {channel:string; reason:"neither" | "correction"}[]; canRetry:boolean }

/** Keep private concepts, raw findings, allocation and slot IDs on the server. */
export function heldDrafts(batch: PostsBatch | null | undefined, eligible: boolean): HeldDrafts | undefined {
  if (batch?.status !== "ready" || batch.step !== "ready" || batch.payload.outlineOnly ||
    batch.payload.creative?.mode !== "directed" || !batch.payload.heldConcepts?.length) return
  const { heldConcepts, review, outline, copies } = batch.payload
  return {
    items: heldConcepts.map(({channel, reason}) => ({channel, reason})),
    canRetry: eligible && !batch.approvedAt && !!review && !review.issues.some(i => i.severity === "blocking")
      && !!outline && outline.posts.every((_, i) => !!copies["p" + (i + 1)]),
  }
}

export type StudioSnapshot = {
  week: string
  token: string
  study: null | { id: string; revision: number; status: string; summary: string; questions: string[]; prices: number; goals: {id: string; title: string}[]; error: string | null }
  strategy: null | { id: string; revision: number; status: string; objective: string; rationale: string; error: string | null }
  plan: null | { id: string; version: number; status: string; objective: string; directions: string[]; error: string | null }
  posts: null | { editorial?: WeeklyEditorialDecision; held?: HeldDrafts; status: string; error: string | null; items: {title:string; channel:string; date:string; copy:string; visual:string}[]; tasks:string[]; notes:string[] }
}
