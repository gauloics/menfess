-- Remove legacy sample/seed unfollower events (e.g. Citra Kirana)
DELETE FROM creator_follower_events 
WHERE target_display_name ILIKE '%Citra%' 
   OR target_username ILIKE '%Citra%';
