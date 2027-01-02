import type { MemberId } from "./directory"

// A step may also run joint or anonymous prompts. Only these versions have
// one identified author. Rechecks use the version sent by team-recheck.ts.
// Historical authors and invited specialists have no permanent team card.
type AuthorId = MemberId | "business" | "brand"
const assignments: readonly [step: string, member: AuthorId, ...versions: string[]][] = [
  ["shared_assistant", "assistant", "shared-assistant-v1"],
  ["material_review", "materials", "material-review-v2"],
  ["understanding", "materials", "business-understanding-v7", "business-understanding-v8", "business-understanding-v9"],
  ["understanding", "business", "business-understanding-v6"],
  ["market_inquiry", "market", "market-inquiry-v1"],
  ["market_review", "market", "paid-markets-v1", "paid-markets-v2", "paid-markets-v3", "paid-markets-v4", "paid-markets-v5"],
  ["study_market", "market", "study-market-v6", "study-market-v7"],
  ["buyer_decision", "buyer", "buyer-decision-v1", "buyer-decision-v2", "buyer-decision-v3", "buyer-coverage-v3", "buyer-coverage-v4", "buyer-coverage-v5"],
  ["brand_strategist", "brand", "brand-choice-v1", "brand-choice-v2", "brand-choice-v3", "brand-choice-v4", "brand-consultation-v1"],
  ["idea_shortlist", "brand", "idea-shortlist-v2", "idea-shortlist-f1-v1"],
  ["idea_shortlist", "strategy", "idea-shortlist-v3", "idea-shortlist-f1-v2"],
  ["independent_strategist", "independent", "independent-choice-v1"],
  ["growth_strategist", "growth", "growth-choice-v2", "growth-choice-v3", "growth-choice-v4", "growth-posts-v1", "growth-audience-review-v1"],
  ["presentation", "strategy", "director-presentation-v2", "director-presentation-v3", "director-presentation-v4"],
  ["social_strategy", "strategy", "social-strategy-v8", "strategic-director-inquiry-v1", "strategic-director-inquiry-v2",
    "strategic-director-v7", "strategic-director-revision-v7", "strategic-director-fresh-v6",
    "strategic-director-v2", "strategic-director-v3", "strategic-director-v4", "strategic-director-v5", "strategic-director-v6",
    "strategic-director-revision-v2", "strategic-director-revision-v3", "strategic-director-revision-v4", "strategic-director-revision-v5", "strategic-director-revision-v6",
    "strategic-director-fresh-v1", "strategic-director-fresh-v2", "strategic-director-fresh-v3", "strategic-director-fresh-v4", "strategic-director-fresh-v5",
  ],
  ["strategic_director_dialogue", "strategy", "strategic-director-dialogue-v2", "strategic-director-dialogue-v3"],
  ["weekly_strategy", "strategy", "legacy-director-v11", "director-week-rollover-v1", "director-week-replan-v1"],
  ["weekly_editor_brief", "editor", "editor-brief-v5"],
  ["weekly_editor_coordinate", "editor", "coordination-v5"],
  ["weekly_editor_confirm", "editor", "editor-confirm-v5", "editor-confirm-v6"],
  ["weekly_editor_dialogue", "editor", "weekly-editor-dialogue-v1", "weekly-editor-material-v1", "weekly-editor-question-v1"],
  ["weekly_editor_followup", "editor", "owner-explanation-v3-recheck-v1"],
  ["weekly_editor_check", "editor", "weekly-editor-check-v1", "weekly-illustration-check-v1"],
  ["post_review", "editor", "directed-review-v5", "directed-review-v5-recheck-v1"],
  ["outline_facts", "editor", "weekly-editor-facts-v3", "weekly-final-questions-v1", "weekly-material-questions-v1"],
  ["creative_exploration", "creative", "creative-exploration-v4", "creative-situation-v1"],
  ["creative_director", "creative", "director-pool-v6", "team-pair-director-v1",
    ...["director", "finish", "repair"].flatMap(stage =>
      ["", "-bold", "-curious"].map(style => `team-${stage}${style}-v1`))],
  ["director_discussion", "creative", "peer-v6"],
]

const writers = new Set([
  "author-repair-v1", "author-repair-v1-recheck-v1",
  "directed-writer-v5", "directed-writer-v5-recheck-v1",
  "founder-post-writer-v11", "founder-post-writer-v11-recheck-v1",
  "editor-channel-revision-v1", "editor-channel-illustration-v1",
])

function field(value: unknown, key: string): unknown {
  if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, key))
    return (value as Record<string, unknown>)[key]
}

function channel(value: unknown) {
  if (value === "facebook" || value === "instagram" || value === "linkedin") return value
}

export function individualMember({ step, version, input }: { step: string; version: string; input: unknown }): AuthorId | undefined {
  // Only use the assigned channel. Ignore suggested roles, other channels
  // mentioned in the brief and the identities of prior contributors.
  if (version === "channel-research-v2" || version === "channel-author-v6") {
    const id = channel(field(input, "channel"))
    if (!id) return
    if (version === "channel-research-v2") return step === `channel_research_${id}` ? id : undefined
    return step === `channel_${id}_first` || step === `channel_${id}_reply` ? id : undefined
  }
  if (version === "author-week-v1") {
    const id = channel(field(input,"channel"))
    return id && ["read","sketches","page","describe","revision"].some(task=>step==="author_week_"+id+"_"+task) ? id : undefined
  }
  if (step === "post_schedule" && (version === "directed-schedule-v6" || version === "author-schedule-v1"))
    return channel(field(field(input, "channelContext"), "channel"))
  if (step === "channel_repair" && version === "channel-repair-v1")
    return channel(field(field(input, "commission"), "channel"))
  if (writers.has(version) && /^post_writer_p[1-9]\d*$/.test(step)) {
    const assigned = field(field(input, "task"), "channels")
    if (Array.isArray(assigned) && assigned.length === 1) return channel(assigned[0])
  }
  return assignments.find(([name, , ...versions]) => name === step && versions.includes(version))?.[1]
}
