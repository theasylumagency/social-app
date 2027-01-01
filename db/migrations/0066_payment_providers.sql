-- All orders predating this migration used BOG. The default also keeps
-- a prior release able to write during a rolling cutover or rollback.
ALTER TABLE offer_payments ADD COLUMN provider text NOT NULL DEFAULT 'bog'
  CHECK (provider ~ '^[a-z][a-z0-9_]{0,31}$');
