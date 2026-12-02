-- 077_team_poster_photo.sql
-- Team winner poster photo (a group photo uploaded on the winners poster screen).
-- Separate from any registration photo; additive + idempotent.
ALTER TABLE teams ADD COLUMN IF NOT EXISTS poster_photo_url TEXT;
