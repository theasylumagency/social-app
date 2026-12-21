import type { IsoDateTime } from "../../core/domain"
import type { SocialContentPublisher } from "../../blueprints/social"
import { runDurableSocialContentPublish } from "./run-durable-publish"
import type { SocialPublicationStore } from "./publication-store"
import type { SocialContentPublishStore } from "./publish-store"
import { publicationCalendarHold } from "./calendar-review"

export async function runSocialPublishQueue(deps: {
  readonly publications: SocialPublicationStore
  readonly attempts: SocialContentPublishStore
  readonly publisherFor: (provider: string) => SocialContentPublisher
  readonly now: () => IsoDateTime
  readonly maxAttempts: number
  readonly unresolvedAttemptGraceMs: number
  readonly limit?: number
}) {
  const work = await deps.publications.claimDue(deps.now(), deps.maxAttempts, deps.limit)
  return Promise.allSettled(work.map(async (item) => {
    if (item.lifecycle.status !== "scheduled") throw new Error("Schedule cancelled")
    const hold = publicationCalendarHold({ scheduleId: item.schedule.id, revision: item.lifecycle.revision,
      publishAt: item.lifecycle.publishAt, bundle: item.bundle, assetIds: item.assetIds ?? [], communityEventIds: item.communityEventIds ?? [] },
    item.calendarConfirmation ? [item.calendarConfirmation] : [], deps.now())
    if (hold) throw hold
    return runDurableSocialContentPublish({
      draft: item.bundle.draft, contentExecutionSpec: item.bundle.contentExecutionSpec,
      schedule: item.schedule, scheduleState: item.lifecycle, publishingAccount: item.publishingAccount,
      attemptId: item.attemptId, attemptNumber: item.attemptNumber, resultId: item.resultId,
      retryPolicy: { maxAttempts: deps.maxAttempts + (item.calendarHolds ?? 0) }, recoveryPolicy: { unresolvedAttemptGraceMs: deps.unresolvedAttemptGraceMs },
    }, { store: deps.attempts, publish: deps.publisherFor(item.provider), now: deps.now })
  }))
}
