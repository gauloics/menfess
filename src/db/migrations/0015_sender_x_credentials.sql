CREATE TABLE IF NOT EXISTS sender_x_credentials (
  sender_id uuid PRIMARY KEY REFERENCES senders(id) ON DELETE CASCADE,
  x_user_id text NOT NULL,
  x_username text,
  x_access_token_enc bytea NOT NULL,
  x_refresh_token_enc bytea,
  x_token_expires_at timestamptz,
  scope text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sender_x_credentials_user_id_idx ON sender_x_credentials (x_user_id);

