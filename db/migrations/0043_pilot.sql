-- A local pilot subscription is never a gateway order. Its amount is the
-- simulated plan price, with no payment, card, or external transaction ID.
ALTER TABLE sandbox_checkouts DROP CONSTRAINT sandbox_checkouts_merchant_id_check,
  ADD CONSTRAINT sandbox_checkouts_merchant_id_check CHECK (
    merchant_id ~ '^[0-9]{5,12}$' OR (
      merchant_id='pilot' AND id ~ '^pilot-[a-f0-9-]{36}$' AND state='approved'
      AND NOT save_card AND pid='' AND url IS NULL AND token_box IS NULL AND token_source IS NULL
      AND replaces IS NULL AND renewal_of IS NULL AND refund_sent_at IS NULL
      AND cycle_start IS NOT NULL AND cycle_end IS NOT NULL AND cycle_end>cycle_start
      AND checked_at IS NOT NULL AND access_plan IS NOT NULL AND access_period IS NOT NULL
    )
  );
