-- 079: superseded and intentionally a no-op.
--
-- This migration originally restored the additional_3rd flag on rank-3 rows that
-- migration 078 had cleared. Under the new individual-event prize rule (full top 3
-- capped by entry count, single entrant gets no prize), a rank-3 child in a 3-4
-- entry contest is a NORMAL 3rd by ranking, not an "additional" 3rd. The flag is
-- therefore no longer appropriate on those rows, and 078's clearing of it is the
-- correct end state. Kept as a no-op so the migration number stays stable.
SELECT 1;
