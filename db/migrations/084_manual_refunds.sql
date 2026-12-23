-- 084: allow manual / ad-hoc refunds (not raised by a withdrawal) to be entered
-- from the Payments > Refunds page. Participant link becomes optional and a
-- free-text payee name is stored for refunds to anyone. Idempotent.
ALTER TABLE refunds ALTER COLUMN participant_id DROP NOT NULL;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS payee_name TEXT;
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS is_manual BOOLEAN NOT NULL DEFAULT FALSE;
