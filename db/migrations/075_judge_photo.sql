-- 075_judge_photo.sql
-- Optional judge photo (stored as an uploaded image URL). Idempotent.
ALTER TABLE judges ADD COLUMN IF NOT EXISTS photo_url TEXT;
