ALTER TABLE bases ALTER COLUMN auto_publish SET DEFAULT false;
UPDATE bases SET auto_publish = false;

ALTER TABLE bases ADD COLUMN activity_subscription_id text;

ALTER TABLE submissions ADD COLUMN admin_chat_id bigint;
ALTER TABLE submissions ADD COLUMN admin_message_id integer;
