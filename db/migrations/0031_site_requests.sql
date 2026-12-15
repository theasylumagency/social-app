-- Customer requests go to a manual review queue. A test checkout cannot order
-- technical work, publish a site, charge a customer or grant analytics access.
CREATE TABLE cabinet_site_requests (
  id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{64}$'),
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  brand_name text NOT NULL CHECK (length(brand_name) BETWEEN 1 AND 100),
  site_state text NOT NULL CHECK (site_state IN ('none','building','existing')),
  site_host text NOT NULL DEFAULT '' CHECK (length(site_host)<=253),
  plan text NOT NULL CHECK (plan IN ('solo','studio','agency')),
  period text NOT NULL CHECK (period IN ('month','year')),
  cycle_start timestamptz NOT NULL,
  kind text NOT NULL CHECK (kind IN ('site','campaign','analytics','estimate')),
  note text NOT NULL DEFAULT '' CHECK (length(note)<=800),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','working','completed','withdrawn','closed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (kind NOT IN ('site','campaign') OR (plan='solo' AND period='year')),
  CHECK (kind<>'site' OR site_state='none'),
  CHECK (kind NOT IN ('campaign','analytics') OR site_state='existing')
);

-- Upgrades can change the checkout ID but retain the billing cycle. Archiving a
-- brand must not create a second included site within the same paid year.
CREATE UNIQUE INDEX cabinet_one_annual_site ON cabinet_site_requests(workspace_id,cycle_start)
  WHERE kind IN ('site','campaign') AND status IN ('pending','working','completed');
CREATE UNIQUE INDEX cabinet_open_site_request ON cabinet_site_requests(workspace_id,brand_id,kind)
  WHERE status IN ('pending','working');
CREATE INDEX cabinet_site_request_history ON cabinet_site_requests(workspace_id,brand_id,kind,created_at DESC);
CREATE INDEX cabinet_site_request_queue ON cabinet_site_requests(created_at) WHERE status IN ('pending','working');
