-- 081: per-request release hold. Even when videos are released to parents globally
-- (year_config.videos_released = TRUE), a request marked on hold stays hidden in the
-- parent portal — used to withhold a video until its payment is confirmed.
-- Idempotent.
ALTER TABLE video_requests ADD COLUMN IF NOT EXISTS release_hold BOOLEAN NOT NULL DEFAULT FALSE;
