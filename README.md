# UNDA Social

[კაბინეტის UX-ის პრინციპები, მენიუ, მიმოხილვა და კვლევის დაწყება](docs/UNDA-Social-UX.md)

The executive UI first pass is documented in
[Executive experience — first implementation](docs/executive-experience-first-pass.md).
The workspace now opens a concise management briefing; weekly planning is at
`/workspace/week`. Publishing retains the existing approval requirements.
Overview and Content also show [saved delivery status](docs/delivery-visibility.md),
including confirmed publication, delays and unresolved outcomes.

UNDA Social Operator is an AI operator that learns how a business communicates,
plans its social content, prepares publishable posts, routes them through review,
publishes approved work, and improves the next cycle from feedback and results.

## Product loop

```text
Subscription (1 / 3 / 10 brands, custom >10; simulated payment)
→ Business
→ Brand Brain
→ Public Social Reconnaissance
→ Founder-approved Social Strategic Objective + Strategic Plan
→ Current Weekly Plan
→ Content
→ Review
→ Schedule
→ Publish
→ Learn
→ Next Weekly Cycle
```

The first sellable milestone is complete when a business can connect its social
account, let the Operator understand the brand, approve a weekly plan and its
content, and have the Operator publish that content automatically.

## Architecture boundaries

- `src/core/` contains operator-agnostic domain rules and mechanisms.
- `src/blueprints/social/` will contain Social Operator knowledge, policies, and
  channel-specific behavior.
- `src/app/` contains the Next.js UI and request surfaces.
- `src/infrastructure/` contains request-time storage, website, and model
  adapters used by synchronous flows such as onboarding.
- `worker/` executes queued brand discovery, weekly planning and post generation through the persistent `npm run worker:operator` process. The discovery and weekly API routes only validate and persist state; they do not launch heavy model calls.

The core rule is that language models handle ambiguous semantic reasoning while
deterministic application code owns IDs, validation, authority, state changes,
permissions, scheduling, and orchestration.

## Current milestone

The first version of the Brand Knowledge domain contracts is implemented in
`src/core/domain`. `src/blueprints/social` defines the initial Social Operator
registries, policies, defaults, capability requirements, quality configuration,
and Georgian claim signals. A deterministic structured-source slice covers
`Source → Snapshot → Evidence → Routing → Knowledge mutation proposals`.

PostgreSQL persistence now stores that complete ingestion graph atomically. It
keeps immutable Evidence separate from versioned routing, records the Minimum
Viable Brand result, and rejects a repeated snapshot with the same source and
content hash. The Georgian onboarding is now source-first: `POST
/api/onboarding/discover` safely reads public website metadata and JSON-LD,
prefills editable brand candidates, and falls back to manual entry when a
website is unavailable. Discovery crawls up to five same-origin priority pages,
then uses a fast Structured Outputs extraction model when `OPENAI_API_KEY` is
configured. Every AI-extracted value is accepted only when its URL and exact
excerpt can be verified against the fetched page; a stronger fallback model is
used only for incomplete or ambiguous results. Confirmed details go through `POST /api/onboarding`,
run the same ingestion pipeline, persist to PostgreSQL, and display the Brand
Brain readiness state. The final submission captures a separate immutable
website snapshot, routes its evidence independently, links unchanged confirmed
fields through Evidence lineage, and stores a verified raster logo as a local
source artifact when one is available. Connected-social adapters can reuse this
pipeline.

The current architecture correction map is in
`docs/Brand Knowledge Architecture — Amendments & Supersession Map v1.md` and
takes precedence over older prompt contracts where they conflict.

The current operating and subscription decisions, migration, verification and
remaining integration boundaries are in [Strategic Operating Flow v1 — implementation](docs/strategic-operating-flow-v1.md).
This supersedes the older trial and weekly novelty requirements. There is no trial.
Authentication, private workspace ownership, and protected onboarding are now
implemented. See [Authentication](docs/Authentication.md) for local setup,
Google and SMTP configuration, and verification. Subscription purchase, renewal,
upgrade, brand limits and expiry access checks are implemented with simulated payments.

