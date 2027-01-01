import assert from "node:assert/strict"
import test from "node:test"
import { individualMember } from "../src/application/team/member"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { studyNetwork } from "../src/blueprints/social/strategy/channel-study"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"

const member = (step: string, version: string, input: unknown = {}) => individualMember({ step, version, input })

test("the responsible editor coordinates planning, revisions and rechecks under one identity", () => {
  const cases = [
    ["idea_shortlist", "idea-shortlist-v3", "strategy"],
    ["idea_shortlist", "idea-shortlist-f1-v2", "strategy"],
    ["brand_strategist", "brand-consultation-v1", "brand"],
    ["growth_strategist", "growth-choice-v3", "growth"],
    ["social_strategy", "strategic-director-inquiry-v2", "strategy"],
    ["social_strategy", "social-strategy-v8", "strategy"],
    ["social_strategy", "strategic-director-v7", "strategy"],
    ["social_strategy", "strategic-director-revision-v7", "strategy"],
    ["social_strategy", "strategic-director-fresh-v6", "strategy"],
    ["strategic_director_dialogue", "strategic-director-dialogue-v3", "strategy"],
    ["shared_assistant", "shared-assistant-v1", "assistant"],
    ["material_review", "material-review-v2", "materials"],
    ["understanding", "business-understanding-v7", "materials"],
    ["understanding", "business-understanding-v8", "materials"],
    ["understanding", "business-understanding-v9", "materials"],
    ["understanding", "business-understanding-v6", "business"],
    ["market_inquiry", "market-inquiry-v1", "market"],
    ["social_strategy", "strategic-director-inquiry-v1", "strategy"],
    ["market_review", "paid-markets-v1", "market"],
    ["market_review", "paid-markets-v2", "market"],
    ["market_review", "paid-markets-v3", "market"],
    ["market_review", "paid-markets-v4", "market"],
    ["market_review", "paid-markets-v5", "market"],
    ["study_market", "study-market-v6", "market"],
    ["study_market", "study-market-v7", "market"],
    ["buyer_decision", "buyer-decision-v1", "buyer"],
    ["buyer_decision", "buyer-decision-v2", "buyer"],
    ["buyer_decision", "buyer-coverage-v3", "buyer"],
    ["buyer_decision", "buyer-coverage-v4", "buyer"],
    ["buyer_decision", "buyer-coverage-v5", "buyer"],
    ["buyer_decision", "buyer-decision-v3", "buyer"],
    ["brand_strategist", "brand-choice-v1", "brand"],
    ["brand_strategist", "brand-choice-v2", "brand"],
    ["brand_strategist", "brand-choice-v3", "brand"],
    ["brand_strategist", "brand-choice-v4", "brand"],
    ["idea_shortlist", "idea-shortlist-v2", "brand"],
    ["idea_shortlist", "idea-shortlist-f1-v1", "brand"],
    ["independent_strategist", "independent-choice-v1", "independent"],
    ["growth_strategist", "growth-choice-v2", "growth"],
    ["presentation", "director-presentation-v2", "strategy"],
    ["presentation", "director-presentation-v3", "strategy"],
    ["presentation", "director-presentation-v4", "strategy"],
    ["strategic_director_dialogue", "strategic-director-dialogue-v2", "strategy"],
    ["social_strategy", "strategic-director-fresh-v1", "strategy"],
    ["social_strategy", "strategic-director-fresh-v2", "strategy"],
    ["social_strategy", "strategic-director-fresh-v3", "strategy"],
    ["social_strategy", "strategic-director-fresh-v4", "strategy"],
    ["social_strategy", "strategic-director-fresh-v5", "strategy"],
    ["social_strategy", "strategic-director-v2", "strategy"],
    ["social_strategy", "strategic-director-v3", "strategy"],
    ["social_strategy", "strategic-director-v4", "strategy"],
    ["social_strategy", "strategic-director-v5", "strategy"],
    ["social_strategy", "strategic-director-v6", "strategy"],
    ["social_strategy", "strategic-director-revision-v2", "strategy"],
    ["social_strategy", "strategic-director-revision-v3", "strategy"],
    ["social_strategy", "strategic-director-revision-v4", "strategy"],
    ["social_strategy", "strategic-director-revision-v5", "strategy"],
    ["social_strategy", "strategic-director-revision-v6", "strategy"],
    ["weekly_strategy", "legacy-director-v11", "strategy"],
    ["weekly_strategy", "director-week-replan-v1", "strategy"],
    ["weekly_strategy", "director-week-rollover-v1", "strategy"],
    ["weekly_editor_brief", "editor-brief-v5", "editor"],
    ["weekly_editor_coordinate", "coordination-v5", "editor"],
    ["weekly_editor_confirm", "editor-confirm-v5", "editor"],
    ["weekly_editor_dialogue", "weekly-editor-material-v1", "editor"],
    ["weekly_editor_dialogue", "weekly-editor-dialogue-v1", "editor"],
    ["weekly_editor_dialogue", "weekly-editor-question-v1", "editor"],
    ["weekly_editor_followup", "owner-explanation-v3-recheck-v1", "editor"],
    ["outline_facts", "weekly-editor-facts-v3", "editor"],
    ["outline_facts", "weekly-final-questions-v1", "editor"],
    ["creative_director", "director-pool-v6", "creative"],
    ["creative_director", "team-pair-director-v1", "creative"],
    ["creative_director", "team-director-v1", "creative"],
    ["creative_director", "team-finish-curious-v1", "creative"],
    ["creative_director", "team-repair-bold-v1", "creative"],
    ["creative_exploration", "creative-exploration-v4", "creative"],
    ["creative_exploration", "creative-situation-v1", "creative"],
    ["director_discussion", "peer-v6", "creative"],
    ["weekly_editor_check", "weekly-editor-check-v1", "editor"],
    ["weekly_editor_check", "weekly-illustration-check-v1", "editor"],
    ["post_review", "directed-review-v5", "editor"],
    ["post_review", "directed-review-v5-recheck-v1", "editor"],
  ] as const
  for (const [step, version, expected] of cases) {
    assert.equal(member(step, version, { memberId: "sound", role: "director" }), expected, version)
    assert.equal(member(step, version + "-future"), undefined)
    assert.equal(member("other_" + step, version), undefined)
    for (const [other] of cases) if (other !== step) assert.equal(member(other, version), undefined)
  }
})

