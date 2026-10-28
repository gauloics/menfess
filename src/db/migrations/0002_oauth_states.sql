CREATE TABLE oauth_states (
  id uuid PRIMARY KEY,
  purpose text NOT NULL,
  state text NOT NULL UNIQUE,
  code_verifier text NOT NULL,
  return_to text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
