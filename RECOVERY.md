# UNDA database preparation and recovery

`bash prep save` is a preparation step. It has no switch, erase, in-place restore or service restart command. Run the reviewed checkout as ubuntu on unda-prod-01. The top-level prep and prep.py files must sit beside the pinned release-offers.py helper. It accepts the verified u32 release and the successor with a matching root-owned u33 commit checkpoint.

## What is saved

Each successful snapshot under /var/backups/unda-prep/v… has a root-only 0700 directory with 0600 files.

- full.dump is the PostgreSQL custom-format archive of unda from the exported read-only snapshot.
- clean.dump is the new custom-format archive from an isolated schema restore. Only schema_migrations is populated. The preparation process restored this file separately and checked every public table for zero application rows and the exact migration ledger through 0060, including its row metadata. The 57 versioned migration names are verified by digest. Historical rows in the 0025, 0026 and 0039 gaps are preserved if present. The ledger must have unique version prefixes.
- proof.json holds the release, PostgreSQL major version, package hashes, restore checks, migration metadata digest, aggregate row counts and application payment totals.

`bash prep status` verifies the newest successful package checksums and receipt. A directory whose name starts with .unverified- should be treated as incomplete and sensitive. A failed or interrupted run can never replace an earlier sealed package. The old successful receipt remains valid for its own point in time only.

The full database contains private information. The archive is protected by file permissions on this host. Its scope excludes offsite storage, cluster globals, OS keys, OAuth settings, database roles, service units and external platform state. Preserve those independently under the existing secret management and backup controls.

`bash prep payments` reports current payment-state counts independently. The tetri total is the sum of personal_offers.amount joined to currently approved offer_payments. Check actual settlements with the bank separately. Pending, partial, review and refund-related events require reconciliation. A still-active paid entitlement remains an obligation even when no payment is pending.

## Before a separately approved cutover

1. Confirm affected customers and service continuity. Reconcile receipts, refunds, scheduled posts and queued work. Inventory incoming provider callbacks, timers, workers, membership, membership-bound Page grants and access controls. Confirm the tested re-registration and email verification path.
2. Pause writes and workers under an approved maintenance procedure. Retain the existing database unchanged, including its complete audit and payment records. Take a new sealed snapshot at the actual boundary. Independently verify the expected snapshot ID and both hashes using its protected proof.
3. Restore clean.dump to a distinct empty target using the expected unda ownership and a compatible PostgreSQL major version. Verify the migration count and digests against the selected proof.json, then check for zero rows in every application table. Check the web service, all worker and maintenance database targets, provider callback routing, isolation, authentication and recovery paths before accepting customer actions. A new target has no member IDs or active Page bindings. Never grant access to a replacement identity based on a reused email alone.
4. Keep the old database intact. The database name is hard-coded in some maintenance wrappers. Coordinate any approved name or configuration switch across all services. Prevent duplicate deliveries and payment retries.

## Rollback plan

Stop admission and writes to the new target. Capture all post-switch activity and preserve the new database separately. Reconcile any completed external transactions and prevent replay. Prefer restoring the original service mappings and original intact database in one maintenance window, including all affected workers and incoming callbacks. Restore matching beta controls and check operator access. Prove account, brand, usage and payment counts against the original snapshot before reopening access. If the original is unavailable, restore full.dump to a *new* isolated recovery target with the original roles and application keys. Validate counts and pending operations there before a separately approved service transition. Never overwrite either populated database.

## Verification

The exported-snapshot logic and both restores were exercised with disposable PostgreSQL 16, 108 tables, 57 ledger entries and synthetic account/payment rows. The local test used loopback because the test workspace blocks Unix sockets. The host script requires a socket-only transient service with a private temporary namespace, no external network and no live DB socket. On 2026-12-29 the deployed u33 service passed both isolated restorations with 115 public tables and 59 ledger entries through 0060. The second restore had no application rows. An independent status check validated the hashes of both archives and the protected receipt on the same host. Always recheck the selected snapshot before use.

## Account continuity

The new database contains no user IDs, account credentials, administrative sessions or social Page bindings. Treat the existing member list and pinned Meta identities as specific to the original database. Preserve the old identity mappings with the old configuration. Verify the owner and plan for an independent administrative login before changing routing.

The optional registration path on u33 is disabled by default. When explicitly enabled for a fresh non-privileged Google identity, it uses a single-use, short-lived invitation on the login page. It does not open public password registration. Existing and privileged users cannot redeem this invitation. It never resets a used study entitlement.
