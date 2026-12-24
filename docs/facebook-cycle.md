# UNDA Social · Facebook Page publishing

## Reviewer walkthrough

1. Open https://app.unda.pro/beta/login and sign in with the separate review credentials supplied in App Review. No customer account, subscription, payment or invitation is needed.
2. Select **Connect Facebook Page** and **Continue to Facebook**. Sign in to Facebook with a user who can create content on a test Page owned by their test business. Select that current business and Page. Review the requested permissions and confirm.
3. On return to UNDA, verify the Page name, ID and business portfolio, then choose **Connect this Page**. The reviewer workspace cannot select the operator's own portfolio or Page.
4. Choose **Create a post**, enter text and optionally attach one still image. Choose **Preview post**. This creates a draft in UNDA. **Edit draft** creates a new preview. Nothing has been sent to the Page yet.
5. Only on a Page where a public test post is appropriate, choose **Publish publicly now**. This is a real Facebook Page post. The app has no scheduling, ads or background publishing enabled in this flow.
6. On **Results**, open the post using **View on Facebook**. Select **Refresh results** to read the latest aggregate counters for this post. A dash means the counter was unavailable. An explicit zero appears as 0.
7. To authorize changed permissions, use **Connections** and **Renew access**. Select the same Page. Cancelling preserves the current connection and saved posts.
8. Open **Connections**, choose **Disconnect Page** and **Confirm disconnect**. Sign out. The reviewer session ends and its temporary workspace is removed. Disconnecting does not delete the Facebook post or revoke the user's original Meta authorization. Those are controlled on Facebook.

## Permissions used by this cycle

- `pages_show_list` identifies Pages associated with the current user and their assigned tasks.
- `business_management` reads the business portfolio, its owned Pages and, when needed, business assignments. UNDA does not edit businesses or assign roles.
- `pages_read_engagement` verifies Page identity and reads the selected post and available share count.
- `pages_read_user_content` permits the reactions and comments count requests. UNDA requests only the two summaries with a row limit of zero. No comment texts, authors, individual reactions or deletion actions are requested.
- `pages_manage_posts` creates one reviewed text or single-photo Page post on explicit confirmation. UNDA does not edit or delete existing posts.
- `read_insights` reads available lifetime post views and unique viewer counts. No individual viewer list is requested.

## Operating the closed beta

The member workflow is restricted to a configured owner, brand, business and Page. Publication also requires an active subscription. Reviewer credentials have an independent expiry and a separate workspace per login. Page credentials are encrypted. The Page ID and draft ID are bound to the final confirmation. If delivery is uncertain, check Facebook before investigating further. There is no automatic resubmission or fallback to another publishing service.

The browser entry points are Connections, Posts and Results in the cabinet. The server returns no cached pages, access tokens or upstream error payloads. Diagnostics contain status counters and fixed error labels only. The beta deployment probes exercise sign-in, OAuth cancellation and replay, isolation and sign-out without contacting Facebook or creating a post.
