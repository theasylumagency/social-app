# UNDA • Google OAuth review

Google had already verified the UNDA brand when it approved `analytics.readonly` for `unda-ai` on 20 December 2026. The project is **External / In production**. The submission and demo material prepared on 17–18 December is retained below for future reviews.

## Current configuration

- Google Search Console verified the domain property [unda.pro](https://search.google.com/search-console?resource_id=sc-domain%3Aunda.pro) for the existing Google Cloud project owner. Retain the verification TXT record at the domain root (TTL 3600). Hostinger shows the original 23 DNS records and one additional TXT record.
- [Branding](https://console.cloud.google.com/auth/branding?project=unda-ai) now uses **UNDA**, [home](https://unda.pro/), [privacy](https://unda.pro/privacy) and [terms](https://unda.pro/terms). The public home page links to both policies. The square PNG in this folder is the cabinet mark exported from `public/account-mark.svg` at 120×120. Check the logo on the saved branding screen before submitting.
- [Data Access](https://console.cloud.google.com/auth/scopes?project=unda-ai) lists `openid`, `userinfo.email` and `userinfo.profile` for sign-in. Only `analytics.readonly` is sensitive. No restricted scopes were selected. Adding the declarations did not change what the app requests.
- [Audience](https://console.cloud.google.com/auth/audience?project=unda-ai) is External / In production. [Verification Center](https://console.cloud.google.com/auth/verification?project=unda-ai) confirms brand and data access verification. Sign-in and reading Analytics remain separate grants. The approval covers no write scopes.
- The OAuth callback and Analytics requests use verified sessions and the brand owner's active plan. The existing cabinet still reads approved access periods from `sandbox_checkouts`. Before changing billing mode, migrate the cabinet and its entitlement checks together. Do not treat historical test approvals as live purchases.

## Copy for the analytics.readonly justification

UNDA Social requests analytics.readonly only when a brand owner chooses to connect Google Analytics 4. Sign-in alone cannot read Analytics metadata or reports. We use the Analytics Admin API to find web streams for the brand's domain among properties the user can access. We compare Measurement IDs with the public homepage tag to suggest a stream. The user confirms the selection and can recheck the tag later. The Analytics Data API then returns aggregate sessions, engaged sessions, sessions from social channels and recorded lead and purchase event counts for the confirmed stream, host and dates. Read-only access supports both APIs without permission to edit Analytics. We encrypt the refresh token and delete it on disconnect. We do not use Analytics data for ad targeting or model training.

## Recording plan

Use a dedicated demonstration brand with an active subscription, real test traffic, its own domain and matching GA4 web stream. Use an isolated browser profile with only the demo Google account. Show Google in English. Prepare English captions for the Georgian controls. Do not record other accounts, callback codes, tokens, customer data or payment details. Keep the OAuth client ID visible on the Google consent screen.

| Time | Record | English narration |
| --- | --- | --- |
| 0:00–0:15 | [Product](https://unda.pro/social/#website), [privacy §9](https://unda.pro/privacy#part-9), sign in with Google | UNDA Social helps a brand owner compare website and social results. Sign-in identifies the user. The owner can use UNDA without granting Analytics access. |
| 0:15–0:30 | [კავშირები](https://app.unda.pro/cabinet?tab=connections#website) → რა ინფორმაციას ვკითხულობთ? → Google Analytics-ის დაკავშირება | Here the owner can review what UNDA will read and start a separate Analytics connection. |
| 0:30–0:50 | English Google consent, app name, client ID and permission | The owner chooses the account and grants read-only Analytics access. UNDA cannot edit the property. |
| 0:50–1:10 | კოდი ემთხვევა → დაკავშირება → ტეგის შემოწმება | We compare the public tag to streams on the same domain. The owner confirms one stream. A tag match alone does not prove that events are arriving. |
| 1:10–1:35 | მიმოხილვა → შედეგები → ვებსაიტის შედეგები, 7 and 30 days | These reports use the confirmed web stream. Social visits are a subset of total visits. Lead and purchase counts cover all channels. A dash denotes unavailable data. |
| 1:35–1:55 | On the demonstration brand, კავშირის მართვა → Google Analytics-ის გათიშვა. Show the Google permissions link and sign-in again. | Disconnecting removes the saved connection and encrypted refresh token from UNDA. Users can also revoke access in Google. They can still sign in. |

## Archived review checklist (17 December)

1. Review the proposed Georgian notice in `scripts/public/policies.mjs`. To preview the change on an existing webplan HTML copy, run `node scripts/public/google-privacy.mjs INPUT_HTML NEW_HTML`. Run `UNDA_WEBPLAN_PRIVACY=INPUT_HTML node --test tests/google-privacy.test.mjs` on the unmodified file. This script writes a separate preview and never deploys it. Check both the app and the public privacy page after an approved release.
2. Confirm the support inbox, the saved logo if used, both OAuth callbacks and a reproducible reviewer path. A brand-new free account cannot access the GA4 button. Arrange a demonstration workspace without sharing production credentials. Check access before sending any reviewer instructions.
3. Review with the owner before changing the audience, submitting any verification request or sharing footage. In Testing the Verification Center has no submission step. Follow Google's brand review and publication prompts before requesting sensitive-scope review. Publishing the app alone can still leave an unverified-app warning. Upload the reviewed demo to YouTube as unlisted only after approval. Enter the real video URL in the [Verification Center](https://console.cloud.google.com/auth/verification?project=unda-ai).
4. After approval check a non-tester and the existing connection, including refresh beyond seven days. Retire testing-only language on the website and in the app only when appropriate.

[Verification instructions](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) · [Audience](https://support.google.com/cloud/answer/15549945?hl=en) · [Data policy](https://developers.google.com/terms/api-services-user-data-policy)
