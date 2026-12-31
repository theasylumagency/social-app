import { draftingRecall } from "../shared-reference"
import { canGenerateVideo, isVideoFormat } from "./production"
import { currentProposal } from "../strategy/language"
import { needsClientOriginal } from "./visual-source"
import { compactCommercial, compileBrandKnowledge } from "../brand-discovery/knowledge"
import { compileBrandVoice } from "../brand-voice"
import type { PlanningRun } from "./model"
import type { PostOutline, PostVariant } from "./posts"
import { COMMUNICATION_ELEMENTS, normalizeRuleScope, operatingRuleEnforcement, operatingRuleViolations, ruleApplies, type OperatingRuleDraft } from "../../../core/domain/operating-policy"

// The current weekly-post contract is organic and has no campaign identity. Campaign-scoped
// and advertising-scoped rules therefore stay out until a future workflow supplies those fields.
const organicContext = { contentType: "organic" as const, campaign: null }

export function applicablePostOperatingRules(rules: readonly OperatingRuleDraft[], channels: readonly { channel: "facebook" | "instagram" | "linkedin" }[]) {
  return rules.filter(rule => channels.some(({ channel }) => COMMUNICATION_ELEMENTS.some(communicationElement => ruleApplies(rule, { channel, ...organicContext, communicationElement }))))
}

/** Generated fields are mapped explicitly: caption, script, on-screen text, and frame text. */
export function validateVariantOperatingRules(variant: PostVariant, rules: readonly OperatingRuleDraft[]) {
  const fields = [
    ["caption", variant.caption],
    ["script", variant.script],
    ["on_screen_text", variant.onScreenText.join("\n")],
    ["frame_text", variant.frames.flatMap(frame => [frame.heading, frame.body]).join("\n")],
  ] as const
  return fields.flatMap(([communicationElement, text]) => operatingRuleViolations(text, rules.filter(rule => ruleApplies(rule, { channel: variant.channel, ...organicContext, communicationElement }))))
}

/** The approved post job is the relevance boundary; global goals are upstream planning input. */
export function compilePostGenerationContext(run: PlanningRun, post: PostOutline, sharedCommercial = false) {
  return { brandKnowledge:compileBrandKnowledge(run.payload.basis.payload), ...postJob(run,post,sharedCommercial) }
}

// Review batches share one knowledge snapshot for all of their jobs.
export function postJob(run: PlanningRun, post: PostOutline, sharedCommercial = true) {
  const p = run.payload
  const basis = p.basis.payload
  const u = basis.understanding!
  const envelope = basis.envelope!
  const direction = p.directions[Number(post.directionKey.slice(1)) - 1]
  if (!direction) throw Error("Unknown post direction")
  const adaptation = p.adaptation.find((a) => a.contentDirectionKey === post.directionKey)
  const focus = adaptation ?? p.focus
  if (!focus) throw Error("Post audience focus required")
  const audienceKeys = [focus.primaryAudienceKey, ...focus.secondaryAudienceKeys]
  const entries = basis.landscape!.entries.filter((e) => e.influence !== "none")
  const audiences = entries.flatMap((entry, i) => {
    if (!audienceKeys.includes(`a${i + 1}`)) return []
    const profile = basis.profiles.find((v) => v.audience.source === entry.source && v.audience.id === entry.audience.id)
    return [{
      name: entry.audience.name, influence: entry.influence,
      situation: entry.source === "operator" ? entry.audience.buyingSituation : entry.audience.description,
      // Communication goals and suggested content angles belong to planning, not every post.
      style: profile ? { toneAdjustments: profile.toneAdjustments, assumedKnowledge: profile.assumedKnowledge, explanationDepth: profile.explanationDepth, ctaStyle: profile.ctaStyle, avoid: profile.avoid } : null,
    }]
  })
  if (audiences.length !== new Set(audienceKeys).size) throw Error("Unknown post audience")
  // Preserve the growth strategist's actual channel assignment through writing,
  // revisions and review. Never hand one author a sibling channel's private brief.
  const week = p.socialStrategy?.payload.proposal?.weeklyBrief
  const assignedAudience = week && post.channels.length === 1
    ? week.byChannel?.find(entry => entry.channel === post.channels[0]!.channel)?.audience ?? week.audience
    : undefined
  return {
    ...draftingRecall(run),
    ...(assignedAudience ? {assignedAudience} : {}),
    contentLanguage: basis.input.language,
    task: { brief: post.brief, format: post.format, channels: post.channels.map((c) => c.channel), frameCount: post.visual.frames.length,
      copyFrameCount: post.format === "carousel" || post.format === "story" ? post.visual.frames.length : 0,
      framePlan: post.visual.frames,
      visualBrief: post.visual.description,
      ...(isVideoFormat(post.format) ? { video: canGenerateVideo(post, p.production, u)
        ? { mode: "illustrative", aspectRatio: "9:16", spokenLanguage: "ka" }
        : { mode: "supplied", aspectRatio: post.visual.aspectRatio } } : {}),
      visualSource: post.format === "text" ? "none" : needsClientOriginal(post, u) ? "client_original" : "illustrative" },
    internalGuidance: {
      languageEvidence: currentProposal(p.socialStrategy?.payload.proposal)?.channels.filter(c => post.channels.some(v => v.channel === c.channel))
        .flatMap(c => c.languageEvidence ? [{ channel: c.channel, ...c.languageEvidence }] : []) ?? [],
      ...(sharedCommercial ? {} : compactCommercial(basis)), business: { name: u.name, description: u.summary }, positioning: u.positioning, socialObjective: p.socialStrategy?.payload.proposal?.objective ?? null, weeklyObjective: p.objective?.objective ?? null, contentDirection: direction, audiences, adaptationBias: adaptation?.bias ?? null },
    voice: compileBrandVoice(u.voice, basis.sources),
    // These are boundaries/defaults, never additional communication jobs.
    communication: { toneRange: envelope.toneRange, terminologyRules: envelope.terminologyRules, ctaStyle: envelope.ctaStyle, salesPressure: envelope.salesPressure, inclusivityRules: envelope.inclusivityRules },
    operatingRules: applicablePostOperatingRules(p.operatingRules ?? [], post.channels).map(rule => ({ kind: rule.kind, effect: rule.effect, parameter: rule.parameter, directive: rule.directive, scope: normalizeRuleScope(rule.scope), enforcement: operatingRuleEnforcement(rule) })),
    constraints: [...u.constraints, ...envelope.avoid, ...post.brief.mustNotSay],
    // Discovery interpretations and style excerpts are not public-claim authorization.
    publicFacts: [], eligibleProof: [],
  }
}

export function compilePostEditorialContext(run: PlanningRun, post: PostOutline) {
  const { task, internalGuidance, assignedAudience, voice, communication, operatingRules, contentLanguage } = postJob(run, post)
  return { task, ...(assignedAudience ? {assignedAudience} : {}), voice, communication, operatingRules, contentLanguage, audience: internalGuidance.audiences, positioning: internalGuidance.positioning, contentDirection: internalGuidance.contentDirection }
}
