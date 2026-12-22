import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { createIsoDateTime } from "../src/core/domain/primitives"
import { communityChoices, selectedCommunityEvents, publicationCalendarHold, requireCalendarReview, type CalendarPublication } from "../src/application/publishing/calendar-review"
import { runSocialPublishQueue } from "../src/application/publishing/run-publish-queue"
import { approvedPublicationFixture } from "./publication-bundle-fixture"
import { createZernioPublisher } from "../src/infrastructure/zernio/publisher"
import type { SocialContentPublisherInput } from "../src/blueprints/social"

function fixture(text = "ჩვენი სამუშაო საათები", frame = "აბრა"): CalendarPublication {
  const { bundle } = approvedPublicationFixture()
  assert.equal(bundle.draft.format, "staticPost")
  return { scheduleId: "one", revision: 0, publishAt: "2027-04-08T20:01:00.000Z", assetIds: ["asset-1"],
    bundle: { ...bundle, draft: { ...bundle.draft, text },
      contentExecutionSpec: { ...bundle.contentExecutionSpec, executionGuidance: ["Internal rationale", "Window", frame] } } }
}
const notice = { id: "test-only", title: "სატესტო თარიღი", start: "2027-04-09", end: "2027-04-09",
  regions: [], source: "https://example.test/notice" }

test("Christmas remains available unless an applicable public mourning notice forbids the promotion", () => {
  const publishAt = "2027-01-06T20:01:00.000Z"
  const sale = { ...fixture("საშობაო ფასდაკლება", "−25%"), publishAt }
  const choices = communityChoices(publishAt)
  const communityEventIds = ["armenian-christmas-memorial"]
  assert.deepEqual(choices.map(c => c.id), communityEventIds)
  assert.equal(choices[0]!.date, "2027-01-07")
  assert.deepEqual(selectedCommunityEvents(publishAt, communityEventIds), communityEventIds)
  for (const invalid of [null, "bad", [1], ["orthodox-nativity"], ["april-ninth"], [...communityEventIds, ...communityEventIds]]) {
    assert.throws(() => selectedCommunityEvents(publishAt, invalid))
  }
  assert.throws(() => selectedCommunityEvents("2027-01-06T19:59:00Z", communityEventIds))
  assert.equal(publicationCalendarHold(sale, [], undefined, []), null)
  assert.equal(publicationCalendarHold({ ...sale, publishAt: "2027-08-19T11:00:00Z" }, [], undefined, []), null)
  const selected = { ...sale, communityEventIds }
  const challenge = publicationCalendarHold(selected, [], undefined, [])
  assert.ok(challenge?.confirmation)
  assert.match(challenge.message, /სომეხთა/)
  assert.doesNotMatch(challenge.message, /დაუშვებელია/)
  assert.equal(publicationCalendarHold(selected, [challenge.confirmation], undefined, []), null)
  const change = publicationCalendarHold({ ...selected, assetIds: ["changed"] }, [challenge.confirmation], undefined, [])
  assert.ok(change?.confirmation && change.confirmation !== challenge.confirmation)
  const declared = [{ ...notice, start: "2027-01-07", end: "2027-01-07" }]
  for (const candidate of [sale, selected]) {
    const blocked = publicationCalendarHold(candidate, [challenge.confirmation], undefined, declared)
    assert.ok(blocked && !blocked.confirmation)
    assert.match(blocked.message, /ფასდაკლებ/)
  }
})

test("planning and final copy checks distinguish community dates from public days", async () => {
  const { planningDays, calendarIssues } = await import("../src/application/weekly-planning/idea-bank")
  const week = planningDays("2027-01-04")
  assert.equal(week[3]?.noDiscounts, false)
  assert.ok(week[3]?.events.some(e => e.scope === "community" && e.commercialFit === "open"))
  const payload = (dayOffset: number) => ({ outline: { posts: [{ dayOffset,
    visual: { description: "საშობაო ფასდაკლება", frames: ["−20%"] } }] }, copies: {} }) as never
  assert.deepEqual(calendarIssues("2027-01-04", payload(3)), [])
  assert.deepEqual(calendarIssues("2027-08-16", payload(3)), [])
  assert.ok(calendarIssues("2027-04-05", payload(4)).some(i => i.severity === "blocking"))
})

