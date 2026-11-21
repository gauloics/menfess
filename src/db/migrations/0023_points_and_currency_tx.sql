-- Menambahkan kolom points ke tabel accounts dan tabel currency_transactions
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS points integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS currency_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  currency text NOT NULL,
  amount integer NOT NULL,
  action text NOT NULL,
  reference_id text,
  metadata jsonb,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS currency_tx_account_idx ON currency_transactions(account_id);
