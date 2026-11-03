CREATE TABLE platform_settings (
  key text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO platform_settings (key, value) VALUES ('unlink_grace_hours', '72');

CREATE TABLE account_detaches (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel text NOT NULL,
  execute_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX account_detaches_account_idx ON account_detaches (account_id);
