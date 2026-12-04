-- 079_restore_genuine_additional_3rd.sql
-- Migration 078 over-cleared. It removed the 'additional_3rd' flag from every
-- rank-3 row (by final_rank alone), but in a SMALL contest -- fewer entrants than
-- min_entries_threshold, i.e. the "1st & 2nd only" cap -- a rank-3 child does NOT
-- place by ranking, so the additional 3rd was GENUINE, not redundant. Those must
-- be restored. In such a contest a stored prize_place = 3 can ONLY have come from
-- an additional 3rd (normal ranking gives places 1 & 2 only), so the signal is
-- unambiguous and this won't touch a normal 3rd in a 5+ contest (e.g. the one row
-- that WAS correctly cleared). prize_place and points were left intact by 078, so
-- only the flag + approver are restored.
--
-- The publish-window trigger blocks SETTING an extra prize on published rows, so it
-- is disabled for this single corrective statement set. runStartupMigrations runs
-- each file as one query = one implicit transaction, so a failure rolls the whole
-- thing back (re-enabling the trigger); on success the trigger is re-enabled here.
-- Idempotent: re-running matches nothing (flags already set).
ALTER TABLE event_results DISABLE TRIGGER trg_event_results_extra_prize_window;

UPDATE event_results er
   SET extra_prize_type = 'additional_3rd',
       extra_prize_approved_by = COALESCE(er.published_by,
         (SELECT id FROM users WHERE role IN ('SuperAdmin','Chairman') ORDER BY id LIMIT 1)),
       updated_at = NOW()
  FROM registrations r, events e
 WHERE er.registration_id = r.id
   AND e.id = er.event_id
   AND e.event_kind = 'individual'
   AND er.prize_place = 3
   AND er.extra_prize_type IS NULL
   AND (SELECT COUNT(*) FROM registrations r2
          WHERE r2.event_id = r.event_id AND r2.age_group_id = r.age_group_id AND r2.status = 'attended')
       < COALESCE((SELECT min_entries_threshold FROM year_config WHERE is_active = TRUE LIMIT 1), 5);

ALTER TABLE event_results ENABLE TRIGGER trg_event_results_extra_prize_window;
