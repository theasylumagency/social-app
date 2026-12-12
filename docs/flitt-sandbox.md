# UNDA Social · Flitt test merchant

This release is for the unda.pro **Test Mode** merchant. Real payments are out of scope. The merchant's onboarding state and its payment mode are separate. Check the mode in the portal before provisioning and before each hosted test. Never use a personal card or enter a payment key into chat, source control, a command line, browser form on UNDA, or an issue.

## Deploy on unda-prod-01

1. In the existing checkout /home/ubuntu/a on branch accounts, check for local changes and check the deployed revision. Fetch and fast-forward, then verify the reviewed commit.
2. First setup only, run `sudo bash prepare.sh`. Enter the ID and the **Payment key** at the two hidden prompts. The script makes a 1 GEL test-mode probe with no card or token. It atomically installs a root-owned 0600 environment file only after signed test-mode verification. A previously configured file will not be overwritten. Preserve its encryption key along with protected configuration backups.
3. Run `sudo bash login.sh`. The script builds the app, verifies test mode, backs up the database, applies migration 0023, checks HTTPS, and starts the test payment reconciliation timer. Check for both UNDA_FLITT_TEST_OK and UNDA_CABINET_OK. If a guard fails, resolve the failure before changing merchant URLs. The existing service, public site and timer are restored if post-switch checks fail. The additive migration stays in place. Do not restore a stale dump over active customer data.
4. Configure the six merchant defaults after HTTPS checks succeed. Keep unrelated settings unchanged.

| Merchant setting | URL |
| --- | --- |
| T&C URL | https://unda.pro/terms |
| Success URL | https://app.unda.pro/payment/success |
| Decline URL | https://app.unda.pro/payment/decline |
| Subscription callback URL | https://app.unda.pro/payment/subscription |
| Server Callback URL | https://app.unda.pro/payment/callback |
| Chargeback Callback URL | https://app.unda.pro/payment/chargeback |

The per-order browser return URL is /payment/result. All three browser destinations ignore client-supplied status and redirect to the signed-in status view. The three server routes accept POST. An unsigned request must fail. New purchases require a signed status and a test marker from Flitt before revealing checkout. Public test credentials are read-only for historical orders. Existing plans, profiles and connections survive the change.

## Hosted verification

Run `sudo bash qa n` to issue two expiring links to the Flitt hosted page. These 1 GEL test orders have no customer workspace. Use only the non-3DS approval and decline fixtures in [Flitt's testing reference](https://docs.flitt.com/api/testing/) on their respective pages. Do not publish or forward these links. Check `sudo bash qa` for the two independently verified statuses and callback delivery.

Run `sudo bash qa r` for one additional 1 GEL test using the encrypted test token. A unique batch constraint prevents duplicate submission. Run `sudo bash qa f` to reverse the approved test operations. Recheck with `sudo bash qa`. Expect a decline, two full reversals, and signed receipts. The script reports UNDA_FLITT_TESTS_OK only when all three have verified callbacks and final status. Test-mode probes without card entry will expire.

If Flitt rejects the renewal with 1059, the merchant lacks permission for rectoken transactions. The subsequent status check can return 1018 for the absent order. Do not resubmit it. Run the refund and status checks for the initial payment. UNDA_FLITT_ONE_TIME_OK confirms the separate one-time flow. A new test batch after authorization must complete a reversed renewal with its processed subscription callback before UNDA will offer or accept renewal consent for this merchant.

## Operations

- A checkbox enables token-based renewal at the selected monthly or annual amount. UNDA controls the schedule via unda-test-payments.timer and the Flitt recurring API. Never enable a second schedule for the same order in Flitt. No token means no automatic renewal. Failed or uncertain orders never extend access. Reconcile by the existing order ID before considering another attempt.
- The first-refund action records the request and stops renewal. Each related purchase is checked individually and uses its own stable reversal ID. Only the gateway's full reversal status counts as confirmation. Legacy public-merchant actions remain simulations.
- Review flitt_test_events rows marked needs_review, including bank disputes. A dispute cannot automatically refund a purchase. Confirm the acquiring bank's chargeback payload and credentials with Flitt before relying on production notifications. Retain only identifiers and outcomes, never raw card or callback data.
- Monitor unda-test-payments.timer and the last result of unda-test-payments.service. If the merchant leaves test mode, disable sandbox checkout and stop the timer before any live migration. Do not repurpose sandbox orders, entitlements or saved tokens for live billing.
- Independent tests use an isolated PostgreSQL schema and mock Flitt responses. Run `node --import tsx --test tests/checkout.integration.test.mts tests/flitt-merchant.integration.test.mts` with a dedicated test DATABASE_URL. No test should require production credentials.
