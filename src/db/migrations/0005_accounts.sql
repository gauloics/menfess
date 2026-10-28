CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  credits integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE senders ADD COLUMN account_id uuid REFERENCES accounts(id);

DO $$
DECLARE rec RECORD;
  acc uuid;
BEGIN
  FOR rec IN SELECT id FROM senders WHERE account_id IS NULL LOOP
    acc := gen_random_uuid();
    INSERT INTO accounts (id) VALUES (acc);
    UPDATE senders SET account_id = acc WHERE id = rec.id;
  END LOOP;
END $$;

CREATE INDEX senders_account_idx ON senders (account_id);

CREATE TABLE link_codes (
  code text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
