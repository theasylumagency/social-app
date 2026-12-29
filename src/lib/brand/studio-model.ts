import type { PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import type { Network } from "../../blueprints/social/strategy/channel-study"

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
  intake?: { active: Network[]; previous: boolean; changed: boolean }
  undo?: "study"|"strategy"|"plan"|"outline"|"copy"
  archive?: {revision:number;document:import("../../blueprints/social/brand-discovery/presentation").PresentationDocument}[]
  channelStudy?: import("../../blueprints/social/strategy/channel-study").ChannelStudy | null
  study: null | {
    presentation?:import("../../blueprints/social/brand-discovery/presentation").PresentationDocument
    ownerResponses?:{question:string;answer:string}[]
    stage?:string
    progress?:{attempts:number;elapsed:number;sources:number;comparisons:number;audiences:number}
    id: string; revision: number; status: string; summary: string; questions: string[]; prices: number; goals: {id: string; title: string}[]; error: string | null }
  strategy: null | { advice?:{spend:string;reviewWhen:string}; brief?: {goal:string;audience:string;byChannel:{channel:string;audience:string}[]}; id: string; revision: number; status: string; objective: string; rationale: string; error: string | null }
  plan: null | { id: string; version: number; status: string; objective: string; directions: string[]; error: string | null }
  posts: null | { approved?:boolean;decisions?:string[];held?: HeldDrafts; status: string; error: string | null; items: {title:string; channel:string; date:string; copy:string; visual:string}[]; tasks:string[]; notes:string[] }
}
