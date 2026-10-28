CREATE TYPE base_status AS ENUM ('draft', 'active', 'paused', 'disabled');
CREATE TYPE x_token_status AS ENUM ('missing', 'valid', 'expired', 'revoked', 'mismatch');
CREATE TYPE telegram_status AS ENUM ('missing', 'ok', 'webhook_fail');
CREATE TYPE sender_channel AS ENUM ('x', 'telegram');
CREATE TYPE submission_status AS ENUM (
  'received', 'rejected', 'queued', 'publishing',
  'published', 'failed', 'cancelled', 'deleted'
);
CREATE TYPE filter_scope AS ENUM ('global', 'base');
CREATE TYPE filter_kind AS ENUM ('word', 'pattern');
CREATE TYPE session_kind AS ENUM ('admin', 'sender');

CREATE TABLE admins (
  id uuid PRIMARY KEY,
  x_user_id text UNIQUE,
  telegram_user_id bigint UNIQUE,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bases (
  id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  slug_locked_at timestamptz,
  name text NOT NULL,
  tagline text,
  handle_x text NOT NULL,
  x_user_id text,
  x_username text,
  rules_text text NOT NULL DEFAULT '',
  status base_status NOT NULL DEFAULT 'draft',
  is_listed boolean NOT NULL DEFAULT false,
  kill_switch boolean NOT NULL DEFAULT false,
  auto_publish boolean NOT NULL DEFAULT true,
  min_interval_sec integer NOT NULL DEFAULT 45,
  max_per_hour integer NOT NULL DEFAULT 40,
  max_per_day integer NOT NULL DEFAULT 300,
  quota_per_sender_hour integer NOT NULL DEFAULT 3,
  quota_per_sender_day integer NOT NULL DEFAULT 8,
  reject_urls boolean NOT NULL DEFAULT true,
  min_chars integer NOT NULL DEFAULT 10,
  max_chars integer NOT NULL DEFAULT 250,
  prefix text NOT NULL DEFAULT '',
  suffix text NOT NULL DEFAULT '',
  max_mentions integer NOT NULL DEFAULT 2,
  max_hashtags integer NOT NULL DEFAULT 3,
  duplicate_window_hours integer NOT NULL DEFAULT 48,
  collapse_whitespace boolean NOT NULL DEFAULT true,
  telegram_bot_username text,
  telegram_bot_user_id bigint,
  last_published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bases_handle_x_fmt CHECK (handle_x ~ '^[a-z0-9_]{1,15}$'),
  CONSTRAINT bases_slug_fmt CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  CONSTRAINT bases_interval_chk CHECK (min_interval_sec BETWEEN 10 AND 3600),
  CONSTRAINT bases_chars_chk CHECK (min_chars >= 1 AND max_chars >= min_chars AND max_chars <= 280)
);

CREATE TABLE base_credentials (
  base_id uuid PRIMARY KEY REFERENCES bases(id) ON DELETE CASCADE,
  x_token_status x_token_status NOT NULL DEFAULT 'missing',
  x_access_token_enc bytea,
  x_refresh_token_enc bytea,
  x_token_expires_at timestamptz,
  x_connected_at timestamptz,
  telegram_status telegram_status NOT NULL DEFAULT 'missing',
  telegram_bot_token_enc bytea,
  telegram_webhook_secret text,
  telegram_connected_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE filter_rules (
  id uuid PRIMARY KEY,
  scope filter_scope NOT NULL,
  base_id uuid REFERENCES bases(id) ON DELETE CASCADE,
  kind filter_kind NOT NULL,
  value text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT filter_rules_scope_chk CHECK (
    (scope = 'global' AND base_id IS NULL)
    OR (scope = 'base' AND base_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX filter_rules_uniq
  ON filter_rules (scope, COALESCE(base_id, '00000000-0000-0000-0000-000000000000'), kind, lower(value));

CREATE TABLE senders (
  id uuid PRIMARY KEY,
  channel sender_channel NOT NULL,
  subject_hash bytea NOT NULL,
  banned_at timestamptz,
  ban_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, subject_hash)
);

CREATE TABLE sender_base_bans (
  sender_id uuid NOT NULL REFERENCES senders(id) ON DELETE CASCADE,
  base_id uuid NOT NULL REFERENCES bases(id) ON DELETE CASCADE,
  banned_at timestamptz NOT NULL DEFAULT now(),
  reason text,
  PRIMARY KEY (sender_id, base_id)
);

CREATE TABLE submissions (
  id uuid PRIMARY KEY,
  base_id uuid NOT NULL REFERENCES bases(id),
  sender_id uuid NOT NULL REFERENCES senders(id),
  body text NOT NULL,
  body_norm text NOT NULL,
  body_hash bytea NOT NULL,
  status submission_status NOT NULL DEFAULT 'received',
  error_code text,
  error_detail text,
  x_post_id text UNIQUE,
  retry_count integer NOT NULL DEFAULT 0,
  publishing_at timestamptz,
  published_at timestamptz,
  failed_at timestamptz,
  cancelled_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT submissions_body_len CHECK (char_length(body) BETWEEN 1 AND 1000)
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  kind session_kind NOT NULL,
  token_hash bytea NOT NULL UNIQUE,
  admin_id uuid REFERENCES admins(id) ON DELETE CASCADE,
  sender_id uuid REFERENCES senders(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sessions_actor_chk CHECK (
    (kind = 'admin' AND admin_id IS NOT NULL AND sender_id IS NULL)
    OR (kind = 'sender' AND sender_id IS NOT NULL AND admin_id IS NULL)
  )
);

CREATE TABLE admin_audit_log (
  id uuid PRIMARY KEY,
  admin_id uuid REFERENCES admins(id),
  base_id uuid REFERENCES bases(id),
  action text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX bases_listed_active_idx
  ON bases (slug) WHERE status = 'active' AND is_listed = true;

CREATE INDEX submissions_queue_idx
  ON submissions (base_id, created_at)
  WHERE status = 'queued';

CREATE UNIQUE INDEX submissions_publishing_one_per_base
  ON submissions (base_id)
  WHERE status = 'publishing';

CREATE INDEX submissions_quota_idx
  ON submissions (sender_id, base_id, created_at)
  WHERE status NOT IN ('rejected', 'cancelled');

CREATE INDEX submissions_dup_idx
  ON submissions (base_id, body_hash, created_at)
  WHERE status NOT IN ('rejected', 'cancelled');

CREATE INDEX submissions_sender_lookup_idx
  ON submissions (sender_id, created_at DESC);

CREATE INDEX filter_rules_lookup_idx
  ON filter_rules (base_id, enabled) WHERE enabled = true;