The first authenticated screen without an active subscription is `/subscription`.
The active workspace opens at `/workspace`, with Strategy, Week, Content,
Results, Brand, Connections, and Settings. The root route resumes the last
accessible brand; users without a ready brand go to `/onboarding`. Completing
onboarding selects the new brand and opens its social strategy for approval.
Brand switching uses a server-validated, HttpOnly preference cookie. Every
dashboard query and weekly-goal write checks workspace ownership.

Week now turns confirmed brand knowledge into a founder-facing list of proposed
posts using independent [creative exploration and critique](docs/creative-agent.md).
Creative directions are selected before writing and reviewed through the existing
single repair pass. The content view includes count and channel rationale,
full Facebook, Instagram and LinkedIn text, format, visual
briefs and private image uploads. Strategic explanations remain expandable.
Independent review, durable parallel writing, targeted repair and explicit
approval preserve earlier versions. Image generation includes workspace credits,
durable history and explicit post attachment. See [Visual generation](docs/visual-generation.md)
and [Weekly Planning and Posts](docs/Weekly%20Planning%20and%20Posts.md)
for deployment, model choices, validation and current limits.

Facebook, Instagram and LinkedIn connections, UNDA-owned scheduling, durable immediate
publishing through Zernio, reconciliation, and factual analytics ingestion are
available when configured. Weekly observations can also be recorded manually
with their sources. Real payment processing remains future work.

The Phase 1 social provider foundation is available in
`src/application/social-connections`, `src/infrastructure/postgres/social-connections-store.ts`
and `src/infrastructure/zernio`. Migration `0011_social_connections.sql` separates
stable UNDA publishing accounts from historical provider bindings. Composite
foreign keys enforce brand and channel agreement; replacing a binding preserves
the canonical account ID and requires verified native identity. Replacement is
blocked while an unresolved dispatched attempt could still have created provider
content. Publication requests capture their exact historical binding under the
same brand lock, so safe provider replacement leaves the canonical account,
schedules, publication history, and analytics lineage intact.

The Zernio transport client has bounded JSON requests/responses, a
whole-request timeout, no redirects/retries, and redacted errors. Configuration
uses the existing `BETTER_AUTH_URL` origin policy. The provider API defaults to
`https://api.zernio.com/v2`; only local test servers may override it outside
production. `readZernioEnvironment` defaults publishing off and validates all
required secrets when enabled. Connection and delivery adapters are composed
server-side; provider-specific transport remains outside `src/core` and behind
the existing `SocialContentPublisher` boundary.

Phase 1 verification (requires the local test database):

```bash
npm run check
npm run lint
npm run test:social:foundation
npm run test:integration
```

The focused test creates and removes only a randomly named isolated PostgreSQL
schema. It fails, rather than skips persistence coverage, without `DATABASE_URL`.

### Zernio API v2 and LinkedIn

UNDA supports Facebook Pages, Instagram professional accounts and LinkedIn
members or organization pages. The owner confirms a Facebook or LinkedIn
destination when the provider returns choices. Each brand uses one destination
per channel. A reconnect must match the saved native identity. Only display
fields cross into the UI. The server checks the connection against the saved
brand profile, requested channel, account health and selected destination.

The weekly planner considers all three channels. Each may have zero to five
placements. Saved two-channel plans keep their original counts and start with
zero LinkedIn posts. LinkedIn accepts text, one image or a multi-image post
with up to 3,000 characters of copy. It does not publish Stories, Reels, PDF
documents or video. A Facebook or Instagram Story uses one frame per scheduled
publication.

UNDA owns publication time. The worker sends a single-account immediate post
with a stable external ID and idempotency key. A queued job stays pending until
a verified outcome arrives by webhook or reconciliation. Check the original
attempt before retrying any unresolved dispatch. Analytics starts with a
baseline and follows the v2 `changedSince` cursor. Keep missing metrics
unavailable and preserve historical snapshots across reconnects.

