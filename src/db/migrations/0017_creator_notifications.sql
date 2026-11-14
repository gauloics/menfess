CREATE TABLE IF NOT EXISTS creator_notification_settings (
  sender_id uuid PRIMARY KEY REFERENCES senders(id) ON DELETE CASCADE,
  channel text NOT NULL DEFAULT 'none',
  x_dm_optin_at timestamptz,
  x_dm_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS creator_notif_channel_idx ON creator_notification_settings (channel);
