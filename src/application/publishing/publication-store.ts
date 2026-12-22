import type {
  SocialContentPublishAttemptId, SocialContentPublishResultId, SocialContentSchedule,
  SocialContentScheduleEvent, SocialContentScheduleLifecycleState, SocialPublishingAccount,
} from "../../blueprints/social"
import type { SocialPublicationBundleV1 } from "./publication-bundle-codec"

export type PublicationInputRecord = ReturnType<typeof import("./materialize-approved-post").materializeApprovedPost>

export type ScheduleDestination = {
  readonly communityEventIds?: readonly string[]
  readonly publishingAccountId: string
  readonly channel: "facebook" | "instagram" | "linkedin"
  readonly publishAt: string
  readonly contentMode: import("../../blueprints/social/tokens").SocialContentMode
}

export type PersistedSocialSchedule = {
  readonly schedule: SocialContentSchedule
  readonly postKey: string
  readonly publishingAccountId: string
  readonly brandId: string
  readonly calendarWarning?: string
  readonly lifecycle: SocialContentScheduleLifecycleState
}

export type DueSocialPublication = PersistedSocialSchedule & {
  readonly assetIds?: readonly string[]
  readonly calendarConfirmation?: string
  readonly communityEventIds?: readonly string[]
  readonly calendarHolds?: number
  readonly bundle: SocialPublicationBundleV1
  readonly provider: string
  readonly publishingAccount: SocialPublishingAccount
  readonly attemptNumber: number
  readonly attemptId: SocialContentPublishAttemptId
  readonly resultId: SocialContentPublishResultId
}

export interface SocialPublicationStore {
  saveSchedules(input: {
    readonly ownerId: string
    readonly actorId: string
    readonly brandId: string
    readonly sourceRunId: string
    readonly approvalAt: string
    readonly approvalActorId: string
    readonly calendarConfirmations?: readonly string[]
    readonly records: readonly { readonly communityEventIds?: readonly string[]; readonly publication: PublicationInputRecord; readonly schedule: SocialContentSchedule; readonly publishingAccountId: string }[]
  }): Promise<readonly PersistedSocialSchedule[]>
  listSchedules(scope: { readonly ownerId: string; readonly brandId: string; readonly sourceRunId?: string }): Promise<readonly PersistedSocialSchedule[]>
  appendScheduleEvent(scope: { readonly communityEventIds?: readonly string[]; readonly ownerId: string; readonly brandId: string; readonly calendarConfirmations?: readonly string[] }, event: SocialContentScheduleEvent): Promise<void>
  claimDue(now: string, maxAttempts: number, limit?: number): Promise<readonly DueSocialPublication[]>
}
