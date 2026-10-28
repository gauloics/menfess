ALTER TABLE oauth_states ADD COLUMN sender_id uuid REFERENCES senders(id) ON DELETE CASCADE;
