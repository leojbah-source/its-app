-- 078_clear_stale_additional_3rd.sql
-- One-time cleanup: remove redundant 'additional_3rd' flags from results that
-- already placed in the top 3 by ranking (final_rank <= 3) and do NOT share that
-- rank with another placed winner (i.e. not a genuine tie). These arise when a
-- 3rd-place tie is granted an additional 3rd and the tie is later resolved by the
-- criteria tie-break: the winner becomes the normal 3rd but keeps the now-pointless
-- flag, inflating the extra-prize count and the trophy order.
-- Clearing extra_prize_type to NULL is permitted on published rows (the window
-- trigger only blocks SETTING a non-null extra prize after publish). prize_place and
-- points are left untouched -- the child stays the 3rd-place winner. Genuine
-- additional 3rds (a 4th-placer bumped, final_rank >= 4) and genuine ties are kept.
-- Idempotent; safe on live data.
UPDATE event_results er
   SET extra_prize_type = NULL, extra_prize_approved_by = NULL, updated_at = NOW()
  FROM registrations r, events e
 WHERE er.registration_id = r.id
   AND e.id = er.event_id
   AND e.event_kind = 'individual'
   AND er.extra_prize_type = 'additional_3rd'
   AND COALESCE(er.final_rank, 99) <= 3
   AND NOT EXISTS (
     SELECT 1 FROM event_results e2
       JOIN registrations r2 ON r2.id = e2.registration_id
      WHERE r2.event_id = r.event_id AND r2.age_group_id = r.age_group_id
        AND e2.registration_id <> er.registration_id
        AND e2.final_rank = er.final_rank
        AND e2.prize_place IN (1,2,3)
   );
