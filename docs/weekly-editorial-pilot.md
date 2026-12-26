# Weekly editorial pilot · 12 January 2027

A new paid creative team plan for the configured closed-beta trial owner uses one method per commission. The Tbilisi planning dates are 26 December 2026 through 11 January 2027 inclusive. Existing work keeps its stored allocation. The free study, other owners, and older protocols receive no new assignments. This branch does not enable automatic publication, purchase media, change approval permissions or require a schema migration.

## What changes in directed work

- The creator pair works independently. One method supplies details for a director to synthesize. The other supplies two complete concepts to an anonymous comparison. The starting method alternates by brand, week and slot. The authors alternate positions in pairs. A tie advances A and is recorded as a tie. Neither holds the slot. No second production or media generation follows automatically.
- The concrete concept check remains. A failed correction puts the unresolved commission aside. The plan retains requested counts, and the scheduler sees only executable quantities and accepted concepts. Every remaining commission still requires its matching bank record. All held means a visible empty draft with no approval or filler post.
- On a ready, unapproved batch, the owner can explicitly resume held work from the content view. Version and state are checked under lock. This can incur model usage for the new work. A retry reuses the original brief and preserves completed copies, dates, keys and assets. New posts append after the existing sequence. If the owner confirms the partial batch, the held concepts remain outside the approved set. Changing that approved set requires a new version.
- One final model reads the directed copy, script, screen text and visual plan. A single correction pass revisits affected drafts. Calendar and duplication checks remain global. Confirmed public claims must match current scoped evidence. Discovery observations and private preparation notes do not authorize claims. Actual files still need their existing production checks.
- The director model is the pilot review default in a separate call. An explicit OPENAI_POST_REVIEW_MODEL takes precedence. The normal weekly approval policy for outstanding copy or production issues still applies. Technical provider errors retain the existing failure and lease recovery path.

## Evidence

Run from the repository with an authorized database connection and the owner identifier. This report runs in a read-only transaction. It can also report directed work saved by the previous version.

```sh
node --env-file=.env.local --import tsx scripts/editorial-pilot.mts --owner '<owner-id>' > editorial-pilot.json
```

Report the snapshot time. The cohort covers the weeks beginning 21 and 28 December, 4 and 11 January. Only explicit pilot allocations enter the comparison. Unassigned directed work in these weeks is a separate observational baseline. Rows count a brand, week, team and commission once across retries and revisions. The report preserves withheld, missing and omitted cases. Pseudonymous numbers are local to a snapshot.

Publication requires a successful result or confirmed reconciliation for the matching version, post and channel. Approval is a separate observation. Missing proof stays unknown. Customer preference and measured audience response require independent evidence and remain null in this export. Compare similar formats, channels, observation windows and promotion conditions. The earlier 12 visual pairs remain a separate exercise. Small, unmatched samples do not establish a winner.

## Verification

```sh
node --import tsx --test tests/creative-pilot.test.mts tests/editorial-pilot.test.mts tests/creative-team.test.mts tests/team-posts.test.mts tests/weekly-held.test.mts tests/weekly-posts-ux.test.mts tests/weekly-preparation.test.mts
```

The worker test uses simulated model and storage responses. Run the existing weekly planning integration suite with a disposable migrated PostgreSQL database for a database-backed check.