test("a Tbilisi public mourning day holds ordinary posts and forbids caption or visual discounts", () => {
  const normal = fixture()
  assert.equal(publicationCalendarHold({ ...normal, publishAt: "2027-04-08T19:59:00.000Z" }, [], undefined, []), null)
  const hold = publicationCalendarHold(normal, [], undefined, [])
  assert.match(hold!.message, /2027-04-09/)
  assert.ok(hold?.confirmation)
  assert.equal(publicationCalendarHold(normal, [hold.confirmation], undefined, []), null)
  assert.equal(publicationCalendarHold({ ...normal, publishAt: "2027-04-09T00:01:00+04:00" }, [hold.confirmation], undefined, []), null)
  for (const proposed of [fixture("ფასდაკლება"), fixture(undefined, "−25%")]) {
    const blocked = publicationCalendarHold(proposed, [hold.confirmation], undefined, [])
    assert.ok(blocked && !blocked.confirmation)
    assert.match(blocked.message, /ფასდაკლებ/)
  }
})

test("extra review is tied to revision, destination, day, actual copy, media and current declarations", () => {
  const normal = fixture()
  const token = publicationCalendarHold(normal, [], undefined, [])!.confirmation!
  for (const changed of [fixture("edited"), fixture(undefined, "another frame"), { ...normal, revision: 1 },
    { ...normal, scheduleId: "other" }, { ...normal, assetIds: ["asset-2"] }, { ...normal, publishAt: "2027-04-09T01:00:00.000Z" }]) {
    const result = publicationCalendarHold(changed, [token], undefined, [])
    assert.ok(result?.confirmation && result.confirmation !== token)
  }
  assert.ok(publicationCalendarHold(normal, [token], undefined, [notice])?.confirmation)
  assert.throws(() => requireCalendarReview(normal), /2027-04-09/)
})

test("a late retry cannot cross into a protected day or issue a request for review without a new decision", async () => {
  const row = { ...fixture("დღეს −10%"), publishAt: "2027-04-08T19:45:00.000Z" }
  let calls = 0
  const result = await runSocialPublishQueue({
    publications: { claimDue: async () => [{ ...row, schedule: { id: row.scheduleId }, attemptNumber: 2,
      lifecycle: { status: "scheduled", revision: 0, publishAt: row.publishAt } }] } as never,
    attempts: {} as never, publisherFor: () => { calls++; throw Error("unexpected publish") },
    now: () => createIsoDateTime("2027-04-08T20:00:00.000Z"), maxAttempts: 3, unresolvedAttemptGraceMs: 120_000,
  })
  assert.equal(calls, 0)
  assert.equal(result[0]?.status, "rejected")
  assert.match(result[0].reason.message, /ფასდაკლებ/)
})

test("the last check runs after preparing media and before the provider call", async () => {
  const transitions: string[] = []
  const dispatch = createZernioPublisher({
    beforeDispatch: async () => "calendar hold",
    client: { request: () => assert.fail("unexpected provider post") } as never,
    journal: {
      loadRequest: async () => ({ provider: "zernio", publishingAccountId: "a", providerAccountRef: "r", channel: "facebook",
        nativeAccountRef: "page-1", state: "prepared", dispatchStartedAt: null,
        bindingStatus: "active", connectionStatus: "connected", profileStatus: "active", canPublish: true }),
      transition: async (_id: string, _expected: string[], next: string) => transitions.push(next),
      listMedia: async () => [],
    } as never,
    assets: { load: async () => [] }, media: {} as never,
  })
  const input = { attempt: { id: "fake" }, draft: { format: "staticPost", text: "draft" },
    contentExecutionSpec: { visualDependency: "none" },
    publishingAccount: { id: "a", providerAccountRef: "r", channel: "facebook" } } as unknown as SocialContentPublisherInput
  const outcome = await dispatch(input)
  assert.deepEqual(transitions, ["preparingMedia", "readyToDispatch"])
  assert.deepEqual(outcome, { status: "retryableFailure", errorCode: "calendarReviewRequired", message: "calendar hold" })
})

