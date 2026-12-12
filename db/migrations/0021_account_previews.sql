-- Trial-only controls. A local simulation must never become a provider transaction.
ALTER TABLE sandbox_checkouts
  ADD COLUMN demo_expired_at timestamptz,
  ADD COLUMN demo_refund_at timestamptz,
  ADD COLUMN demo_renew boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX sandbox_checkout_open ON sandbox_checkouts(workspace_id)
  WHERE state IN ('created','processing','approved') AND demo_refund_at IS NULL AND demo_expired_at IS NULL;
DROP INDEX sandbox_checkout_active;

CREATE TABLE business_previews (
  id uuid PRIMARY KEY,
  workspace_id text REFERENCES workspaces(id) ON DELETE CASCADE,
  domain text NOT NULL,
  snapshot jsonb NOT NULL,
  source text NOT NULL CHECK(source IN ('guest','bonus')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,domain),
  CHECK(source='guest' OR workspace_id IS NOT NULL)
);
CREATE TABLE preview_visits (
  browser_hash text PRIMARY KEY,
  network_hash text NOT NULL,
  pending_id uuid UNIQUE REFERENCES business_previews(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX preview_expiry ON preview_visits(expires_at);
CREATE INDEX preview_network ON preview_visits(network_hash,expires_at);
CREATE INDEX preview_guest_expiry ON business_previews(created_at) WHERE workspace_id IS NULL;
