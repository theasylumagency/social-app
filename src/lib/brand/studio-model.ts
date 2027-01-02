import type { PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import type { ChannelReport, Network } from "../../blueprints/social/strategy/channel-study"
import type { PresentationDocument } from "../../blueprints/social/brand-discovery/presentation"
import type { DecisionGuide, ExperienceHypothesis } from "../../blueprints/social/brand-discovery/model"
import type { BrandMemory } from "../../blueprints/social/strategy/model"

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

export type StudioPreview = {
  offers: { name: string; offer: string; price: string | null; source: string; capturedAt?: string }[]
  question?: string
}

export type GuideExcerpt = Pick<DecisionGuide, "category" | "decision" | "criteria" | "verify" | "limits">
export type ExperienceExcerpt = Pick<ExperienceHypothesis, "person" | "situation" | "before" | "during" | "after" | "alternative">

export type StrategyExcerpt = {
  brandMemory?: BrandMemory
  objective: string
  rationale: string
  advice?: { spend:string; reviewWhen:string; revisionSummary?:string }
  brief?: {goal:string;audience:string;byChannel:{channel:string;audience:string}[]}
}

export type StudioSnapshot = {
  editor?:import("./weekly-editor").EditorDesk
  canReplan?:true
  canStartFresh?:true
  earlierCycle?: {
    week:string
    document?:PresentationDocument
    strategy:StrategyExcerpt
    weeklyGoal:string
    order?:import("./studio-previous").PreviousOrder
  }
  previousOrder?:import("./studio-previous").PreviousOrder
  week: string
  token: string
  intake?: { active: Network[]; previous: boolean; changed: boolean; names?: Partial<Record<Network,string>> }
  previousResearch?: { revision: number; active: Network[]; reports: ChannelReport[]; document?: PresentationDocument }
  undo?: "study"|"strategy"|"plan"|"outline"|"copy"
  archive?: {revision:number;document:import("../../blueprints/social/brand-discovery/presentation").PresentationDocument}[]
  channelStudy?: import("../../blueprints/social/strategy/channel-study").ChannelStudy | null
  study: null | {
    decisionGuides?: GuideExcerpt[]
    experience?: ExperienceExcerpt[]
    presentation?:import("../../blueprints/social/brand-discovery/presentation").PresentationDocument
    ownerResponses?:{question:string;answer:string}[]
    stage?:string
    progress?:{attempts:number;elapsed:number;sources:number;comparisons:number;audiences:number;preview?:StudioPreview}
    id: string; revision: number; status: string; summary: string; questions: string[]; prices: number; goals: {id: string; title: string}[]; error: string | null }
  strategy: null | StrategyExcerpt & {
    id: string; revision: number; status: string; error: string | null
    canTalk?: boolean
    conversation?: Omit<import("../../blueprints/social/strategy/director-dialogue").DirectorTurn, "askedAt">[]
    clarification?: { statement:string; receivedAt:string; previous:StrategyExcerpt & {revision:number} }
  }
  plan: null | { id: string; version: number; status: string; objective: string; directions: string[]; error: string | null }
  posts: null | { presentation?:import("./outline-document").OutlineDocument; progress?:import("./outline-document").WorkProgress; approved?:boolean;decisions?:string[];held?: HeldDrafts; status: string; error: string | null; items: {title:string; channel:string; date:string; copy:string; visual:string; postKey?:string; format?:string; caption?:string;frames?:{heading:string;body:string}[];script?:string;onScreenText?:string[];soundPlan?:string[];visualPreview?:string;scenes?:string[]}[]; tasks:string[]; notes:string[] }
}