// Use the repository's isolated-schema integration fixture when supplied.
async function seededSchedule(t: TestContext) {
  const { socialDeliveryFixture } = await import("./social-delivery-fixture")
  const { PostgresSocialPublicationStore } = await import("../src/infrastructure/postgres/social-publication-store")
  const { rescheduleSocialContent } = await import("../src/blueprints/social/content-schedule-lifecycle")
  const { CalendarHold } = await import("../src/application/publishing/calendar-review")
  const { pool } = await socialDeliveryFixture(t)
  const store = new PostgresSocialPublicationStore(pool)
  const record = approvedPublicationFixture()
  const runId = record.sourceWeeklyRunId
  await pool.query(`INSERT INTO weekly_planning_runs(id,owner_user_id,brand_id,week_start,version,status,step,payload)
    VALUES($1,'owner','brand','2027-04-05',1,'approved','ready','{}')`, [runId])
  await pool.query("INSERT INTO weekly_post_batches(run_id,status,step,payload,approved_at,approved_by_user_id) VALUES($1,'ready','ready','{}',now(),'owner')", [runId])
  await pool.query(`INSERT INTO social_publication_inputs(id,brand_id,source_weekly_run_id,post_key,channel,content_id,content_brief_id,
    content_execution_spec_id,draft_id,draft_version,bundle_schema,bundle_version,bundle)
    VALUES($1,'brand',$2,'p1','facebook',$3,$4,$5,$6,1,$7,$8,$9)`, [record.id, runId, record.contentId, record.contentBriefId,
    record.contentExecutionSpecId, record.draftId, record.schema, record.version, JSON.stringify(record.bundle)])
  await pool.query(`INSERT INTO social_content_schedules(id,brand_id,publication_input_id,publishing_account_id,content_id,draft_id,
    draft_version,content_execution_spec_id,channel,"authorization",publish_at,scheduled_at)
    VALUES('s','brand',$1,'account',$2,$3,1,$4,'facebook','{"type":"humanApproved","reviewRequestId":"r","reviewDecisionId":"d"}',
    '2027-04-08T15:00:00Z','2027-04-07T10:00:00Z')`, [record.id, record.contentId, record.draftId, record.contentExecutionSpecId])
  const scope = { ownerId: "owner", brandId: "brand" }
  const first = (await store.listSchedules(scope))[0]!
  return { pool, record, store, scope, first, rescheduleSocialContent, CalendarHold }
}

if (process.env.DATABASE_URL) test("a client’s community decision survives reload only for its own revision", async t => {
  const { store, record, scope, first, rescheduleSocialContent, CalendarHold } = await seededSchedule(t)
  const communityEventIds = ["armenian-christmas-memorial"]
  const publishAt = createIsoDateTime("2028-01-07T11:00:00.000Z")
  const event = rescheduleSocialContent({ id: "event:community" as never, schedule: first.schedule,
    currentState: first.lifecycle, publishAt, changedBy: "owner" as never,
    changedAt: createIsoDateTime("2027-04-07T11:00:00.000Z") }).event
  const challenge = await store.appendScheduleEvent({ ...scope, communityEventIds }, event).then(() => null, error => error)
  assert.ok(challenge instanceof CalendarHold && challenge.confirmation)
  await store.appendScheduleEvent({ ...scope, communityEventIds, calendarConfirmations: [challenge.confirmation] }, event)
  const due = (await store.claimDue(publishAt, 2))[0]!
  assert.deepEqual(due.communityEventIds, communityEventIds)
  assert.equal(due.calendarConfirmation, challenge.confirmation)
  const attempt = { scheduleId: "s", scheduleRevision: 1, publishingAccountId: "account", draftId: record.draftId,
    draftVersion: record.draftVersion, publishAt } as SocialContentPublisherInput["attempt"]
  assert.equal(await store.beforeDispatch(attempt, () => publishAt), null)
  const revised = (await store.listSchedules(scope))[0]!
  assert.ok(!revised.calendarWarning)
  const later = rescheduleSocialContent({ id: "event:later" as never, schedule: first.schedule,
    currentState: revised.lifecycle, publishAt: createIsoDateTime("2028-01-07T11:30:00.000Z"),
    changedBy: "owner" as never, changedAt: createIsoDateTime("2027-04-07T12:00:00.000Z") }).event
  await assert.rejects(store.appendScheduleEvent({ ...scope, communityEventIds, calendarConfirmations: [challenge.confirmation] }, later), CalendarHold)
  await store.appendScheduleEvent(scope, later)
  const refreshed = (await store.claimDue(later.publishAt, 2))[0]!
  assert.equal(refreshed.calendarConfirmation, undefined)
  assert.equal(refreshed.communityEventIds, undefined)
})

