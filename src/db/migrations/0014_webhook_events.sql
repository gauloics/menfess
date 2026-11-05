CREATE TABLE IF NOT EXISTS webhook_events (
  id uuid PRIMARY KEY,
  source text NOT NULL,
  event_type text,
  external_event_id text,
  payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'received',
  error text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS webhook_events_source_created_idx ON webhook_events (source, created_at DESC);
CREATE INDEX IF NOT EXISTS webhook_events_external_id_idx ON webhook_events (external_event_id);
CREATE INDEX IF NOT EXISTS webhook_events_status_idx ON webhook_events (status);

