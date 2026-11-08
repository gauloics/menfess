CREATE TABLE IF NOT EXISTS creator_metric_snapshots (
  id uuid PRIMARY KEY,
  sender_id uuid NOT NULL REFERENCES senders(id) ON DELETE CASCADE,
  x_user_id text NOT NULL,
  followers_count integer NOT NULL DEFAULT 0,
  following_count integer NOT NULL DEFAULT 0,
  tweet_count integer NOT NULL DEFAULT 0,
  listed_count integer NOT NULL DEFAULT 0,
  like_count integer NOT NULL DEFAULT 0,
  active_follower_count integer,
  snapshot_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS creator_metric_snapshots_sender_date_idx ON creator_metric_snapshots (sender_id, snapshot_date);
CREATE INDEX IF NOT EXISTS creator_metric_snapshots_user_idx ON creator_metric_snapshots (x_user_id, snapshot_date DESC);

CREATE TABLE IF NOT EXISTS creator_follower_events (
  id uuid PRIMARY KEY,
  sender_id uuid NOT NULL REFERENCES senders(id) ON DELETE CASCADE,
  x_user_id text NOT NULL,
  event_type text NOT NULL,
  target_user_id text NOT NULL,
  target_username text,
  target_display_name text,
  target_avatar_url text,
  is_mutual boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS creator_follower_events_sender_idx ON creator_follower_events (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS creator_follower_events_target_idx ON creator_follower_events (target_user_id);

