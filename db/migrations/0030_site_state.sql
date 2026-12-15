-- An omitted domain is not proof that the business has no site.
ALTER TABLE brand_profiles ADD COLUMN site_state text NOT NULL DEFAULT 'unknown'
  CHECK (site_state IN ('unknown','existing','building','none'));
UPDATE brand_profiles SET site_state='existing' WHERE website<>'';
