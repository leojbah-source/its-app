-- 083: Grand Finale trophy-distribution attendance. One row per participant per
-- year recording present/absent at the finale, used by the live distribution
-- board (MCs + trophy table). Idempotent.
CREATE TABLE IF NOT EXISTS finale_attendance (
  year_id        INTEGER NOT NULL,
  participant_id INTEGER NOT NULL,
  status         TEXT    NOT NULL DEFAULT 'present',
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     INTEGER,
  PRIMARY KEY (year_id, participant_id)
);
