-- Tools akun X dihapus. Base menfess tetap memakai kredit, tautan akun, dan Telegram.
DROP TABLE IF EXISTS saveability_audits;
DROP TABLE IF EXISTS creator_ai_generations;
DROP TABLE IF EXISTS creator_ai_personas;
DROP TABLE IF EXISTS creator_notification_settings;
DROP TABLE IF EXISTS creator_follower_events;
DROP TABLE IF EXISTS creator_metric_snapshots;
DROP TABLE IF EXISTS currency_transactions;
DROP TABLE IF EXISTS sender_x_credentials;

ALTER TABLE accounts DROP COLUMN IF EXISTS points;

DELETE FROM platform_settings
WHERE key LIKE 'unfollow_sub:%'
   OR key LIKE 'bot_chat_sub:%'
   OR key LIKE 'bot_dm_sub:%'
   OR key LIKE 'pricing:unfollow%'
   OR key IN ('x_bot_bearer_token', 'x_chat_keys_b64', 'x_chat_key_version');
