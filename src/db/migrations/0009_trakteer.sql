CREATE TABLE pay_codes (
  code text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pay_codes_account_idx ON pay_codes (account_id);

CREATE TABLE trakteer_orders (
  order_id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id),
  quantity integer NOT NULL,
  credits integer NOT NULL,
  support_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
