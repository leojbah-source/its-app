-- Migration 085 — Portal closing date (ITS closed for the year)
-- A date/time beyond which all EXTERNAL surfaces (parent portal, participant
-- PWA, judge portal, public results/notices) are locked with a message. The
-- admin/staff back-office is never affected. Both columns NULL = no closing.
ALTER TABLE year_config
  ADD COLUMN IF NOT EXISTS portal_close_at       TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS portal_closed_message TEXT;
COMMENT ON COLUMN year_config.portal_close_at IS 'When set and in the past, external portals (parent/participant/judge/public) are locked. Admin back-office is unaffected.';
COMMENT ON COLUMN year_config.portal_closed_message IS 'Message shown on the closed external portals. NULL falls back to a built-in default.';