if (process.env.DATABASE_URL) test("dated review persists across SQL reloads, changes of date and new notices", async t => {
  const { pool, record, store, scope, first, rescheduleSocialContent, CalendarHold } = await seededSchedule(t)
  const event = rescheduleSocialContent({ id: "event:c" as never, schedule: first.schedule, currentState: first.lifecycle,
    publishAt: createIsoDateTime("2027-04-09T10:00:00.000Z"), changedBy: "owner" as never,
    changedAt: createIsoDateTime("2027-04-07T11:00:00.000Z") }).event
  const challenge = await store.appendScheduleEvent(scope, event).then(() => null, error => error)
  assert.ok(challenge instanceof CalendarHold && challenge.confirmation)
  await store.appendScheduleEvent({ ...scope, calendarConfirmations: [challenge.confirmation] }, event)
  const due = "2027-04-09T11:00:00.000Z"
  const items = await store.claimDue(due, 2)
  assert.equal(items.length, 1)
  assert.equal(items[0]?.calendarConfirmation, challenge.confirmation)
  const attempt = { scheduleId: "s", scheduleRevision: 1, publishingAccountId: "account", draftId: record.draftId,
    draftVersion: record.draftVersion, publishAt: event.publishAt } as SocialContentPublisherInput["attempt"]
  assert.equal(await store.beforeDispatch(attempt, () => due), null)
  const env = process.env.UNDA_MOURNING_DECLARATIONS
  try {
    process.env.UNDA_MOURNING_DECLARATIONS = JSON.stringify([notice])
    assert.equal((await store.claimDue(due, 2)).length, 0)
    assert.match((await store.listSchedules(scope))[0]!.calendarWarning!, /სატესტო/)
    assert.match((await store.beforeDispatch(attempt, () => due))!, /სატესტო/)
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM social_publish_attempts")).rows[0].n, 0)
  } finally {
    if (env === undefined) delete process.env.UNDA_MOURNING_DECLARATIONS
    else process.env.UNDA_MOURNING_DECLARATIONS = env
  }

  // A late veto recorded after claim cannot use up the sole allowed dispatch.
  const { PostgresSocialPublishStore } = await import("../src/infrastructure/postgres/social-publish-store")
  const { readDeliveryRecords } = await import("../src/infrastructure/postgres/delivery-view-store")
  const { deliveryItem } = await import("../src/application/publishing/delivery-view")
  const attempts = new PostgresSocialPublishStore(pool)
  const replacement = "2027-04-10T10:00:00.000Z"
  const result = await runSocialPublishQueue({
    publications: store, attempts, now: () => createIsoDateTime(due), maxAttempts: 1, unresolvedAttemptGraceMs: 120000,
    publisherFor: () => async ({ attempt }) => {
      await attempts.transition(attempt.id, ["prepared"], "readyToDispatch")
      const current = (await store.listSchedules(scope))[0]!
      const updated = rescheduleSocialContent({ id: "event:d" as never, schedule: current.schedule, currentState: current.lifecycle,
        publishAt: createIsoDateTime(replacement), changedBy: "owner" as never, changedAt: createIsoDateTime(due) }).event
      await store.appendScheduleEvent(scope, updated)
      assert.ok(await store.beforeDispatch(attempt, () => due))
      return { status: "retryableFailure", errorCode: "calendarReviewRequired" }
    },
  })
  const held = result[0]!
  if (held.status === "rejected") throw held.reason
  assert.equal(held.value.decision?.decision, "retryAllowed")
  assert.equal((await store.claimDue(due, 1)).length, 0)
  const stats = deliveryItem((await readDeliveryRecords(pool, scope))[0]!, { enabled: true, maxAttempts: 1, graceMs: 120000 }, due)
  assert.equal(stats.state, "scheduled")
  assert.equal(stats.attempts, 0)
  const next = (await store.claimDue(replacement, 1))[0]!
  assert.equal(next.attemptNumber, 2)
  assert.equal(next.lifecycle.revision, 2)
  assert.notEqual(next.attemptId, items[0]!.attemptId)
  await runSocialPublishQueue({
    publications: store, attempts, now: () => createIsoDateTime(replacement), maxAttempts: 1, unresolvedAttemptGraceMs: 120000,
    publisherFor: () => async ({ attempt }) => {
      await attempts.transition(attempt.id, ["prepared"], "dispatchStarted")
      return { status: "retryableFailure", errorCode: "providerRateLimited" }
    },
  })
  assert.equal((await store.claimDue(replacement, 1)).length, 0)
  assert.equal((await store.claimDue(replacement, 2))[0]?.attemptNumber, 3)
})
