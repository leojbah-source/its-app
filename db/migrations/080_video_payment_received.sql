-- 080: track whether the video-fee payment was actually RECEIVED, separate from
-- the chosen payment method (cash/benefitpay). Existing opted-in rows are treated
-- as received (they were already counted as collected in Finance); new opt-ins
-- default to NOT received, so the coordinator ticks each as the money comes in.
-- Idempotent: column added once (existing rows -> TRUE), then default flipped to
-- FALSE for future inserts; re-running changes nothing.
ALTER TABLE video_requests ADD COLUMN IF NOT EXISTS payment_received BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE video_requests ALTER COLUMN payment_received SET DEFAULT FALSE;
