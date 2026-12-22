import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import { createHash } from "node:crypto"
import { projectSocialContentDraftText } from "../../blueprints/social"
import { GE, localDay } from "../../blueprints/social/calendar"
import { editorialWeek, reviewCalendarPost, type MourningDeclaration } from "../../blueprints/social/calendar/editorial"
import { currentMourningDeclarations } from "../../blueprints/social/calendar/declarations.server"
import type { SocialPublicationBundleV1 } from "./publication-bundle-codec"

export type CalendarPublication = {
  readonly scheduleId: string
  readonly revision: number
  readonly publishAt: string
  readonly bundle: SocialPublicationBundleV1
  readonly assetIds: readonly string[]
  readonly communityEventIds?: readonly string[]
}

/** Public occasions only. The user chooses which, if any, are relevant to this particular post. */
export function communityChoices(publishAt: string) {
  const date = localDay(new Date(publishAt), GE)
  const day = editorialWeek(date)[0]!
  return day.events.filter(e => e.scope === "community").map(({ id, title }) => ({ id, title, date }))
}

export function selectedCommunityEvents(publishAt: string, value: unknown): string[] {
  if (value === undefined) return []
  if (Array.isArray(value) && !value.length) return []
  const options = communityChoices(publishAt)
  if (!Array.isArray(value) || value.length > options.length || new Set(value).size !== value.length ||
      value.some(id => !options.some(option => option.id === id))) {
    throw new Error("თარიღის მიხედვით თავიდან შეარჩიეთ ამ პოსტისთვის მნიშვნელოვანი მოვლენები.")
  }
  return value
}

export class CalendarHold extends Error {
  constructor(message: string, readonly confirmation?: string) {
    super(message)
  }
}

/**
 * Only an authenticated scheduling action may acknowledge a review. Bind it to
 * the precise day, destination, revision, content, media and applicable events.
 * A newly declared day of mourning invalidates a previous acknowledgement.
 */
export function publicationCalendarHold(input: CalendarPublication, confirmations: readonly string[] = [],
  now?: string, declarations: readonly MourningDeclaration[] = currentMourningDeclarations()): CalendarHold | null {
  const { draft, contentExecutionSpec: spec } = input.bundle
  // The first execution-guidance item is the planner’s rationale, not public copy.
  const visual = spec.visualDependency === "none" ? [] : spec.executionGuidance.slice(spec.executionGuidance.length > 1 ? 1 : 0)
  const content = [...projectSocialContentDraftText(draft).segments.map(s => s.text), ...visual]
  const dates = new Set([localDay(new Date(input.publishAt), GE)])
  if (now) dates.add(localDay(new Date(now), GE))
  let review: CalendarHold | null = null
  for (const date of dates) {
    const decision = reviewCalendarPost({ date, content, declarations, communityEventIds: input.communityEventIds ?? [] })
    if (decision.state === "clear") continue
    const label = SOCIAL_CHANNEL_NAMES[spec.channel as keyof typeof SOCIAL_CHANNEL_NAMES]
    const note = [label, date, ...decision.reasons,
      ...(decision.noDiscounts && decision.state !== "blocked" ? ["პოსტში, ვიზუალსა და აუდიოში ფასდაკლების შეთავაზება დაუშვებელია."] : []),
    ].join(" · ")
    if (decision.state === "blocked") return new CalendarHold(note)
    const confirmation = createHash("sha256").update(JSON.stringify([
      "calendar-review-v2", input.scheduleId, input.revision, new Date(input.publishAt).toISOString(), date,
      draft.id, draft.version, spec.channel, spec.contentMode, content, input.assetIds, decision.events,
    ])).digest("hex")
    if (!confirmations.includes(confirmation)) {
      review = new CalendarHold(note, confirmation)
    }
  }
  return review
}

export function requireCalendarReview(input: CalendarPublication, confirmations: readonly string[] = []) {
  const hold = publicationCalendarHold(input, confirmations)
  if (hold) throw hold
}
