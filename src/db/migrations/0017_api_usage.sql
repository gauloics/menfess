CREATE TABLE IF NOT EXISTS api_usage (
  id uuid PRIMARY KEY,
  provider text NOT NULL,
  operation text NOT NULL,
  units integer NOT NULL DEFAULT 0,
  unit_micros integer NOT NULL DEFAULT 0,
  cost_micros integer NOT NULL DEFAULT 0,
  http_status integer,
  detail text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_usage_created_idx ON api_usage (created_at DESC);
CREATE INDEX IF NOT EXISTS api_usage_operation_created_idx ON api_usage (operation, created_at DESC);
