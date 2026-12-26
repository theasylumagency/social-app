# Idea review, storage and publication

> ახალი ფასიანი კვირის დაგეგმვისას გამოიყენება [კრეატიული გუნდის განახლებული პრინციპები](creative-team-v3.md). ქვემოთ აღწერილია წინა მიდგომა.

The paid weekly worker captures 2–3 ideas per buyer situation, then enlists
a strategist to choose distinct candidates across the entire pool and eligible
recalls. Only the shortlist enters review batches of up to six. The worker
retains every original fragment with its situation index. Review capacity is
twice the number of planned channel placements. This is a ceiling, never a
requirement to choose a particular idea or fill a post quota. Each paid call is checkpointed under
the existing batch lease. The planner sees strategically eligible approved and conditional directions.
The writer receives the selected direction and its private tasks, if any.
The planner can choose null when no creative direction is appropriate.

## Lifecycle

1. The discovery map retains listed labels and provenance before the normal
   text clipping step. Projection balances categories and records omissions.
   Missing pages and duplicate product labels preclude any inventory claim.
   A fresh discovery is needed to enrich older dossiers.
2. The creative director sees descriptive input. Previous ideas and editorial
   instructions stay out of this stage. After strategic selection an independent
   request extracts eight
   components and returns both a strategic recommendation and review findings.
   A missing check is unresolved. A future shoot prerequisite is conditional.
   Explicit and implied factual promises require an independently supplied
   current, brand-bound record. The worker does not infer approved facts from
   model statements or assume a live inventory connection.
3. For up to three new high-priority held ideas the worker tries one adaptation
   batch. Changed versions are reviewed again independently. Calendar or
   contextual triggers may add up to four earlier bank entries to the candidate pool
   when a subsequent weekly batch starts. A hard hold requires transformation
   before reconsideration. Recall never authorizes reuse.
4. The bank lives in weekly_post_batches.payload.ideaBank, scoped through the
   owning workspace and planning run. Its retention follows that run. A new
   week reads earlier bank rows, deduplicates version IDs and excludes selected
   versions from immediate reuse. A planned selection is not a published result.
   There is no separate daily monitor and no new database migration.
5. The planner, writer, final post reviewers, scheduler, dispatch queue and
   post-upload check all consult calendar context. See calendar-policy.md.
   An applicable public mourning day needs explicit review. Discounts remain
   forbidden on it even after acknowledgement. Community days depend on relevance
   and client choice. International dates add no date-wide restriction. The operator must enter newly declared mourning periods
   and inspect final media. Server configuration must agree across workers.

## Provisional planning and approval

For open explorations, a `use` recommendation can enter planning only after all
review fields have been checked. Incomplete, recalled, archived, cross-brand,
hard-held or expired entries stay out. The selected direction must match the
original fragment and version in the current exploration. New evaluations
supersede old decisions. Adaptations can compete with the original, but only one
version of a family may be selected for the week. Posting on multiple channels
can use that same version. Legacy structured selections retain their old path.

Conditional selections carry a Georgian fallback. Their review findings become
private preparation tasks with an owner and a deadline. The writer and reviewers
receive the conditions, including during repair. Unverified claims stay out of
public copy and visuals. The alternative requires its own review before use.
Deadlines are reminders. They do not certify that a prerequisite was met.

The weekly checklist groups identical, equally scoped claim checks for the
same product, day, audience and moment. Production checks remain per execution.
The authenticated owner records an explanation, including the specialist's
finding if needed. This is an attestation, not automatic evidence validation or
authentication of a specialist. Production checks for still images require all
frames to be present. The server binds each receipt to the owner, brand, week,
run version, selected content, idea records and asset IDs. Relevant changes
invalidate the answer. The receipt lives in the batch payload and never becomes
a permanent brand fact. A pending check prevents the existing batch approval.
Materialization and the schedule transaction verify the affected post again.
Calendar, authorization, editorial and final dispatch checks remain separate.

## Activation

Build and release the web and worker components together. Re-run discovery for
a new catalog snapshot. Use the existing subscription and creative feature flag.
Older reviewed posts retain their identity and the final dispatch checks apply.
Tests use npm run test:creative and the PostgreSQL integration suite. No external
messages or automatic real-account publications are required for verification.