#### Rollout

1. Run `npm run check`, `npm run lint`, `npm run test:social`,
   `npm run test:social:delivery-view` and `npm run build` with an isolated
   test database and local configuration. The provider transport is mocked
   in the automated social tests.
2. Back up the database. Pause the old worker and review any pending v1
   dispatches. Apply migrations through `0035_zernio_v2_linkedin.sql` with
   `npm run db:migrate`. This expires unfinished v1 connection attempts and
   resets Zernio analytics cursors. Existing account records, schedules and
   observations remain in place. Reopen unfinished OAuth flows from UNDA.
3. Set `BETTER_AUTH_URL=https://app.unda.pro`, `ZERNIO_API_KEY`,
   `SOCIAL_CONNECTION_CONTEXT_KEY` (32 random bytes encoded as base64)
   and a strong `ZERNIO_WEBHOOK_SECRET` in the server environment. Remove any
   v1 base URL override. Use the default `https://api.zernio.com/v2`. The
   cabinet overview uses a separate read-only `ZERNIO_ANALYTICS_KEY`.
   Start with `SOCIAL_PUBLISHING_ENABLED=false`. Keep secrets out of logs
   and client bundles.
4. Deploy the app and update the proxy using `scripts/auth/accounts.conf`.
   Permit the callback `/api/social/connections/callback` with its
   server-generated `flow` query and the signed POST endpoint
   `/api/webhooks/zernio`. Exclude callback query strings from access logs.
   Test account selection, reconnect and destination identity on an owned
   brand before enabling delivery.
5. Set the intended `SOCIAL_ANALYTICS_ENABLED` flag before checking the webhook
   so its event list includes `analytics.synced` when needed. Run
   `node --env-file=.env.local --import tsx scripts/zernio-webhook.mts` with
   the deployment environment. The default check reads the subscription and
   verifies its scope, events and signing key without printing secrets. A
   missing v2 subscription exits with code 2. Append `--register` to create
   it once. Run the default check again. Existing subscriptions are never
   edited or removed. Confirm a signed test delivery before retiring the
   legacy subscription in Zernio.
6. After the owner approves a test publication, enable
   `SOCIAL_PUBLISHING_ENABLED=true` and run `npm run worker:operator` with
   the same settings. Check the exact destination, final delivery status,
   absence of duplicates and analytics attribution. To pause delivery, stop
   the worker and turn off the flag. Keep the webhook endpoint available
   while reviewing in-flight attempts.

Retry timing is controlled by `SOCIAL_PUBLISH_MAX_ATTEMPTS` and
`SOCIAL_PUBLISH_ATTEMPT_GRACE_SECONDS`. Analytics fallback polling uses
`SOCIAL_ANALYTICS_POLL_SECONDS`.

## Local commands

```bash
npm run dev          # Start the local Next.js app
npm run check        # Type-check the app and domain contracts
npm test             # Build and run the domain contract tests
npm run db:up        # Start the project PostgreSQL service
npm run db:migrate   # Apply pending database migrations
npm run test:integration # Verify the real PostgreSQL persistence flow
npm run auth:init-local # Add local auth settings without overwriting existing values
npm run test:auth    # Verify auth and ownership in an isolated PostgreSQL schema
npm run test:dashboard # Verify dashboard data and weekly goals in an isolated schema
npm run lint         # Run the project linter
npm run build        # Create the production Next.js build
npm run verify       # Run the full local verification pipeline
```

Generated domain output is written to `dist/` for runtime contract tests and is
not committed.

For first-time database setup, copy `.env.example` to `.env.local` and replace
the placeholder local password. Docker stores PostgreSQL data in the dedicated
`unda-social-operator_unda_social_postgres_data` volume. The service listens only
on `127.0.0.1:5433`, so it does not collide with a PostgreSQL service on the
default `5432` port.
