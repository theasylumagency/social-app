# Website and Analytics assistance queue

These requests are for manual review. A test payment, a submitted form or a status change does not authorize paid work, site publication or analytics access. No customer email is sent by the form.

## Read the queue

An administrator listed in `UNDA_ADMIN_EMAILS` sees the queue at `/admin` and moves a request from there: start, complete or close. Each change is atomic, is recorded in `admin_actions`, and has no effect if the customer has already withdrawn. The customer sees the new status in the cabinet and receives no email.

Without the admin, use an authorized database session on the UNDA server. The following read-only query lists requests waiting for review and those already being handled. Keep customer notes and contact details in this internal workflow.

```sql
BEGIN READ ONLY;
SELECT r.id, r.created_at, r.status, r.kind, r.brand_name, r.site_host, r.plan,
       r.period, r.note, u.email AS contact,
       CASE
         WHEN p.archived THEN 'archived'
         WHEN p.name <> r.brand_name OR p.site_state <> r.site_state THEN 'review profile'
         WHEN s.id IS NULL THEN 'check subscription'
         ELSE 'check current scope'
       END AS review
FROM cabinet_site_requests r
JOIN workspaces w ON w.id = r.workspace_id AND w.owner_user_id = r.owner_id
JOIN auth_user u ON u.id = w.owner_user_id
JOIN brands b ON b.workspace_id = w.id AND b.id = r.brand_id
JOIN brand_profiles p ON p.brand_id = b.id
LEFT JOIN sandbox_checkouts s ON s.workspace_id = w.id
  AND s.state = 'approved' AND s.demo_refund_at IS NULL AND s.demo_expired_at IS NULL
  AND s.refund_requested_at IS NULL AND s.cycle_start <= now() AND s.cycle_end > now()
  AND date_trunc('milliseconds',s.cycle_start) = r.cycle_start
WHERE r.status IN ('pending','working')
ORDER BY r.created_at,r.id;
COMMIT;
```

## Review before work

- Compare the original site host and brand with the current profile. Confirm subscription, scope, owner approval and any separately priced work.
- An annual prepaid Single cycle offers one informational site (`site`) or, by agreement, a campaign page (`campaign`). These share a slot across all brands, including archived ones. A completed project consumes the slot for that cycle.
- `analytics` requests ask for setup guidance and never provide account access. `estimate` requests ask for an individual proposal. Neither consumes the included project.
- Customers can withdraw a `pending` request. When authorized to begin work, an operator must atomically transition the matching ID from `pending` to `working`, update `updated_at` and verify one row changed. If the customer has already withdrawn, stop. Show `completed` only once delivered. `closed` releases the slot when the project will not proceed. The admin does this for you; by hand, apply the same conditions.
