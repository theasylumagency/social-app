-- A read-only ledger of real payment attempts. No checkout links, personal
-- offer codes, sandbox transactions, card data or complimentary access.
CREATE VIEW payment_history AS
 SELECT p.id, o.workspace_id, p.provider, p.created_at,
        CASE WHEN o.catalog_amount IS NULL THEN 'offer'
             WHEN o.parent_plan_id IS NULL THEN 'plan' ELSE 'upgrade' END AS kind,
        o.amount, o.plan, NULL::integer AS quantity,
        CASE WHEN o.status='refund_pending' AND p.state='approved' THEN 'refund_pending'
             WHEN o.status='review' AND p.state IN ('approved','partial') THEN 'review'
             WHEN o.status='revoked' AND p.state='pending' THEN 'cancelled'
             ELSE p.state END AS state
   FROM offer_payments p JOIN personal_offers o ON o.id=p.offer_id
  WHERE o.amount>0
 UNION ALL
 SELECT id, workspace_id, provider, created_at, 'credits', amount, NULL::text, quantity, state
   FROM live_credit_orders;
