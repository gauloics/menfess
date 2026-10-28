ALTER TABLE admins ADD COLUMN x_username text;
ALTER TABLE admins ADD COLUMN x_access_token_enc bytea;
ALTER TABLE admins ADD COLUMN x_refresh_token_enc bytea;
ALTER TABLE admins ADD COLUMN x_token_expires_at timestamptz;
