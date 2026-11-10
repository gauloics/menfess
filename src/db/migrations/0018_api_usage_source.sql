ALTER TABLE api_usage ADD COLUMN IF NOT EXISTS source text;

CREATE INDEX IF NOT EXISTS api_usage_source_created_idx ON api_usage (source, created_at DESC);