test("research is assigned by the actual channel call even with no connected account", async () => {
  const calls: BrandModelCall[] = []
  const basis = { sessionId: "study", revision: 1, confirmedAt: "2026-09-06T10:00:00Z",
    payload: emptyDiscovery({ website: "", notes: "", language: "ka" }) }
  const capture = async <T,>(call: BrandModelCall) => {
    calls.push(call)
    return {} as T
  }
  const channels = ["facebook", "instagram", "linkedin"] as const
  for (const channel of channels) await studyNetwork(capture, basis, channel, [])
  assert.deepEqual(calls.map(individualMember), channels)
})

test("each channel owns its plan, revisions and repairs through the specific assignment field", () => {
  for (const channel of ["facebook", "instagram", "linkedin"]) {
    const input = { channel, role: "director", suggestedMember: "creative" }
    for (const stage of ["first", "reply"])
      assert.equal(member(`channel_${channel}_${stage}`, "channel-author-v6", input), channel)
    assert.equal(member("post_schedule", "directed-schedule-v6", { channelContext: input }), channel)
    assert.equal(member("channel_repair", "channel-repair-v1", { commission: input }), channel)
    for (const version of ["directed-writer-v5", "directed-writer-v5-recheck-v1", "founder-post-writer-v11", "founder-post-writer-v11-recheck-v1",
      "editor-channel-revision-v1", "editor-channel-illustration-v1"])
      assert.equal(member("post_writer_p123", version, { task: { channels: [channel] }, channel: "facebook" }), channel)
  }
})

test("joint work, anonymous roles and shared step names never select a colleague", () => {
  const input = { channel: "instagram", role: "writer", member: "writer", task: { channels: ["instagram"] } }
  for (const [step, version] of [
    ["creative_director", "reel-filmmaker-v3"], ["video_script_p1", "video-team-v4"],
    ["video_script_p1", "video-team-v4-recheck-v1"], ["post_writer_p1", "editor-channel-cut-v1"],
    ["creative_exploration", "team-observer-v1"], ["concept_check", "team-check-v6"],
    ["weekly_strategy", "audience-link-v1"], ["social_strategy", "study-strategy-v3"],
    ["outline_facts", "weekly-questions-v1"], ["material_review", "weekly-photos-v1"],
    ["channel_facebook_reply", "channel-author-v6"], ["channel_research_linkedin", "channel-research-v2"],
    ["channel_research_instagram", "channel-author-v6"], ["channel_instagram_first", "channel-research-v2"],
    ["channel_repair", "channel-repair-v1"], ["post_schedule", "directed-schedule-v6"],
    ["constructor", "toString"], ["__proto__", "brand-choice-v1"],
  ] as const) assert.equal(member(step, version, input), undefined, version)
  for (const key of ["p0", "p01", "1", "p1_extra", "p1\n"])
    assert.equal(member("post_writer_" + key, "directed-writer-v5", input), undefined)
  for (const channels of [null, "facebook", [], ["linkedin", "facebook"], ["facebook", "facebook"], ["sound"], [{ channel: "linkedin" }]])
    assert.equal(member("post_writer_p1", "directed-writer-v5", { ...input, task: { channels } }), undefined)
  for (const bad of [null, 12, [], {}, Object.create(input)])
    assert.equal(member("post_writer_p1", "directed-writer-v5", bad), undefined)
})
