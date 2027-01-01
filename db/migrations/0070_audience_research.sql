-- A connection can carry one bounded research snapshot. Existing links stay
-- empty until researched, and removing a link also removes its snapshot.
ALTER TABLE ad_connections
  ADD COLUMN audience_research jsonb,
  ADD CONSTRAINT ad_connections_audience_research_check CHECK (
    audience_research IS NULL OR (
      jsonb_typeof(audience_research) = 'object'
      AND octet_length(audience_research::text) <= 65536
    )
  );
