CREATE TABLE instant_detach_requests (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  initiator_sender_id uuid NOT NULL REFERENCES senders(id) ON DELETE CASCADE,
  leaving_sender_id uuid NOT NULL REFERENCES senders(id) ON DELETE CASCADE,
  target_channel text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  telegram_chat_id bigint,
  telegram_message_id integer,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX instant_detach_account_status_idx ON instant_detach_requests (account_id, status);
