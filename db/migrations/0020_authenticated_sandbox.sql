-- Test payments give no entitlement in workspace_subscriptions.
CREATE TABLE sandbox_checkouts (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  plan text NOT NULL CHECK (plan IN ('solo','studio','agency')),
  period text NOT NULL CHECK (period IN ('month','year')),
  amount integer NOT NULL CHECK (amount > 0),
  pid text NOT NULL DEFAULT '',
  url text,
  state text NOT NULL CHECK (state IN ('created','processing','approved','declined','expired','reversed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz
);
CREATE INDEX sandbox_checkout_history ON sandbox_checkouts(workspace_id,created_at DESC);
CREATE UNIQUE INDEX sandbox_checkout_active ON sandbox_checkouts(workspace_id)
  WHERE state IN ('created','processing','approved');
CREATE TABLE sandbox_drafts (
  workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  website text NOT NULL CHECK (length(website) <= 250),
  notes text NOT NULL CHECK (length(notes) <= 1400),
  updated_at timestamptz NOT NULL DEFAULT now()
);
