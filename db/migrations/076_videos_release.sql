-- 076_videos_release.sql
-- Chairman-controlled gate for releasing performance videos to parents. Links are
-- saved by the videographer at any time, but parents can download them only after
-- the Chairman presses "Release videos" (typically once all events are complete).
-- Additive + idempotent — safe on live data.
ALTER TABLE year_config
  ADD COLUMN IF NOT EXISTS videos_released     BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS videos_released_at  TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS videos_released_by  INT REFERENCES users(id);
