INSERT INTO platform_settings (key, value)
VALUES ('follow_cache_days', '30')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE follow_checks (
  base_id uuid NOT NULL REFERENCES bases(id) ON DELETE CASCADE,
  x_user_id text NOT NULL,
  follows boolean NOT NULL,
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (base_id, x_user_id)
);
