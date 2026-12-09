-- 082: let a parent hide their own child's video from the portal (privacy — the
-- PWA login is name + CPR last 4 only). When set, the download link is withheld
-- for that request even after global release; the parent can restore it.
-- Idempotent.
ALTER TABLE video_requests ADD COLUMN IF NOT EXISTS parent_removed BOOLEAN NOT NULL DEFAULT FALSE;
