# Google Analytics access for UNDA Social

The production cabinet is at [app.unda.pro](https://app.unda.pro). Google sign-in, the optional Google Analytics connection and Flitt billing have separate release decisions. Keep the existing Google OAuth client and encryption material so confirmed connections stay readable. Do not change `BILLING_MODE` to publish OAuth. A future change to billing must also address the cabinet's current subscription checks.

## Verified configuration as of 20 December 2026

Google has verified the brand and the read-only Analytics grant on `unda-ai`. The audience is external and publication is in production. A user can sign in without granting Analytics access. Only a verified owner with an active paid plan and a matching website may connect a stream or read reports. The owner may remove an existing connection after their plan expires.

The Analytics callback and actions no longer check Flitt's test flag. The cabinet itself still uses `verified()` and `orders()` in `src/app/_server/sandbox.ts`, and Analytics checks the current approved period in `sandbox_checkouts`. The legacy `workspace_subscriptions` table stores simulated purchases. A live billing release must migrate these entitlement checks together and exclude historical test purchases.

For the next release, verify regular sign-in and separate GA consent with a non-tester. Check one previously connected stream and reconnect only if Google asks for consent. Existing authorizations issued during testing can still expire.

## Review preparation

1. Confirm the selected Google Cloud project is `unda-ai`. Check [Branding](https://console.cloud.google.com/auth/branding?project=unda-ai), [Audience](https://console.cloud.google.com/auth/audience?project=unda-ai), [Data Access](https://console.cloud.google.com/auth/scopes?project=unda-ai) and [Verification Center](https://console.cloud.google.com/auth/verification?project=unda-ai). Confirm a monitored developer contact and support address. The public brand and consent screen should be recognizable as the same service.
2. Confirm control of `unda.pro` with a project owner or editor in [Search Console](https://search.google.com/search-console). For a domain verification, keep the issued DNS TXT record in place. Preserve all unrelated records.
3. Check the public [homepage](https://unda.pro/), [feature description](https://unda.pro/social/#website), [privacy policy](https://unda.pro/privacy#part-9) and [terms](https://unda.pro/terms). Use `https://unda.pro/privacy` and `https://unda.pro/terms` for the policy links. Recheck the disclosure against the live screens and actual data handling, including temporary stream discovery, tag matching, storage, deletion and Google revocation.
4. Confirm the existing callbacks `https://app.unda.pro/api/auth/callback/google` for sign-in and `https://app.unda.pro/cabinet/brand` for GA4. Analytics is requested only after the user chooses to connect it. Check the OAuth client for obsolete redirects before submitting. Do not grant write permissions.
5. Prepare a video with a dedicated demonstration account, property and domain. Show the English Google consent interface, the address bar displaying the OAuth client ID, and the actual use of each requested permission. Hide unrelated accounts, tokens and customer data. Upload as unlisted to YouTube only after approval. Provide reviewer access instructions without embedding credentials in the repository.
6. Complete brand verification and publication as prompted by Google. Track brand approval separately from sensitive-scope review. Confirm authorization to change the audience and submit for verification before taking those actions. The transition to In production can expose unverified consent and a user cap while review is incomplete. Do not announce general availability until access has been approved and verified with a non-tester.

## Proposed justification for analytics.readonly

UNDA Social lets an authenticated brand manager optionally connect a GA4 web stream to their own brand. We use the Analytics Admin API to list the user's accessible properties and find web streams for the brand's domain. We compare their Measurement IDs with tags visible on the public homepage and ask the user to confirm the stream. We also let the user check that saved stream again. We use the Analytics Data API to display aggregate sessions, social-channel sessions, engaged sessions, and recorded lead and purchase events for the selected stream, hostname and reporting dates. Sign-in scopes cannot read Analytics stream metadata or reports. The analytics.readonly scope permits both read operations without allowing edits. The user can disconnect at any time. UNDA does not use this data to train models or target ads.

## Recording sequence and release checks

1. Show the public product and privacy links, sign in, select the demonstration brand and open Connections → Website and analytics.
2. Start the Google connection. Show the separate read-only consent and the account choice. Show the picker, the tag evidence and explicit confirmation. Show how a user can choose manually if the page has no readable tag. A match indicates configuration only.
3. Show the selected stream, check its tag, then compare the same date range on Overview and Results. Show a different range. Verify the difference between zero and unavailable metrics. Show disconnect on the demonstration brand and the Google permissions link. Confirm ordinary Google login still works.
4. Once approved, test with a fresh non-tester and recheck an existing grant after seven days. Existing test grants may require new consent. Review the test-only text in `src/app/cabinet/website.tsx`, `src/app/cabinet/site-benefit.tsx`, `scripts/public/offer.mjs` and `scripts/public/policies.mjs`. Update both live public HTML and the app through a tested release. The original public transform expects pre-offer HTML. Preserve the payment disclosures.
5. Monitor the Verification Center and the project's contact mailbox. Keep demonstration material current if the interface or permissions change.

## Google references

- [Audience and user limits](https://support.google.com/cloud/answer/15549945?hl=en)
- [Brand, sensitive scope and demonstration requirements](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)
- [Web stream measurement ID](https://developers.google.com/analytics/devguides/config/admin/v1/rest/v1beta/properties.dataStreams#WebStreamData)
