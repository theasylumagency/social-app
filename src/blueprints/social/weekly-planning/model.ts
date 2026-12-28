import type { AccountModes } from "../strategy/small-account"
import type { BrandDossier } from "../brand-discovery/model"
import type { WeeklyPlan } from "../weekly-plan"
import type { WeeklyObjectiveProposal } from "./weekly-objective-contract"
import type { WeeklyAudienceFocusProposal } from "./weekly-audience-focus-contract"
import type { ContentDirectionProposal } from "./content-direction-contract"
import type { ContentAudienceDirectionProposal } from "./content-audience-direction-contract"
import type { ExperimentDecisionStructuredProposal } from "./experiment-decision-contract"
import type { PostsBatch, PostAsset, PostCadence, PostsPayload } from "./posts"
import type { SocialStrategy, WeekEvidence } from "../strategy/model"
import type { ChannelOperatingPolicy, OperatingRule } from "../../../core/domain/operating-policy"

export const PLANNING_STEPS = ["objective", "focus", "directions", "adaptation", "experiment", "review", "ready"] as const
export type PlanningStep = typeof PLANNING_STEPS[number]
export type PlanningReview = {
  brandGoalKeys: string[]
  progressSignals: string[]
  checks: { brandSpecificity: string; focusCoherence: string; voiceCompatibility: string; evidenceDiscipline: string; priorityResponse: string }
  concerns: { severity: "blocking" | "advisory"; message: string; directionKeys: string[] }[]
}
export type PlanOutline = {
  week: string; objective: string; directions: string[]; experiment: string | null
  // Optional for existing snapshots. Editorial history is intention, never brand knowledge or results.
  status?: "ready" | "approved"
  directionDetails?: { direction: string; purpose: string; rationale: string }[]
  posts?: { title: string; job: string; takeaway: string; points: string[] }[]
}
export type PlanningPayload = {
  creativeOpening?: import("./creative-opening").CreativeOpening
  creativeChoices?: import("./creative-opening").EditorialChoice[]
  production?: import("./production").ProductionCapabilities
  socialStrategy?: SocialStrategy
  evidence?: WeekEvidence[]
  accountModes?: AccountModes
  priorCopy?: string[]
  founderPosts?: boolean
  manualPostDrafts?: boolean
  cadence?: PostCadence
  operatingRules?: OperatingRule[]
  channelPolicies?: ChannelOperatingPolicy[]
  basis: BrandDossier
  priority: string
  revisionNote: string
  previousVersion: PlanOutline | null
  priorWeeks: PlanOutline[]
  plannedOn: string
  objective: WeeklyObjectiveProposal | null
  focus: WeeklyAudienceFocusProposal | null
  directions: ContentDirectionProposal[]
  adaptation: ContentAudienceDirectionProposal[]
  experiment: ExperimentDecisionStructuredProposal | null
  review: PlanningReview | null
  plan: WeeklyPlan | null
}
export type PlanningRun = {
  id: string
  ownerId: string
  brandId: string
  week: string
  version: number
  status: "queued" | "running" | "ready" | "failed" | "approved" | "changesRequested" | "superseded"
  step: PlanningStep
  payload: PlanningPayload
  error: string | null
  leaseUntil: string | null
  createdAt: string
  updatedAt: string
}
export type PreparationItem = import("../ideas/preparation").PreparationTask & { revision: string; answer: string | null; needsMedia: boolean }
export type PlanningView = { motion?: import("../../../application/weekly-video").VideoOverview; preparation?: PreparationItem[]; run: PlanningRun | null; approved: PlanningRun | null; history: { id: string; version: number; status: PlanningRun["status"]; updatedAt: string; objective: string | null }[]; basis: BrandDossier | null; stale: boolean; posts?: PostsBatch | null; assets?: PostAsset[]; approvedPosts?: PostsBatch | null; approvedAssets?: PostAsset[] }

export function summarizePlan(plan: WeeklyPlan, posts?: PostsPayload, status?: PlanOutline["status"]): PlanOutline {
  return { week: plan.startsOn, objective: plan.objective.objective, directions: plan.contentDirections.map((d) => d.direction), experiment: plan.experimentDecision.experiment?.hypothesis ?? null,
    ...(status ? { status } : {}),
    directionDetails: plan.contentDirections.map(({ direction, purpose, rationale }) => ({ direction, purpose, rationale })),
    posts: posts?.outline?.posts.map((p) => ({ title: p.title, job: p.brief.job, takeaway: p.brief.takeaway, points: p.brief.points })) ?? [],
  }
}
