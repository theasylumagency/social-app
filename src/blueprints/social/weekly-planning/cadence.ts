import { cadenceTotal, countPostChannels, postRepairFeedback, type PostCadence, type PostOutline, type PostsPayload } from "./posts"
import { resizeChannelPlan } from "./channel-plan"

/** Keep existing communication jobs and channel copies; a day change needs no writer. */
export function resizePostSchedule(previous: PostsPayload, cadence: PostCadence) {
  if (!previous.outline) throw Error("Post outline is required")
  const payload: PostsPayload = { outline: { ...previous.outline, summary: `ამ კვირაში: Facebook — ${cadence.facebook}, Instagram — ${cadence.instagram}, LinkedIn — ${cadence.linkedin ?? 0} პოსტი.`, posts: [], cadenceReason: "რაოდენობა თქვენი არჩევანით განახლდა. დარჩენილი პოსტები და მათი საკომუნიკაციო როლები შენარჩუნებულია.", channelReason: "არხებზე განაწილება თქვენს მიერ მითითებულ რაოდენობას მიჰყვება; თითოეული პოსტის არხის დასაბუთება მის ბარათშია." }, copies: {}, repairDrafts: {}, review: null, repairs: 0, cadence }
  const remaining = { ...cadence, linkedin: cadence.linkedin ?? 0 }
  if (previous.audienceResearch) payload.audienceResearch = structuredClone(previous.audienceResearch)
  if (previous.creative !== undefined) payload.creative = structuredClone(previous.creative)
  if (previous.team) payload.team = structuredClone(previous.team)
  if (previous.ideaShortlist) payload.ideaShortlist = structuredClone(previous.ideaShortlist)
  if (previous.f1) {
    payload.f1 = structuredClone(previous.f1)
    delete payload.f1.plannerAudit
    delete payload.f1.pendingAudit
  }
  if (previous.ideaBank) payload.ideaBank = structuredClone(previous.ideaBank)
  if (previous.channelPlan) payload.channelPlan = resizeChannelPlan(previous.channelPlan, cadence)
  const mapping: { from: string; to: string }[] = []
  const issues: NonNullable<PostsPayload["review"]>["issues"] = []
  previous.outline.posts.forEach((post, i) => {
    const channels = post.channels.filter((c) => remaining[c.channel] > 0)
    // A channel can survive a reduction while its specific offer or ad does not.
    const decision = payload.channelPlan?.editorial
    if (decision && post.channels.some(c => !channels.includes(c) &&
      ((c.channel === decision.commercial.channel && post.consideration?.purchaseStep) ||
       (c.channel === decision.promotion.channel && post.consideration?.boost.decision === "test")))) {
      delete payload.channelPlan!.editorial
    }
    if (!channels.length) return
    for (const c of channels) remaining[c.channel]--
    const from = `p${i + 1}`, to = `p${payload.outline!.posts.length + 1}`
    mapping.push({ from, to })
    payload.outline!.posts.push({ ...post, channels })
    const copy = previous.copies[from] ?? previous.repairDrafts?.[from]
    const feedback = previous.review?.issues.filter((issue) => issue.postKey === from) ?? []
    issues.push(...feedback.map((issue) => ({ ...issue, postKey: to })))
    const draft = previous.repairDrafts?.[from]
    if (draft) payload.repairDrafts![to] = { variants: draft.variants.filter((v) => channels.some((c) => c.channel === v.channel)) }
    const savedFeedback = previous.repairFeedback?.[from]
    if (savedFeedback) {
      payload.repairFeedback ??= {}
      payload.repairFeedback[to] = { ...savedFeedback, issues: savedFeedback.issues.map((issue) => ({ ...issue, postKey: to })) }
    }
    if (copy) {
      const kept = { variants: copy.variants.filter((v) => channels.some((c) => c.channel === v.channel)) }
      if (feedback.some((issue) => issue.severity === "blocking")) {
        payload.repairDrafts![to] = kept
        payload.repairFeedback ??= {}
        const evidence = postRepairFeedback(previous.review!, from)
        payload.repairFeedback[to] = { ...evidence, issues: evidence.issues.map((issue) => ({ ...issue, postKey: to })) }
      }
      else payload.copies[to] = kept
    }
  })
  if (issues.length) payload.review = { summary: "წინა ვერსიიდან დარჩენილი შენიშვნები", issues }
  const needsAdditions = cadenceTotal(remaining) > 0
  if (payload.creative?.mode === "directed") {
    // Retired work stays in the original version. An expansion must never
    // recycle a finished concept as filler for another placement.
    const retained = new Set(payload.outline!.posts.map(post => post.creativeDirectionKey))
    payload.creative.directions = payload.creative.directions.filter(d => retained.has(d.key))
    if (payload.ideaBank) payload.ideaBank = payload.ideaBank.filter(row => retained.has(row.key))
    if (needsAdditions) payload.needsCommissions = true
  }
  if (!cadenceTotal(cadence)) {
    payload.outline!.summary = "ამ კვირაში პოსტების მომზადება თქვენი არჩევანით შეჩერებულია."
    payload.review = { summary: "ყველა არხზე არჩეულია 0 პოსტი. ტექსტები მოსამზადებელი არ არის.", issues: [] }
  }
  return { payload, mapping, needsAdditions }
}

export function spreadPostDays(posts: PostOutline[], week: string, plannedOn: string): PostOutline[] {
  const delta = Math.round((Date.parse(`${plannedOn}T12:00:00Z`) - Date.parse(`${week}T12:00:00Z`)) / 86400000)
  const first = Math.max(0, Math.min(6, Number.isFinite(delta) ? delta : 0))
  // Spacing is a fallback for a missing, invalid or elapsed day. Preserve the
  // editor's choices, including multiple posts on a day and intentional gaps.
  return posts.map((p, i) => {
    if (Number.isInteger(p.dayOffset) && p.dayOffset >= first && p.dayOffset <= 6) return p
    const dayOffset = posts.length === 1 ? first : first + Math.round(i * (6 - first) / (posts.length - 1))
    return { ...p, dayOffset }
  })
}

export function validateCadence(posts: PostOutline[], target: PostCadence): string[] {
  const actual = countPostChannels(posts)
  return actual.facebook === target.facebook && actual.instagram === target.instagram && actual.linkedin === (target.linkedin ?? 0) ? [] : ["Post placements must match the requested Facebook, Instagram and LinkedIn counts exactly"]
}
