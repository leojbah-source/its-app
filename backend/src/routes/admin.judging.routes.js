// src/routes/admin.judging.routes.js  (mounted at /api/admin)
// RESULTS — rank-aggregation model. Each judge ranks the group by their own
// totals; a participant's PLACEMENT is by the SUM of the three judges' ranks
// (lowest wins), ties broken by the briefing order (C1 totals, then C2 …) and
// flagged. GRADE (A/B/C) is by the average score % (separate from placement).
// Divergence flagged when a participant's ranks differ across judges beyond the
// threshold (rule #7). Two-stage: finalise (print) then Chairman publish (#13).
// Rule #8 tiebreaker: when a placement tie cannot be broken by criteria order,
// the Chairman UNLOCKS a tiebreaker session and each judge gives a 1–10 mark per
// tied participant (Admin keys them in). The mark totals are the FINAL tiebreak.
const express = require('express');
const pool = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { logAudit } = require('../utils/audit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { uploadDir } = require('../utils/uploads');

const router = express.Router();
router.use(authenticate);
const viewRoles = ['SuperAdmin', 'Chairman'];
const publishRoles = ['SuperAdmin', 'Chairman'];
const mediaRoles = ['SuperAdmin', 'Chairman', 'Media']; // read-only results + poster

async function activeCfg() {
  const { rows } = await pool.query(
    `SELECT id, grade_a_pct, grade_b_pct, grade_c_pct, grade_a_pts, grade_b_pts, grade_c_pts,
            rank_pts_first, rank_pts_second, rank_pts_third, participation_bonus_pts,
            divergence_threshold_pct, no_prize_below, min_entries_threshold
     FROM year_config WHERE is_active = TRUE LIMIT 1`);
  return rows[0] || null;
}

// Standard competition ranking (ties share a rank): value desc.
function rankByDesc(items, valueOf) {
  const sorted = [...items].sort((a, b) => valueOf(b) - valueOf(a));
  const rank = new Map();
  let r = 0, prev = null;
  sorted.forEach((it, i) => { const v = valueOf(it); if (v !== prev) { r = i + 1; prev = v; } rank.set(it, r); });
  return rank;
}

// Per-participant sum of the judges' LATEST tiebreaker marks (rule #8). A fresh
// unlock supersedes earlier marks for the same (participant, judge), so we take
// the mark from the highest unlock_id per pair, then sum across judges.
async function tiebreakMarkSums(eventId) {
  const { rows } = await pool.query(
    `SELECT tm.participant_reg_id AS reg, SUM(tm.mark)::int AS s
     FROM tiebreaker_marks tm
     JOIN (SELECT participant_reg_id, judge_id, MAX(unlock_id) AS mu
           FROM tiebreaker_marks WHERE event_id = $1
           GROUP BY participant_reg_id, judge_id) l
       ON l.participant_reg_id = tm.participant_reg_id
      AND l.judge_id = tm.judge_id AND l.mu = tm.unlock_id
     WHERE tm.event_id = $1
     GROUP BY tm.participant_reg_id`, [eventId]);
  const m = {};
  for (const x of rows) m[x.reg] = Number(x.s);
  return m;
}

// Live computation for one (event, age group). Returns meta + per-participant rows.
async function computeGroup(eventId, ageGroupId, cfg) {
  const { rows: participants } = await pool.query(
    `SELECT r.id AS registration_id, ca.chest_number
     FROM registrations r JOIN chest_assignments ca ON ca.registration_id = r.id
     WHERE r.event_id = $1 AND r.age_group_id = $2 AND r.status = 'attended'
     ORDER BY ca.chest_number`, [eventId, ageGroupId]);
  const { rows: evKindRows } = await pool.query(`SELECT event_kind FROM events WHERE id = $1`, [eventId]);
  const isTeamEvent = evKindRows[0]?.event_kind === 'team';
  const { rows: judges } = await pool.query(
    `SELECT ja.id AS assignment_id, ja.judge_id, j.full_name,
            (ja.scoring_done_at IS NOT NULL) AS done,
            (ja.result_agreed_at IS NOT NULL) AS agreed FROM judge_assignments ja
     JOIN judges j ON j.id = ja.judge_id
     WHERE ja.event_id = $1 AND ja.age_group_id = $2 ORDER BY j.full_name`, [eventId, ageGroupId]);
  // Per-age-group effective weightages (override where set, else event default).
  // Only the C1..Cn ORDER matters here (tie-break: C1 totals, then C2 …); the
  // max values don't feed the computation, but they follow the group too.
  const { rows: criteria } = await pool.query(
    `SELECT ec.id, ec.criterion_name AS label,
            COALESCE(w.max_score, ec.max_score)           AS max_score,
            COALESCE(w.sequence_order, ec.sequence_order) AS sequence_order
     FROM event_criteria ec
     LEFT JOIN event_criteria_weightages w
       ON w.criterion_id = ec.id AND w.event_id = ec.event_id AND w.age_group_id = $2
     WHERE ec.event_id = $1
     ORDER BY COALESCE(w.sequence_order, ec.sequence_order), ec.id`, [eventId, ageGroupId]);
  const critIds = criteria.map((c) => c.id);
  const regIds = participants.map((p) => p.registration_id);
  const asgIds = judges.map((j) => j.assignment_id);

  // Disqualified participants (rule #22): excluded from ranking and given no
  // grade or rank points. A reversed disqualification counts as active again.
  const dqMap = {};
  if (regIds.length) {
    const dq = await pool.query(
      `SELECT registration_id, disqualification_reason FROM event_results
        WHERE event_id = $1 AND registration_id = ANY($2)
          AND is_disqualified = TRUE AND dq_reversed = FALSE`, [eventId, regIds]);
    for (const d of dq.rows) dqMap[d.registration_id] = d.disqualification_reason || 'Disqualified';
  }
  // Overtime evidence from the timer (latest timing per registration).
  const overMap = {};
  if (regIds.length) {
    const ov = await pool.query(
      `SELECT DISTINCT ON (registration_id) registration_id, flag_for_dq
         FROM participant_timings WHERE registration_id = ANY($1)
        ORDER BY registration_id, id DESC`, [regIds]);
    for (const o of ov.rows) overMap[o.registration_id] = !!o.flag_for_dq;
  }
  // Under-minimum evidence (events with a minimum set): latest completed timing
  // below the event's minimum. Informational for the Chairman — like over_time,
  // it does NOT auto-disqualify or change ranking.
  const underMap = {};
  if (regIds.length) {
    const { rows: evMin } = await pool.query(`SELECT min_time_seconds FROM events WHERE id = $1`, [eventId]);
    const minT = Number(evMin[0]?.min_time_seconds) || 0;
    if (minT > 0) {
      const um = await pool.query(
        `SELECT DISTINCT ON (registration_id) registration_id, time_taken_seconds
           FROM participant_timings WHERE registration_id = ANY($1) AND end_time IS NOT NULL
          ORDER BY registration_id, id DESC`, [regIds]);
      for (const u of um.rows) if (u.time_taken_seconds != null && u.time_taken_seconds < minT) underMap[u.registration_id] = true;
    }
  }
  // Timer time taken (latest completed timing per chest) — shown to the Chairman
  // on the Results page for a picture of what happened. Informational only.
  const timeMap = {};
  if (regIds.length) {
    const tm = await pool.query(
      `SELECT DISTINCT ON (registration_id) registration_id, time_taken_seconds
         FROM participant_timings WHERE registration_id = ANY($1) AND end_time IS NOT NULL
        ORDER BY registration_id, id DESC`, [regIds]);
    for (const t of tm.rows) timeMap[t.registration_id] = t.time_taken_seconds;
  }
  // Extra/consolation prizes (additional_3rd shows '3' and earns 3rd-place points).
  const extraMap = {};
  if (regIds.length) {
    const ex = await pool.query(
      `SELECT registration_id, extra_prize_type FROM event_results
        WHERE event_id = $1 AND registration_id = ANY($2) AND extra_prize_type IS NOT NULL`, [eventId, regIds]);
    for (const x of ex.rows) extraMap[x.registration_id] = x.extra_prize_type;
  }
  // Chairman grade overrides (manual grade that replaces the computed one).
  const gradeOverrideMap = {};
  if (regIds.length) {
    const go = await pool.query(
      `SELECT registration_id, grade_override FROM event_results
        WHERE event_id = $1 AND registration_id = ANY($2) AND grade_override IS NOT NULL`, [eventId, regIds]);
    for (const x of go.rows) gradeOverrideMap[x.registration_id] = x.grade_override;
  }
  const activeParticipants = participants.filter((p) => !(p.registration_id in dqMap));

  let scores = [];
  if (asgIds.length && regIds.length) {
    const r = await pool.query(
      `SELECT judge_assignment_id, registration_id, criterion_id, score_value
       FROM scores WHERE judge_assignment_id = ANY($1) AND registration_id = ANY($2)`, [asgIds, regIds]);
    scores = r.rows;
  }
  const tbMark = await tiebreakMarkSums(eventId); // reg -> mark total (higher wins tie)

  // maps
  const total = {};       // `${asg}:${reg}` -> sum
  const cnt = {};         // `${asg}:${reg}` -> #criteria scored
  const critScore = {};   // `${asg}:${reg}:${crit}` -> value
  for (const s of scores) {
    const k = `${s.judge_assignment_id}:${s.registration_id}`;
    total[k] = (total[k] || 0) + Number(s.score_value);
    cnt[k] = (cnt[k] || 0) + 1;
    critScore[`${k}:${s.criterion_id}`] = Number(s.score_value);
  }
  const judgeTotal = (asg, reg) => total[`${asg}:${reg}`] || 0;
  const fullyScored = (asg, reg) => (cnt[`${asg}:${reg}`] || 0) === critIds.length && critIds.length > 0;

  // completeness: every judge scored every participant fully
  let complete = judges.length > 0 && activeParticipants.length > 0;
  for (const j of judges) for (const p of activeParticipants) if (!fullyScored(j.assignment_id, p.registration_id)) complete = false;

  // per-judge ranks of participants (by that judge's total)
  const judgeRank = {}; // `${asg}:${reg}` -> rank
  for (const j of judges) {
    const rk = rankByDesc(activeParticipants, (p) => judgeTotal(j.assignment_id, p.registration_id));
    for (const p of activeParticipants) judgeRank[`${j.assignment_id}:${p.registration_id}`] = rk.get(p);
  }

  const absThresh = Math.round((activeParticipants.length * Number(cfg.divergence_threshold_pct)) / 100);

  const rows = activeParticipants.map((p) => {
    const reg = p.registration_id;
    const perJudge = judges.map((j) => ({
      judge: j.full_name,
      total: judgeTotal(j.assignment_id, reg),
      rank: judgeRank[`${j.assignment_id}:${reg}`],
      crit: criteria.map((c) => critScore[`${j.assignment_id}:${reg}:${c.id}`] ?? null),
    }));
    const rankSum = perJudge.reduce((t, x) => t + (x.rank || 0), 0);
    const avgPct = judges.length ? perJudge.reduce((t, x) => t + x.total, 0) / judges.length : 0;
    const ranks = perJudge.map((x) => x.rank).filter((x) => x != null);
    const divergence = ranks.length >= 2 && (Math.max(...ranks) - Math.min(...ranks)) > absThresh;
    // per-criterion total across judges (for tiebreak, C1 first)
    const critTotals = criteria.map((c) => judges.reduce((t, j) => t + (critScore[`${j.assignment_id}:${reg}:${c.id}`] || 0), 0));
    let grade = null;
    if (avgPct >= Number(cfg.grade_a_pct)) grade = 'A';
    else if (avgPct >= Number(cfg.grade_b_pct)) grade = 'B';
    else if (avgPct >= Number(cfg.grade_c_pct)) grade = 'C';
    if (gradeOverrideMap[reg]) grade = gradeOverrideMap[reg];
    return { registration_id: reg, chest_number: p.chest_number, perJudge, rankSum,
      avgPct: Math.round(avgPct * 100) / 100, divergence, critTotals, grade,
      grade_override: gradeOverrideMap[reg] || null, tbMark: tbMark[reg] || 0 };
  });

  // placement: rankSum asc, tiebreak by critTotals (C1..) desc, then rule #8 marks desc
  const ordered = [...rows].sort((a, b) => {
    if (a.rankSum !== b.rankSum) return a.rankSum - b.rankSum;
    for (let i = 0; i < a.critTotals.length; i++) if (b.critTotals[i] !== a.critTotals[i]) return b.critTotals[i] - a.critTotals[i];
    if (b.tbMark !== a.tbMark) return b.tbMark - a.tbMark;
    return 0;
  });
  const rankSumCount = {};
  rows.forEach((r) => { rankSumCount[r.rankSum] = (rankSumCount[r.rankSum] || 0) + 1; });
  // Prize eligibility (two-tier): fewer than no_prize_below entries → no prizes;
  // fewer than min_entries_threshold → 1st & 2nd only; at/above → full top 3.
  const noPrizeBelow = Number(cfg.no_prize_below) || 0;
  const minEntriesFull = Number(cfg.min_entries_threshold) || 0;
  const n = activeParticipants.length;
  // Team events award 1st/2nd/3rd regardless of how few teams entered (capped by
  // the number of teams); individual events keep the two-tier entry thresholds.
  // Individual events award the full top 3, capped by the number of entries,
  // except a single entrant gets no prize. Team events always allow top 3.
  const prizeCap = isTeamEvent ? 3 : (n < 2 ? 0 : 3);
  const maxPlaces = Math.min(prizeCap, n);

  // Unresolved EXACT ties: identical rankSum AND identical criteria totals AND equal
  // tiebreaker marks — the automatic tiebreak cannot separate them. Only matters when
  // the cluster touches a prize position (rule #8 tiebreaker needed there).
  const keyOf = (r) => `${r.rankSum}|${r.critTotals.join(',')}|${r.tbMark}`;
  const clusterCount = {}, clusterMinIdx = {};
  ordered.forEach((r, i) => { const k = keyOf(r); clusterCount[k] = (clusterCount[k] || 0) + 1; if (!(k in clusterMinIdx)) clusterMinIdx[k] = i; });

  ordered.forEach((r, i) => {
    r.place = i < maxPlaces ? i + 1 : null;
    r.tie = rankSumCount[r.rankSum] > 1;
    const k = keyOf(r);
    r.exactTie = clusterCount[k] > 1;
    r.needsTiebreak = r.exactTie && clusterMinIdx[k] < maxPlaces; // cluster reaches a prize place
    // Resolved final ranking (1..n) AFTER the criteria tie-break: distinct for
    // rows separated by C1/C2… totals; only a genuine exact tie shares a rank.
    r.final_rank = clusterMinIdx[k] + 1;
    // points
    const rp = r.place === 1 ? cfg.rank_pts_first : r.place === 2 ? cfg.rank_pts_second : r.place === 3 ? cfg.rank_pts_third : 0;
    const gp = r.grade === 'A' ? cfg.grade_a_pts : r.grade === 'B' ? cfg.grade_b_pts : r.grade === 'C' ? cfg.grade_c_pts : 0;
    r.rank_points = Number(rp) || 0;
    r.grade_points = Number(gp) || 0;
    r.participation_bonus_pts = Number(cfg.participation_bonus_pts) || 0;
    // An Additional 3rd (rare, at the Chairman's discretion) is a FULL 3rd place
    // in every respect — same place, same rank points, same prize as the main 3rd.
    r.extra_prize_type = extraMap[r.registration_id] || null;
    if (!r.place && r.extra_prize_type === 'additional_3rd') {
      r.place = 3;
      r.rank_points = Number(cfg.rank_pts_third) || 0;
    }
    // A redundant additional 3rd: the row already placed in the top 3 by ranking,
    // so the extra flag grants no trophy (e.g. a 3rd-place tie resolved by tie-break).
    // Cleared on persist so it never reaches the published figures.
    r.extra_redundant = r.extra_prize_type === 'additional_3rd' && i < maxPlaces;
    // Participation bonus is NOT added to the participant's total (it feeds the
    // school award only — rule #16). Individual total = rank + grade.
    r.total_points = r.rank_points + r.grade_points;
  });

  return {
    event_id: eventId, age_group_id: ageGroupId,
    judges: judges.map((j) => j.full_name),
    judge_meta: judges.map((j) => ({ judge_id: j.judge_id, name: j.full_name, agreed: !!j.agreed })),
    criteria, participant_count: participants.length,
    complete, divergence_threshold_pct: Number(cfg.divergence_threshold_pct), absolute_threshold: absThresh,
    prize_cap: prizeCap, no_prize_below: noPrizeBelow, min_entries_threshold: minEntriesFull, is_team: isTeamEvent,
    tiebreak_needed: ordered.some((r) => r.needsTiebreak),
    judges_total: judges.length,
    judges_done: judges.filter((j) => j.done).length,
    all_done: judges.length > 0 && judges.every((j) => j.done),
    results: [
      ...ordered.map((r) => ({
        registration_id: r.registration_id, chest_number: r.chest_number, per_judge: r.perJudge,
        rank_sum: r.rankSum, avg_pct: r.avgPct, place: r.place, final_rank: r.final_rank, grade: r.grade,
        tie_flag: r.tie, divergence_flag: r.divergence,
        exact_tie: r.exactTie, needs_tiebreak: r.needsTiebreak, mark_sum: r.tbMark,
        rank_points: r.rank_points, grade_points: r.grade_points,
        participation_bonus_pts: r.participation_bonus_pts, total_points: r.total_points,
        is_disqualified: false, dq_reason: null, over_time: !!overMap[r.registration_id],
        under_minimum: !!underMap[r.registration_id],
        time_taken_seconds: timeMap[r.registration_id] ?? null,
        extra_prize_type: r.extra_prize_type || null,
      })),
      // Disqualified participants: shown after the ranked list, no place/grade/points (rule #22).
      ...participants.filter((p) => p.registration_id in dqMap).map((p) => ({
        registration_id: p.registration_id, chest_number: p.chest_number, per_judge: [],
        rank_sum: null, avg_pct: null, place: null, final_rank: null, grade: null,
        tie_flag: false, divergence_flag: false, exact_tie: false, needs_tiebreak: false, mark_sum: 0,
        rank_points: 0, grade_points: 0, participation_bonus_pts: 0, total_points: 0,
        is_disqualified: true, dq_reason: dqMap[p.registration_id], over_time: !!overMap[p.registration_id],
        under_minimum: !!underMap[p.registration_id],
        time_taken_seconds: timeMap[p.registration_id] ?? null,
      })),
    ],
  };
}

async function groupState(eventId, ageGroupId) {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n,
            COUNT(*) FILTER (WHERE er.is_finalised)::int AS finalised,
            COUNT(*) FILTER (WHERE er.is_published)::int AS published
     FROM registrations r
     LEFT JOIN event_results er ON er.registration_id = r.id
     WHERE r.event_id = $1 AND r.age_group_id = $2 AND r.status = 'attended'`, [eventId, ageGroupId]);
  const s = rows[0];
  const finalised = s.n > 0 && s.finalised === s.n;
  const published = s.n > 0 && s.published === s.n;
  let stale_finalise = false;
  if (finalised && !published) {
    const { rows: st } = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM scores sc
         JOIN registrations r ON r.id = sc.registration_id
         WHERE r.event_id = $1 AND r.age_group_id = $2
           AND sc.updated_at > (
             SELECT MAX(er.finalised_at) FROM event_results er
             JOIN registrations r2 ON r2.id = er.registration_id
             WHERE r2.event_id = $1 AND r2.age_group_id = $2 AND er.is_finalised = TRUE)
       ) AS x`, [eventId, ageGroupId]);
    stale_finalise = !!st[0].x;
  }
  const { rows: agr } = await pool.query(
    `SELECT COUNT(*)::int AS total, COUNT(result_agreed_at)::int AS agreed
       FROM judge_assignments WHERE event_id = $1 AND age_group_id = $2`, [eventId, ageGroupId]);
  const judges_total = agr[0].total, judges_agreed = agr[0].agreed;
  return { finalised, published, computed: s.finalised > 0 || s.published > 0, stale_finalise,
           judges_total, judges_agreed, all_agreed: judges_total > 0 && judges_agreed === judges_total };
}

// True when a judge changed any score after this group was finalised, so the
// finalised result no longer matches the scores and must be finalised again.
async function finaliseIsStale(eventId, ageGroupId) {
  const { rows } = await pool.query(
    `SELECT EXISTS (
       SELECT 1 FROM scores sc
       JOIN registrations r ON r.id = sc.registration_id
       WHERE r.event_id = $1 AND r.age_group_id = $2
         AND sc.updated_at > (
           SELECT MAX(er.finalised_at) FROM event_results er
           JOIN registrations r2 ON r2.id = er.registration_id
           WHERE r2.event_id = $1 AND r2.age_group_id = $2 AND er.is_finalised = TRUE)
     ) AS x`, [eventId, ageGroupId]);
  return !!rows[0].x;
}

// ── GET /api/admin/results/:event_id/groups — groups + result state ──────────
// ── GET /api/admin/results/pending-publish — contests conducted but not published
// Every (event x age group) with attended entries that isn't fully published yet,
// classified: finalised (ready to publish), scored (computed, not finalised),
// partial (some results), awaiting (attended but not scored).
router.get('/results/pending-publish', requireRole(...mediaRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.json({ pending: [] });
    const { rows } = await pool.query(
      `SELECT e.id AS event_id, ag.id AS age_group_id,
              e.event_code, e.event_name, e.event_kind,
              c.name AS category_name, c.sort_order AS cat_sort,
              ag.code AS age_group_code, ag.label AS age_group_label, ag.sort_order AS ag_sort,
              COUNT(*) FILTER (WHERE r.status = 'attended')::int AS attended,
              COUNT(er.registration_id) FILTER (WHERE r.status = 'attended')::int AS with_result,
              COUNT(*) FILTER (WHERE r.status = 'attended' AND er.is_finalised)::int AS finalised,
              COUNT(*) FILTER (WHERE r.status = 'attended' AND er.is_published)::int AS published,
              to_char(COALESCE(
                (SELECT MIN(s.event_date) FROM schedule s
                  WHERE s.event_id = e.id
                    AND ag.code = ANY(string_to_array(replace(COALESCE(s.age_groups, ''), ' ', ''), ','))),
                (SELECT MIN(s.event_date) FROM schedule s WHERE s.event_id = e.id)), 'YYYY-MM-DD') AS event_date
         FROM registrations r
         JOIN events e ON e.id = r.event_id
         LEFT JOIN categories c ON c.id = e.category_id
         LEFT JOIN age_groups ag ON ag.id = r.age_group_id
         LEFT JOIN event_results er ON er.registration_id = r.id
        WHERE r.year_id = $1 AND e.is_cancelled = FALSE
        GROUP BY e.id, ag.id, e.event_code, e.event_name, e.event_kind, c.name, c.sort_order, ag.code, ag.label, ag.sort_order
       HAVING COUNT(*) FILTER (WHERE r.status = 'attended') > 0
        ORDER BY cat_sort NULLS LAST, e.event_code, ag_sort NULLS LAST`, [cfg.id]);
    const pending = rows
      .filter((r) => !(r.attended > 0 && r.published === r.attended))   // not fully published
      .map((r) => {
        const allFinal = r.attended > 0 && r.finalised === r.attended;
        const allScored = r.with_result > 0 && r.with_result === r.attended;
        const state = allFinal ? 'finalised' : allScored ? 'scored' : r.with_result > 0 ? 'partial' : 'awaiting';
        return {
          event_id: r.event_id, age_group_id: r.age_group_id,
          event_code: r.event_code, event_name: r.event_name, event_kind: r.event_kind,
          category_name: r.category_name, age_group_code: r.age_group_code, age_group_label: r.age_group_label,
          attended: r.attended, with_result: r.with_result, finalised: r.finalised, published: r.published,
          event_date: r.event_date, state,
        };
      });
    const counts = { finalised: 0, scored: 0, partial: 0, awaiting: 0 };
    pending.forEach((p) => { counts[p.state]++; });
    res.json({ pending, counts, total: pending.length });
  } catch (err) { next(err); }
});

router.get('/results/:event_id/groups', requireRole(...mediaRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT ag.id AS age_group_id, ag.code, ag.label, ag.sort_order,
              COUNT(DISTINCT ca.registration_id)::int AS participant_count
       FROM registrations r JOIN age_groups ag ON ag.id = r.age_group_id
       JOIN chest_assignments ca ON ca.registration_id = r.id
       WHERE r.event_id = $1 AND r.status = 'attended'
       GROUP BY ag.id, ag.code, ag.label, ag.sort_order
       ORDER BY ag.sort_order, ag.code`, [req.params.event_id]);
    for (const g of rows) Object.assign(g, await groupState(req.params.event_id, g.age_group_id));
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/admin/results/:event_id/:age_group_id — live results + state ────
router.get('/results/:event_id/:age_group_id', requireRole(...viewRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const data = await computeGroup(Number(req.params.event_id), Number(req.params.age_group_id), cfg);
    const { rows: ev } = await pool.query(
      `SELECT e.event_code, e.event_name, c.name AS category_name, ag.code AS age_group_code
       FROM events e LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN age_groups ag ON ag.id = $2 WHERE e.id = $1`, [req.params.event_id, req.params.age_group_id]);
    // merge stored divergence review notes + extra/consolation prizes (rule #14)
    const regIds = data.results.map((r) => r.registration_id);
    if (regIds.length) {
      const { rows: stored } = await pool.query(
        `SELECT registration_id, divergence_notes, extra_prize_type, grade_override FROM event_results WHERE registration_id = ANY($1)`, [regIds]);
      const noteMap = new Map(stored.map((x) => [x.registration_id, x.divergence_notes]));
      const extraMap = new Map(stored.map((x) => [x.registration_id, x.extra_prize_type]));
      const gradeOvMap = new Map(stored.map((x) => [x.registration_id, x.grade_override]));
      data.results.forEach((r) => {
        r.divergence_notes = noteMap.get(r.registration_id) || null;
        r.extra_prize_type = extraMap.get(r.registration_id) || null;
        r.grade_override = gradeOvMap.get(r.registration_id) || null;
      });
    }
    res.json({ ...data, event: ev[0] || null, state: await groupState(req.params.event_id, req.params.age_group_id) });
  } catch (err) { next(err); }
});

// ── POST /api/admin/results/:event_id/:age_group_id/divergence — review note ──
router.post('/results/:event_id/:age_group_id/divergence', requireRole(...viewRoles), async (req, res, next) => {
  try {
    const { registration_id, note } = req.body;
    if (!registration_id) return res.status(400).json({ error: 'registration_id required' });
    const { rows: reg } = await pool.query(`SELECT event_id FROM registrations WHERE id = $1`, [registration_id]);
    if (!reg[0]) return res.status(404).json({ error: 'Registration not found' });
    await pool.query(
      `INSERT INTO event_results (registration_id, event_id, divergence_flag, divergence_notes)
       VALUES ($1,$2,TRUE,$3)
       ON CONFLICT (registration_id) DO UPDATE SET divergence_notes = EXCLUDED.divergence_notes, updated_at = NOW()
       WHERE event_results.is_published = FALSE`,
      [registration_id, reg[0].event_id, (note || '').trim() || null]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'REVIEW_DIVERGENCE', entity: 'event_results', entityId: registration_id, details: { note } });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ── POST /api/admin/results/:event_id/:age_group_id/extra-prize (rule #14) ───
// Chairman-only extra prize, addable only BEFORE Stage 2 publication. An
// 'additional_3rd' is a full 3rd place and earns 3rd-place rank points; a
// 'consolation' carries no rank points. Pass extra_prize_type = null
// to remove it. The DB trigger fn_check_extra_prize_window enforces the window;
// the CHECK constraint requires extra_prize_approved_by whenever a type is set.
const EXTRA_TYPES = ['additional_3rd', 'consolation'];
router.post('/results/:event_id/:age_group_id/extra-prize', requireRole(...viewRoles), async (req, res, next) => {
  try {
    const { registration_id } = req.body;
    let { extra_prize_type } = req.body;
    if (!registration_id) return res.status(400).json({ error: 'registration_id required' });
    if (extra_prize_type === '' || extra_prize_type === undefined) extra_prize_type = null;
    if (extra_prize_type !== null && !EXTRA_TYPES.includes(extra_prize_type)) {
      return res.status(400).json({ error: `extra_prize_type must be one of ${EXTRA_TYPES.join(', ')} or null.` });
    }
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    const st = await groupState(eventId, ag);
    if (st.published) return res.status(409).json({ error: 'Results already published — extra prizes must be added before publishing (rule #14).' });

    const { rows: reg } = await pool.query(
      `SELECT r.event_id, er.prize_place, er.extra_prize_type, er.id AS result_id
       FROM registrations r LEFT JOIN event_results er ON er.registration_id = r.id
       WHERE r.id = $1`, [registration_id]);
    if (!reg[0]) return res.status(404).json({ error: 'Registration not found' });
    // Block only a genuine ranked winner, judged by the CURRENT computation (not a
    // possibly-stale stored prize_place): a rank-3 child in a small "1st & 2nd only"
    // contest has no computed place, so they ARE eligible for an additional 3rd.
    if (extra_prize_type !== null) {
      const cfgChk = await activeCfg();
      const chk = await computeGroup(eventId, ag, cfgChk);
      const me = (chk.results || []).find((x) => String(x.registration_id) === String(registration_id));
      if (me && me.place && !me.extra_prize_type) {
        return res.status(409).json({ error: 'This chest already holds a main prize place — an extra prize is for non-winners.' });
      }
    }

    // An Additional 3rd is a full 3rd place: store its place (3) and 3rd-place rank
    // points right here, so the stored/published figure is correct even if the group
    // is published without an intervening recompute. (Consolation and removal leave
    // place/points untouched -- a later recompute settles those.)
    const cfg = await activeCfg();
    const thirdPts = Number(cfg && cfg.rank_pts_third) || 0;
    const isA3 = extra_prize_type === 'additional_3rd';
    await pool.query(
      `INSERT INTO event_results (registration_id, event_id, extra_prize_type, extra_prize_approved_by, rank_points, prize_place)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (registration_id) DO UPDATE SET
         extra_prize_type = EXCLUDED.extra_prize_type,
         extra_prize_approved_by = CASE WHEN EXCLUDED.extra_prize_type IS NULL THEN NULL ELSE EXCLUDED.extra_prize_approved_by END,
         rank_points = CASE WHEN EXCLUDED.extra_prize_type = 'additional_3rd' THEN EXCLUDED.rank_points ELSE event_results.rank_points END,
         prize_place = CASE WHEN EXCLUDED.extra_prize_type = 'additional_3rd' THEN 3 ELSE event_results.prize_place END,
         updated_at = NOW()
       WHERE event_results.is_published = FALSE`,
      [registration_id, reg[0].event_id, extra_prize_type, extra_prize_type === null ? null : req.user.id,
       isA3 ? thirdPts : 0, isA3 ? 3 : null]);

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: extra_prize_type ? 'AWARD_EXTRA_PRIZE' : 'REMOVE_EXTRA_PRIZE',
      entity: 'event_results', entityId: registration_id, details: { extra_prize_type, age_group_id: ag } });
    res.json({ ok: true, extra_prize_type });
  } catch (err) { next(err); }
});

// ── POST /api/admin/results/:event_id/:registration_id/grade-override ─────────
// Chairman override of one participant's grade (e.g. a divergent judge pulled the
// average just under a band). Reflected in grade + grade_points immediately, even on
// a published result, and preserved across recompute. Reason required; audited.
router.post('/results/:event_id/:registration_id/grade-override', requireRole('Chairman', 'SuperAdmin'), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const { grade, reason } = req.body;
    const g = (grade === '' || grade == null) ? null : String(grade).trim().toUpperCase();
    if (g !== null && !['A', 'B', 'C'].includes(g)) return res.status(400).json({ error: 'Grade must be A, B, C, or empty to revert.' });
    if (g !== null && !(reason && String(reason).trim())) return res.status(400).json({ error: 'A reason is required to override a grade.' });
    const { rows: reg } = await pool.query(
      `SELECT age_group_id FROM registrations WHERE id = $1 AND event_id = $2`, [req.params.registration_id, req.params.event_id]);
    if (!reg[0]) return res.status(404).json({ error: 'Registration not found for this event' });
    const gpFor = (x) => (x === 'A' ? Number(cfg.grade_a_pts) : x === 'B' ? Number(cfg.grade_b_pts) : x === 'C' ? Number(cfg.grade_c_pts) : 0);
    if (g !== null) {
      await pool.query(
        `UPDATE event_results SET grade = $2::text, grade_points = $3, grade_override = $2::text, updated_at = NOW() WHERE registration_id = $1`,
        [req.params.registration_id, g, gpFor(g)]);
    } else {
      // Revert: clear the override, then restore the naturally computed grade for this one.
      await pool.query(`UPDATE event_results SET grade_override = NULL, updated_at = NOW() WHERE registration_id = $1`, [req.params.registration_id]);
      const data = await computeGroup(Number(req.params.event_id), Number(reg[0].age_group_id), cfg);
      const nat = data.results.find((x) => String(x.registration_id) === String(req.params.registration_id));
      const ng = nat?.grade || null;
      await pool.query(`UPDATE event_results SET grade = $2, grade_points = $3, updated_at = NOW() WHERE registration_id = $1`,
        [req.params.registration_id, ng, gpFor(ng)]);
    }
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'OVERRIDE_GRADE', entity: 'event_results', entityId: req.params.registration_id, details: { grade: g, reason: (reason || '').trim() || null } });
    res.json({ ok: true, grade: g });
  } catch (err) { next(err); }
});

// ── POST /api/admin/results/:event_id/:age_group_id/tiebreak/unlock (rule #8) ─
// Only a Chairman may authorise a tiebreaker session (the DB trigger enforces the
// same). Returns the unlock_id used to key in the judges' 1–10 marks.
router.post('/results/:event_id/:age_group_id/tiebreak/unlock', requireRole(...viewRoles), async (req, res, next) => {
  try {
    if (req.user.role !== 'Chairman') {
      return res.status(403).json({ error: 'Only the Chairman may unlock a tiebreaker session (rule #8).' });
    }
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    const st = await groupState(eventId, ag);
    if (st.published) return res.status(409).json({ error: 'Results already published — cannot open a tiebreaker.' });
    const { rows } = await pool.query(
      `INSERT INTO tiebreaker_unlocks (event_id, unlocked_by) VALUES ($1, $2) RETURNING id`,
      [eventId, req.user.id]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UNLOCK_TIEBREAKER', entity: 'events', entityId: eventId, details: { age_group_id: ag, unlock_id: rows[0].id } });
    res.json({ unlock_id: rows[0].id });
  } catch (err) { next(err); }
});

// ── POST /api/admin/results/:event_id/:age_group_id/tiebreak/marks (rule #8) ──
// Admin keys in the judges' 1–10 marks under the Chairman-authorised session, then
// the session is locked. Marks feed the final tiebreak on the next compute.
router.post('/results/:event_id/:age_group_id/tiebreak/marks', requireRole(...viewRoles), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const eventId = Number(req.params.event_id);
    const { unlock_id, marks } = req.body;
    if (!unlock_id || !Array.isArray(marks) || !marks.length) {
      return res.status(400).json({ error: 'unlock_id and a non-empty marks array are required' });
    }
    // validate the session belongs to this event and is still open
    const { rows: sess } = await pool.query(
      `SELECT id, locked_at FROM tiebreaker_unlocks WHERE id = $1 AND event_id = $2`, [unlock_id, eventId]);
    if (!sess[0]) return res.status(404).json({ error: 'Tiebreaker session not found for this event.' });
    if (sess[0].locked_at) return res.status(409).json({ error: 'This tiebreaker session is already locked.' });
    for (const m of marks) {
      const mk = Number(m.mark);
      if (!m.registration_id || !m.judge_id || !Number.isInteger(mk) || mk < 1 || mk > 10) {
        return res.status(400).json({ error: 'Each mark needs registration_id, judge_id and an integer mark 1–10.' });
      }
    }
    await client.query('BEGIN');
    for (const m of marks) {
      await client.query(
        `INSERT INTO tiebreaker_marks
           (event_id, participant_reg_id, judge_id, mark, unlock_id, entered_by, approved_by_chairman)
         VALUES ($1,$2,$3,$4,$5,$6,
                 (SELECT unlocked_by FROM tiebreaker_unlocks WHERE id = $5))
         ON CONFLICT (participant_reg_id, judge_id, unlock_id)
           DO UPDATE SET mark = EXCLUDED.mark, entered_by = EXCLUDED.entered_by, entered_at = NOW()`,
        [eventId, m.registration_id, m.judge_id, Number(m.mark), unlock_id, req.user.id]);
    }
    await client.query(`UPDATE tiebreaker_unlocks SET locked_at = NOW() WHERE id = $1`, [unlock_id]);
    await client.query('COMMIT');
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'ENTER_TIEBREAKER_MARKS', entity: 'events', entityId: eventId, details: { unlock_id, count: marks.length } });
    res.json({ saved: marks.length });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    next(err);
  } finally { client.release(); }
});

// Shared: upsert a computed group's rows into event_results. Never touches a
// published row, and never changes is_disqualified/dq_reversed (those are owned
// by the disqualify/reinstate endpoints) — so a disqualified participant keeps
// the flag while their prize/grade/points are forced to none here.
async function persistResults(client, eventId, results) {
  for (const r of results) {
    await client.query(
      `INSERT INTO event_results
         (registration_id, event_id, prize_place, final_rank, grade, rank_points, grade_points,
          participation_bonus_pts, tie_flag, divergence_flag)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (registration_id) DO UPDATE SET
         prize_place = EXCLUDED.prize_place, final_rank = EXCLUDED.final_rank, grade = EXCLUDED.grade,
         rank_points = EXCLUDED.rank_points, grade_points = EXCLUDED.grade_points,
         participation_bonus_pts = EXCLUDED.participation_bonus_pts,
         tie_flag = EXCLUDED.tie_flag, divergence_flag = EXCLUDED.divergence_flag,
         extra_prize_type = CASE WHEN $11 THEN NULL ELSE event_results.extra_prize_type END,
         extra_prize_approved_by = CASE WHEN $11 THEN NULL ELSE event_results.extra_prize_approved_by END,
         updated_at = NOW()
       WHERE event_results.is_published = FALSE`,
      [r.registration_id, eventId, r.place, r.final_rank, r.grade, r.rank_points, r.grade_points,
       r.participation_bonus_pts, r.tie_flag, r.divergence_flag, !!r.extra_redundant]);
  }
}

// ── POST /api/admin/results/:event_id/:age_group_id/compute — persist ────────
router.post('/results/:event_id/:age_group_id/compute', requireRole(...viewRoles), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    const data = await computeGroup(eventId, ag, cfg);
    await client.query('BEGIN');
    await persistResults(client, eventId, data.results);
    await client.query('COMMIT');
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'COMPUTE_RESULTS', entity: 'events', entityId: eventId, details: { age_group_id: ag, n: data.results.length } });
    res.json({ saved: data.results.length, complete: data.complete });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    next(err);
  } finally { client.release(); }
});

// ── POST /results/:event_id/:registration_id/disqualify ─────────────────────
// Chairman/SuperAdmin disqualifies a participant (e.g. time overrun past grace).
// Quiet/administrative: judges are not notified. The participant keeps their
// recorded scores but gets NO grade and NO rank points (rule #22) and is removed
// from the ranking; remaining participants are re-ranked. Reversible on appeal.
router.post('/results/:event_id/:registration_id/disqualify', requireRole(...viewRoles), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const eventId = Number(req.params.event_id), regId = Number(req.params.registration_id);
    const reason = (req.body.reason || '').trim();
    if (!reason) return res.status(400).json({ error: 'A disqualification reason is required.' });
    const { rows: rr } = await pool.query(
      `SELECT age_group_id FROM registrations WHERE id = $1 AND event_id = $2`, [regId, eventId]);
    if (!rr[0]) return res.status(404).json({ error: 'Participant not found for this event.' });
    const ag = rr[0].age_group_id;
    const { rows: pub } = await pool.query(
      `SELECT is_published FROM event_results WHERE registration_id = $1`, [regId]);
    if (pub[0] && pub[0].is_published)
      return res.status(409).json({ error: 'This result is already published — unpublish it before disqualifying.' });
    // 1) Set the DQ flag + zero out any existing prize/grade/points (committed so the recompute sees it).
    await pool.query(
      `INSERT INTO event_results
         (registration_id, event_id, is_disqualified, disqualification_reason, disqualified_by, disqualified_at,
          dq_reversed, prize_place, grade, rank_points, grade_points, participation_bonus_pts)
       VALUES ($1,$2,TRUE,$3,$4,NOW(),FALSE,NULL,NULL,0,0,0)
       ON CONFLICT (registration_id) DO UPDATE SET
         is_disqualified = TRUE, disqualification_reason = $3, disqualified_by = $4, disqualified_at = NOW(),
         dq_reversed = FALSE, dq_reversal_reason = NULL, dq_reversed_by = NULL, dq_reversed_at = NULL,
         prize_place = NULL, grade = NULL, rank_points = 0, grade_points = 0, participation_bonus_pts = 0,
         updated_at = NOW()
       WHERE event_results.is_published = FALSE`,
      [regId, eventId, reason, req.user.id]);
    // 2) Re-rank the group (remaining participants shift up) and persist.
    const data = await computeGroup(eventId, ag, cfg);
    await client.query('BEGIN');
    await persistResults(client, eventId, data.results);
    await client.query('COMMIT');
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'DISQUALIFY_PARTICIPANT',
      entity: 'event_results', entityId: regId, details: { event_id: eventId, age_group_id: ag, reason } });
    res.json({ ok: true });
  } catch (err) { await client.query('ROLLBACK').catch(() => null); next(err); }
  finally { client.release(); }
});

// ── POST /results/:event_id/:registration_id/reinstate ──────────────────────
// Reverse a disqualification (e.g. on appeal). The participant rejoins the
// ranking and is scored normally on the next recompute (done here).
router.post('/results/:event_id/:registration_id/reinstate', requireRole(...viewRoles), async (req, res, next) => {
  const client = await pool.connect();
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const eventId = Number(req.params.event_id), regId = Number(req.params.registration_id);
    const reason = (req.body.reason || '').trim() || 'Reinstated by Chairman';
    const { rows: rr } = await pool.query(
      `SELECT age_group_id FROM registrations WHERE id = $1 AND event_id = $2`, [regId, eventId]);
    if (!rr[0]) return res.status(404).json({ error: 'Participant not found for this event.' });
    const ag = rr[0].age_group_id;
    const { rowCount } = await pool.query(
      `UPDATE event_results SET dq_reversed = TRUE, dq_reversal_reason = $2,
              dq_reversed_by = $3, dq_reversed_at = NOW(), updated_at = NOW()
        WHERE registration_id = $1 AND is_disqualified = TRUE AND is_published = FALSE`,
      [regId, reason, req.user.id]);
    if (!rowCount) return res.status(409).json({ error: 'Nothing to reinstate (not disqualified, or already published).' });
    const data = await computeGroup(eventId, ag, cfg);
    await client.query('BEGIN');
    await persistResults(client, eventId, data.results);
    await client.query('COMMIT');
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'REVERSE_DISQUALIFICATION',
      entity: 'event_results', entityId: regId, details: { event_id: eventId, age_group_id: ag, reason } });
    res.json({ ok: true });
  } catch (err) { await client.query('ROLLBACK').catch(() => null); next(err); }
  finally { client.release(); }
});

// ── POST /api/admin/results/:event_id/:age_group_id/finalise (Stage 1) ───────
router.post('/results/:event_id/:age_group_id/finalise', requireRole(...viewRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    const data = await computeGroup(eventId, ag, cfg);
    if (!data.complete) return res.status(409).json({ error: 'All judges must finish scoring every participant before finalising.' });
    if (!data.all_done) return res.status(409).json({ error: `All assigned judges must mark 'Done scoring' before finalising (${data.judges_done}/${data.judges_total} done).` });
    // unresolved exact ties in prize positions need rule #8 tiebreaker marks first
    if (data.tiebreak_needed) {
      return res.status(409).json({ error: 'A placement tie could not be broken by criteria — resolve it with a tiebreaker (rule #8) before finalising.' });
    }
    // diverging results need a Chairman review note first (rule #7)
    const divergent = data.results.filter((r) => r.divergence_flag).map((r) => r.registration_id);
    if (divergent.length) {
      const { rows: notes } = await pool.query(
        `SELECT registration_id, divergence_notes FROM event_results WHERE registration_id = ANY($1)`, [divergent]);
      const noteMap = new Map(notes.map((x) => [x.registration_id, x.divergence_notes]));
      const unreviewed = divergent.filter((id) => !noteMap.get(id));
      if (unreviewed.length) return res.status(409).json({ error: `${unreviewed.length} diverging result(s) need a Chairman review note before finalising.` });
    }
    // Ensure EVERY attended participant has a computed row FIRST — otherwise a
    // participant with no row yet (e.g. a non-diverging entry when "Compute &
    // save" wasn't clicked) is left unfinalised, so the group never counts as
    // fully finalised and judges never see the result. Then flip is_finalised.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await persistResults(client, eventId, data.results);
      const { rows } = await client.query(
        `UPDATE event_results er SET is_finalised = TRUE, finalised_by = $1, finalised_at = NOW(), updated_at = NOW()
         FROM registrations r
         WHERE er.registration_id = r.id AND r.event_id = $2 AND r.age_group_id = $3 AND er.is_published = FALSE
         RETURNING er.id`, [req.user.id, eventId, ag]);
      await client.query('COMMIT');
      await logAudit({ actorId: req.user.id, actorRole: req.user.role,
        action: 'FINALISE_RESULTS', entity: 'events', entityId: eventId, details: { age_group_id: ag, rows: rows.length } });
      res.json({ finalised: rows.length });
    } catch (e) {
      await client.query('ROLLBACK').catch(() => null);
      throw e;
    } finally { client.release(); }
  } catch (err) { next(err); }
});

// ── POST /api/admin/results/:event_id/:age_group_id/publish (Stage 2) ────────
router.post('/results/:event_id/:age_group_id/publish', requireRole(...publishRoles), async (req, res, next) => {
  try {
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    if (await finaliseIsStale(eventId, ag)) {
      return res.status(409).json({ error: 'Scores were changed after this group was finalised. Please Finalise again before publishing.' });
    }
    const { rows } = await pool.query(
      `UPDATE event_results er SET is_published = TRUE, published_by = $1, published_at = NOW(), updated_at = NOW()
       FROM registrations r
       WHERE er.registration_id = r.id AND r.event_id = $2 AND r.age_group_id = $3 AND er.is_finalised = TRUE
       RETURNING er.id`, [req.user.id, eventId, ag]);
    if (!rows.length) return res.status(409).json({ error: 'Finalise the results before publishing.' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'PUBLISH_RESULTS', entity: 'events', entityId: eventId, details: { age_group_id: ag, rows: rows.length } });
    res.json({ published: rows.length });
  } catch (err) { next(err); }
});

// ── POST /api/admin/results/:event_id/:age_group_id/unpublish ────────────────
// Reverse a publish (Chairman/SuperAdmin) so extra prizes or corrections can be
// made, then re-published. Removes the group from parents' portals until it is
// published again; results stay finalised, so only Publish is needed afterwards.
router.post('/results/:event_id/:age_group_id/unpublish', requireRole(...publishRoles), async (req, res, next) => {
  try {
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    const { rows } = await pool.query(
      `UPDATE event_results er SET is_published = FALSE, published_by = NULL, published_at = NULL, updated_at = NOW()
         FROM registrations r
        WHERE er.registration_id = r.id AND r.event_id = $1 AND r.age_group_id = $2 AND er.is_published = TRUE
        RETURNING er.id`, [eventId, ag]);
    if (!rows.length) return res.status(409).json({ error: 'This group is not published.' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UNPUBLISH_RESULTS', entity: 'events', entityId: eventId, details: { age_group_id: ag, rows: rows.length } });
    res.json({ unpublished: rows.length });
  } catch (err) { next(err); }
});

// ── GET /results/:event_id/:age_group_id/sheet — official printable sheet ─────
// Full ranked list (name + chest), grades, points, extra prizes, judges &
// branding for the signed result sheet (rule #13 Stage-1 print). This is the
// internal official record, so it DOES show names (unlike the judge portal).
router.get('/results/:event_id/:age_group_id/sheet', requireRole(...mediaRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    const data = await computeGroup(eventId, ag, cfg);

    const { rows: brand } = await pool.query(
      `SELECT event_year_label, kca_logo_url, sponsor_logo_url, sponsor_name
       FROM year_config WHERE is_active = TRUE LIMIT 1`);
    const { rows: ev } = await pool.query(
      `SELECT e.event_code, e.event_name, c.name AS category_name,
              ag.label AS age_group_label, ag.code AS age_group_code
       FROM events e LEFT JOIN categories c ON c.id = e.category_id
       LEFT JOIN age_groups ag ON ag.id = $2 WHERE e.id = $1`, [eventId, ag]);

    const regIds = data.results.map((r) => r.registration_id);
    const nameMap = new Map(), schoolMap = new Map(), extraMap = new Map();
    if (regIds.length) {
      const { rows: names } = await pool.query(
        `SELECT r.id, COALESCE(p.full_name, t.team_name) AS name, s.name AS school
         FROM registrations r
         LEFT JOIN participants p ON p.id = r.participant_id
         LEFT JOIN teams t ON t.id = r.team_id
         LEFT JOIN schools s ON s.id = COALESCE(p.school_id, t.school_id)
         WHERE r.id = ANY($1)`, [regIds]);
      names.forEach((x) => { nameMap.set(x.id, x.name); schoolMap.set(x.id, x.school); });
      const { rows: extra } = await pool.query(
        `SELECT registration_id, extra_prize_type FROM event_results WHERE registration_id = ANY($1)`, [regIds]);
      extra.forEach((x) => extraMap.set(x.registration_id, x.extra_prize_type));
    }
    // data.results is already in ranked (placement) order
    const results = data.results.map((r, i) => ({
      order: i + 1, final_rank: r.final_rank, place: r.place, chest_number: r.chest_number,
      name: nameMap.get(r.registration_id) || null, school: schoolMap.get(r.registration_id) || null,
      rank_sum: r.rank_sum, avg_pct: r.avg_pct, grade: r.grade,
      rank_points: r.rank_points, grade_points: r.grade_points,
      participation_bonus_pts: r.participation_bonus_pts, total_points: r.total_points,
      extra_prize_type: extraMap.get(r.registration_id) || null,
      is_disqualified: r.is_disqualified, dq_reason: r.dq_reason,
    }));
    res.json({
      branding: brand[0] || null, event: ev[0] || null,
      judges: data.judge_meta || [], participant_count: data.participant_count,
      complete: data.complete, state: await groupState(eventId, ag),
      generated_at: new Date().toISOString(), results,
    });
  } catch (err) { next(err); }
});

// Reused by the judge portal's read-only result preview (judge.routes).
const posterRoles = ['SuperAdmin', 'Admin', 'Chairman', 'Media'];
const posterUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) => cb(null, `winner_${Date.now()}_${Math.round(Math.random() * 1e6)}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype) ? cb(null, true) : cb(new Error('Only JPEG, PNG or WebP images are allowed'))),
});

// GET /results/:event_id/:age_group_id/winners — top-3 (name, photo) + branding
// for the winners announcement poster. Available once the group is finalised.
router.get('/results/:event_id/:age_group_id/winners', requireRole(...posterRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const eventId = Number(req.params.event_id), ag = Number(req.params.age_group_id);
    const data = await computeGroup(eventId, ag, cfg);
    const top = data.results.filter((r) => r.place && r.place >= 1 && r.place <= 3).sort((a, b) => a.place - b.place);

    const regIds = top.map((r) => r.registration_id);
    const people = {};
    if (regIds.length) {
      const { rows } = await pool.query(
        `SELECT r.id AS registration_id,
                p.id AS participant_id, p.full_name AS p_name, p.photo_url AS p_photo, ps.name AS p_school,
                t.id AS team_id, t.team_name, t.poster_photo_url AS t_photo, tts.name AS t_school
           FROM registrations r
           LEFT JOIN participants p ON p.id = r.participant_id
           LEFT JOIN schools ps ON ps.id = p.school_id
           LEFT JOIN teams t ON t.id = r.team_id
           LEFT JOIN schools tts ON tts.id = t.school_id
          WHERE r.id = ANY($1)`, [regIds]);
      for (const x of rows) people[x.registration_id] = x;
    }
    const winners = top.map((r) => {
      const x = people[r.registration_id] || {};
      return {
        place: r.place, chest_number: r.chest_number, grade: r.grade,
        registration_id: r.registration_id,
        participant_id: x.participant_id || null,
        team_id: x.team_id || null,
        is_team: !!x.team_id,
        name: x.p_name || x.team_name || null,
        photo_url: x.p_photo || x.t_photo || null,
        school: x.p_school || x.t_school || null,
      };
    });

    const { rows: yc } = await pool.query(
      `SELECT event_year_label, kca_logo_url, its_logo_url, sponsor_logo_url, sponsor_name
         FROM year_config WHERE is_active = TRUE LIMIT 1`);
    const { rows: ev } = await pool.query(
      `SELECT e.event_name, e.event_code, e.event_kind, e.gender_split, c.name AS category_name,
              ag.code AS age_group_code, ag.label AS age_group_label,
              COALESCE(
                (SELECT MIN(sc.event_date) FROM schedule sc
                  WHERE sc.event_id = $1
                    AND ag.code = ANY(string_to_array(replace(sc.age_groups, ' ', ''), ','))),
                (SELECT MIN(event_date) FROM schedule WHERE event_id = $1)) AS event_date
         FROM events e LEFT JOIN categories c ON c.id = e.category_id
         LEFT JOIN age_groups ag ON ag.id = $2 WHERE e.id = $1`, [eventId, ag]);
    const state = await groupState(eventId, ag);
    res.json({ branding: yc[0] || {}, event: ev[0] || {}, state, winners });
  } catch (err) { next(err); }
});

// POST /results/winner-photo/:participant_id — replace a winner's photo for the poster
router.post('/results/winner-photo/:participant_id', requireRole(...posterRoles), posterUpload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image received (JPEG/PNG/WebP, max 8 MB)' });
    const url = `/uploads/${req.file.filename}`;
    const { rows } = await pool.query(
      `UPDATE participants SET photo_url = $1, updated_at = NOW() WHERE id = $2 RETURNING id`, [url, req.params.participant_id]);
    if (!rows[0]) return res.status(404).json({ error: 'Participant not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'UPDATE_WINNER_PHOTO', entity: 'participants', entityId: req.params.participant_id });
    res.json({ photo_url: url });
  } catch (err) { next(err); }
});

// POST /results/winner-photo-team/:team_id — replace a TEAM winner's poster photo
router.post('/results/winner-photo-team/:team_id', requireRole(...posterRoles), posterUpload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image received (JPEG/PNG/WebP, max 8 MB)' });
    const url = `/uploads/${req.file.filename}`;
    const { rows } = await pool.query(
      `UPDATE teams SET poster_photo_url = $1 WHERE id = $2 RETURNING id`, [url, req.params.team_id]);
    if (!rows[0]) return res.status(404).json({ error: 'Team not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'UPDATE_WINNER_PHOTO_TEAM', entity: 'teams', entityId: req.params.team_id });
    res.json({ photo_url: url });
  } catch (err) { next(err); }
});

// GET /results/winners-pack?from=YYYY-MM-DD&to=YYYY-MM-DD — a ZIP of the winners'
// photos (individually named) + a details sheet, for press/media, across all
// PUBLISHED groups whose event is scheduled in the date range (both optional).
// Poster images are produced separately and added to the folder by the team.
const ORD = ['', '1st', '2nd', '3rd'];
const safe = (v) => String(v || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'x';
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
router.get('/results/winners-pack', requireRole(...posterRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const from = req.query.from || null;
    const to = req.query.to || req.query.from || null;

    const { rows: groups } = await pool.query(
      `SELECT DISTINCT r.event_id, r.age_group_id
         FROM event_results er JOIN registrations r ON r.id = er.registration_id
        WHERE er.is_published = TRUE
          AND ( ($1::date IS NULL AND $2::date IS NULL)
             OR EXISTS (SELECT 1 FROM schedule s WHERE s.event_id = r.event_id
                        AND ($1::date IS NULL OR s.event_date >= $1)
                        AND ($2::date IS NULL OR s.event_date <= $2)
                        AND (s.age_groups IS NULL
                             OR (SELECT code FROM age_groups WHERE id = r.age_group_id)
                                = ANY(string_to_array(replace(s.age_groups, ' ', ''), ',')))) )`,
      [from, to]);

    if (!groups.length)
      return res.status(404).json({ error: 'No published results found for that date range.' });

    // Build details rows + the list of photos to include.
    const details = [];
    const photos = []; // { abs, zipName }
    const usedNames = new Set();
    for (const g of groups) {
      const eventId = Number(g.event_id), ag = Number(g.age_group_id);
      let data;
      try { data = await computeGroup(eventId, ag, cfg); } catch { continue; }
      const top = (data.results || []).filter((r) => r.place >= 1 && r.place <= 3).sort((a, b) => a.place - b.place);
      if (!top.length) continue;

      const { rows: meta } = await pool.query(
        `SELECT e.event_code, e.event_name, c.name AS category_name,
                ag.code AS age_group_code, ag.label AS age_group_label,
                to_char(COALESCE(
                  (SELECT MIN(sc.event_date) FROM schedule sc
                    WHERE sc.event_id = $1
                      AND ag.code = ANY(string_to_array(replace(sc.age_groups, ' ', ''), ','))),
                  (SELECT MIN(event_date) FROM schedule WHERE event_id = $1)), 'YYYY-MM-DD') AS event_date
           FROM events e LEFT JOIN categories c ON c.id = e.category_id
           LEFT JOIN age_groups ag ON ag.id = $2 WHERE e.id = $1`, [eventId, ag]);
      const m = meta[0] || {};

      const regIds = top.map((r) => r.registration_id);
      const people = {};
      if (regIds.length) {
        const { rows } = await pool.query(
          `SELECT r.id AS registration_id, p.full_name, p.photo_url, s.name AS school
             FROM registrations r JOIN participants p ON p.id = r.participant_id
             LEFT JOIN schools s ON s.id = p.school_id WHERE r.id = ANY($1)`, [regIds]);
        for (const x of rows) people[x.registration_id] = x;
      }

      for (const r of top) {
        const person = people[r.registration_id] || {};
        let photoFile = '';
        if (person.photo_url) {
          const base = path.basename(String(person.photo_url).split('?')[0]);
          const abs = path.join(uploadDir, base);
          if (base && fs.existsSync(abs)) {
            const ext = path.extname(base) || '.jpg';
            let name = `${safe(m.event_code)}_${safe(m.event_name)}_${safe(m.age_group_code)}_${ORD[r.place]}_${safe(person.full_name)}${ext}`;
            let n = 1;
            while (usedNames.has(name)) { name = name.replace(ext, `_${++n}${ext}`); }
            usedNames.add(name);
            photos.push({ abs, zipName: `photos/${name}` });
            photoFile = name;
          }
        }
        details.push([
          m.event_date || '', m.event_code || '', m.event_name || '', m.category_name || '',
          m.age_group_label || m.age_group_code || '', ORD[r.place], r.chest_number ?? '',
          person.full_name || '', person.school || '', r.grade || '', photoFile || (person.photo_url ? 'missing' : ''),
        ]);
      }
    }

    details.sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])) || Number(a[5][0]) - Number(b[5][0]));
    const header = ['Date', 'Event Code', 'Event', 'Category', 'Age Group', 'Place', 'Chest', 'Name', 'School', 'Grade', 'Photo File'];
    const csv = [header, ...details].map((row) => row.map(csvCell).join(',')).join('\n');

    let archiver;
    try { archiver = require('archiver'); }
    catch { return res.status(500).json({ error: 'The ZIP library is not available on the server yet — please redeploy.' }); }

    const suffix = from ? `_${from}${to && to !== from ? '_to_' + to : ''}` : '';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="winners-pack${suffix}.zip"`);
    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', (err) => { try { res.status(500).end(); } catch { /* noop */ } console.error('winners-pack zip error:', err.message); });
    archive.pipe(res);
    archive.append(csv, { name: 'winners-details.csv' });
    for (const ph of photos) archive.file(ph.abs, { name: ph.zipName });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'EXPORT_WINNERS_PACK',
      entity: 'event_results', details: { from, to, groups: groups.length, photos: photos.length } });
    await archive.finalize();
  } catch (err) { next(err); }
});

// POST /results/backfill-ranks — recompute & store final_rank for every
// finalised/published group (one-time fix for groups published before the
// final_rank column existed). Idempotent; safe to re-run.
router.post('/results/backfill-ranks', requireRole(...posterRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const { rows: groups } = await pool.query(
      `SELECT DISTINCT r.event_id, r.age_group_id
         FROM event_results er JOIN registrations r ON r.id = er.registration_id
        WHERE (er.is_finalised = TRUE OR er.is_published = TRUE)`);
    let updated = 0, done = 0;
    for (const g of groups) {
      try {
        const data = await computeGroup(Number(g.event_id), Number(g.age_group_id), cfg);
        for (const rr of data.results) {
          if (rr.final_rank == null) continue;
          const u = await pool.query(
            `UPDATE event_results SET final_rank = $1, updated_at = NOW() WHERE registration_id = $2`,
            [rr.final_rank, rr.registration_id]);
          updated += u.rowCount;
        }
        done += 1;
      } catch { /* skip a group that can't compute */ }
    }
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'BACKFILL_FINAL_RANKS', entity: 'event_results', details: { groups: done, updated } });
    res.json({ groups: done, updated });
  } catch (err) { next(err); }
});

// ── GET /api/admin/results/export.xlsx ───────────────────────────────────────
// Full results extract / backup: every completed (finalised or published) group,
// one row per participant — rank, place, grade, score %, points, school, teacher,
// DQ/over-time/extra-prize flags, and finalised/published status. Built from the
// same computeGroup engine the Results screen uses, so it always matches.
router.get('/results/export.xlsx', requireRole(...mediaRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });

    // Groups that have been judged to completion.
    const { rows: groups } = await pool.query(
      `SELECT DISTINCT r.event_id, r.age_group_id
         FROM event_results er JOIN registrations r ON r.id = er.registration_id
        WHERE (er.is_finalised = TRUE OR er.is_published = TRUE)`);

    // event_id + age-group-code -> earliest scheduled date (for the Date column).
    const dateMap = new Map();
    const { rows: sched } = await pool.query(
      `SELECT event_id, age_groups, to_char(event_date,'YYYY-MM-DD') AS d FROM schedule`);
    for (const r of sched) {
      for (const c of String(r.age_groups || '').split(', ').filter(Boolean)) {
        const k = `${r.event_id}|${c}`;
        if (!dateMap.has(k) || r.d < dateMap.get(k)) dateMap.set(k, r.d);
      }
    }

    const evCache = new Map();
    const eventMeta = async (eventId, agId) => {
      const k = `${eventId}|${agId}`;
      if (evCache.has(k)) return evCache.get(k);
      const { rows } = await pool.query(
        `SELECT e.event_code, e.event_name, e.event_kind, c.name AS category_name,
                ag.code AS ag_code, COALESCE(ag.label, ag.code) AS ag_label, ag.sort_order AS ag_sort
           FROM events e LEFT JOIN categories c ON c.id = e.category_id
           LEFT JOIN age_groups ag ON ag.id = $2 WHERE e.id = $1`, [eventId, agId]);
      const m = rows[0] || {};
      evCache.set(k, m);
      return m;
    };

    const teacher = (v) => (!v ? '' : v === 'NOT_APPLICABLE' ? 'Self-taught' : v);
    const placeLabel = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : n ? String(n) : '');
    const extraLabel = (t) => (t === 'additional_3rd' ? 'Additional 3rd' : t === 'consolation' ? 'Consolation' : '');

    const out = [];
    for (const g of groups) {
      let data, state;
      try {
        data = await computeGroup(Number(g.event_id), Number(g.age_group_id), cfg);
        state = await groupState(g.event_id, g.age_group_id);
      } catch { continue; }
      const meta = await eventMeta(g.event_id, g.age_group_id);
      const regIds = data.results.map((r) => r.registration_id);
      const info = new Map();
      if (regIds.length) {
        const { rows: nm } = await pool.query(
          `SELECT r.id, COALESCE(p.full_name, t.team_name) AS name, s.name AS school,
                  r.team_id, r.dance_teacher, r.music_teacher
             FROM registrations r
             LEFT JOIN participants p ON p.id = r.participant_id
             LEFT JOIN teams t ON t.id = r.team_id
             LEFT JOIN schools s ON s.id = COALESCE(p.school_id, t.school_id)
            WHERE r.id = ANY($1)`, [regIds]);
        nm.forEach((x) => info.set(x.id, x));
      }
      for (const r of data.results) {
        const i = info.get(r.registration_id) || {};
        out.push({
          _sort: [dateMap.get(`${g.event_id}|${meta.ag_code}`) || '9999', meta.category_name || '',
                  meta.event_code || '', Number(meta.ag_sort) || 999, r.final_rank || 999, r.chest_number || 0],
          date: dateMap.get(`${g.event_id}|${meta.ag_code}`) || '',
          category: meta.category_name || '',
          event_code: meta.event_code || '',
          event: meta.event_name || '',
          age_group: meta.ag_label || meta.ag_code || '',
          rank: r.is_disqualified ? '' : (r.final_rank ?? ''),
          place: placeLabel(r.place),
          grade: r.grade || '',
          score_pct: r.avg_pct == null ? '' : r.avg_pct,
          chest: r.chest_number || '',
          name: String(i.name || '').toUpperCase(),
          event_kind: meta.event_kind || '',
          team_id: i.team_id || null,
          school: i.school || '',
          dance_teacher: teacher(i.dance_teacher),
          music_teacher: teacher(i.music_teacher),
          rank_pts: Number(r.rank_points) || 0,
          grade_pts: Number(r.grade_points) || 0,
          bonus_pts: Number(r.participation_bonus_pts) || 0,
          total_pts: Number(r.total_points) || 0,
          disqualified: r.is_disqualified ? (r.dq_reason || 'Disqualified') : '',
          over_time: r.over_time ? 'Yes' : '',
          extra_prize: extraLabel(r.extra_prize_type),
          divergence: r.divergence_flag ? 'Yes' : '',
          finalised: state.finalised ? 'Yes' : 'No',
          published: state.published ? 'Yes' : 'No',
        });
      }
    }
    out.sort((a, b) => {
      for (let i = 0; i < a._sort.length; i++) {
        if (a._sort[i] < b._sort[i]) return -1;
        if (a._sort[i] > b._sort[i]) return 1;
      }
      return 0;
    });

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'KCA ITS'; wb.created = new Date();

    const cols = [
      { header: 'Date', key: 'date', width: 11 },
      { header: 'Category', key: 'category', width: 18 },
      { header: 'Event code', key: 'event_code', width: 11 },
      { header: 'Event', key: 'event', width: 26 },
      { header: 'Age group', key: 'age_group', width: 12 },
      { header: 'Rank', key: 'rank', width: 7 },
      { header: 'Prize', key: 'place', width: 8 },
      { header: 'Grade', key: 'grade', width: 7 },
      { header: 'Score %', key: 'score_pct', width: 9 },
      { header: 'Chest #', key: 'chest', width: 8 },
      { header: 'Name', key: 'name', width: 30 },
      { header: 'School', key: 'school', width: 24 },
      { header: 'Dance teacher', key: 'dance_teacher', width: 20 },
      { header: 'Music teacher', key: 'music_teacher', width: 20 },
      { header: 'Rank pts', key: 'rank_pts', width: 9 },
      { header: 'Grade pts', key: 'grade_pts', width: 9 },
      { header: 'Part. bonus', key: 'bonus_pts', width: 10 },
      { header: 'Total pts', key: 'total_pts', width: 9 },
      { header: 'Disqualified', key: 'disqualified', width: 18 },
      { header: 'Over time', key: 'over_time', width: 9 },
      { header: 'Extra prize', key: 'extra_prize', width: 14 },
      { header: 'Divergence', key: 'divergence', width: 10 },
      { header: 'Finalised', key: 'finalised', width: 9 },
      { header: 'Published', key: 'published', width: 9 },
    ];

    const ws = wb.addWorksheet('All results');
    ws.columns = cols;
    ws.getColumn('chest').numFmt = '0';
    out.forEach((r) => ws.addRow(r));
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    const lastCol = String.fromCharCode(64 + cols.length);
    ws.autoFilter = { from: 'A1', to: `${lastCol}1` };

    const headStyle = (ws2, lastCol) => {
      ws2.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      ws2.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
      ws2.views = [{ state: 'frozen', ySplit: 1 }];
      ws2.autoFilter = { from: 'A1', to: `${lastCol}1` };
    };
    const prizeCols = (nameHdr) => [
      { header: 'Date', key: 'date', width: 11 },
      { header: 'Category', key: 'category', width: 18 },
      { header: 'Event', key: 'event', width: 30 },
      { header: 'Age group', key: 'age_group', width: 12 },
      { header: 'Prize', key: 'place', width: 8 },
      { header: 'Chest #', key: 'chest', width: 8 },
      { header: nameHdr, key: 'name', width: 32 },
      { header: 'School', key: 'school', width: 24 },
      { header: 'Grade', key: 'grade', width: 7 },
      { header: 'Score %', key: 'score_pct', width: 9 },
    ];

    // Prize winners — Individual events.
    const wsI = wb.addWorksheet('Prize winners (Individual)');
    wsI.columns = prizeCols('Name');
    out.filter((r) => r.place && r.event_kind !== 'team').forEach((r) => wsI.addRow(r));
    headStyle(wsI, 'J');

    // Prize winners — Team events (one row per winning team).
    const teamWins = out.filter((r) => r.place && r.event_kind === 'team');
    const wsT = wb.addWorksheet('Prize winners (Team)');
    wsT.columns = prizeCols('Team');
    teamWins.forEach((r) => wsT.addRow(r));
    headStyle(wsT, 'J');

    // Team winners' members — the present roster (substitutes included, absentees
    // removed) of every winning team, for individual trophies & certificates.
    const wsM = wb.addWorksheet('Team winners - members');
    wsM.columns = [
      { header: 'Date', key: 'date', width: 11 },
      { header: 'Event', key: 'event', width: 30 },
      { header: 'Age group', key: 'age_group', width: 12 },
      { header: 'Prize', key: 'place', width: 8 },
      { header: 'Team', key: 'team', width: 30 },
      { header: 'Member name', key: 'member', width: 28 },
      { header: 'School', key: 'school', width: 24 },
      { header: 'Role', key: 'role', width: 12 },
    ];
    const teamIds = [...new Set(teamWins.map((r) => r.team_id).filter(Boolean))];
    const membersByTeam = new Map();
    if (teamIds.length) {
      const { rows: mem } = await pool.query(
        `SELECT tm.team_id, p.full_name AS member, s.name AS school,
                tm.is_captain, tm.is_substitute
           FROM team_members tm
           JOIN participants p ON p.id = tm.participant_id
           LEFT JOIN schools s ON s.id = p.school_id
          WHERE tm.team_id = ANY($1)
            AND COALESCE(tm.attendance_status, 'present') <> 'absent'
          ORDER BY tm.team_id, tm.is_captain DESC, tm.is_substitute, p.full_name`, [teamIds]);
      for (const m of mem) {
        if (!membersByTeam.has(m.team_id)) membersByTeam.set(m.team_id, []);
        membersByTeam.get(m.team_id).push(m);
      }
    }
    for (const r of teamWins) {
      const members = membersByTeam.get(r.team_id) || [];
      if (!members.length) {
        wsM.addRow({ date: r.date, event: r.event, age_group: r.age_group, place: r.place, team: r.name, member: '(no present members recorded)' });
        continue;
      }
      members.forEach((m) => wsM.addRow({
        date: r.date, event: r.event, age_group: r.age_group, place: r.place, team: r.name,
        member: String(m.member || '').toUpperCase(), school: m.school || '',
        role: m.is_captain ? 'Captain' : m.is_substitute ? 'Substitute' : 'Member',
      }));
    }
    headStyle(wsM, 'H');

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'EXPORT_RESULTS_XLSX', entity: 'event_results', details: { rows: out.length, groups: groups.length } });

    const buf = await wb.xlsx.writeBuffer();
    const label = String(cfg.event_year_label || 'ITS').replace(/[^A-Za-z0-9]+/g, '-');
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="results-${label}-${stamp}.xlsx"`);
    res.send(Buffer.from(buf));
  } catch (err) { next(err); }
});

router.computeGroup = computeGroup;
router.activeCfg = activeCfg;
router.groupState = groupState;

// ── GET /api/admin/results/placement-mismatches ──────────────────────────────
// Published individual contests whose STORED published placings differ from the
// CURRENT prize rule — e.g. a rank-3 child with no stored 3rd, published before
// the top-3 rule change. Read-only: it computes live and compares, changing
// nothing. Fix each by Unpublish -> Compute & save -> Publish on the Results screen.
router.get('/results/placement-mismatches', requireRole(...mediaRoles), async (req, res, next) => {
  try {
    const cfg = await activeCfg();
    if (!cfg) return res.status(400).json({ error: 'No active year' });
    const { rows: groups } = await pool.query(
      `SELECT DISTINCT r.event_id, r.age_group_id
         FROM event_results er JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = r.event_id
        WHERE e.event_kind = 'individual' AND er.is_published = TRUE`);
    const out = [];
    for (const g of groups) {
      const eventId = Number(g.event_id), ag = Number(g.age_group_id);
      let data;
      try { data = await computeGroup(eventId, ag, cfg); } catch { continue; }
      const { rows: stored } = await pool.query(
        `SELECT er.registration_id, er.prize_place
           FROM event_results er JOIN registrations r ON r.id = er.registration_id
          WHERE r.event_id = $1 AND r.age_group_id = $2 AND er.is_published = TRUE`,
        [eventId, ag]);
      const smap = new Map(stored.map((x) => [String(x.registration_id), x.prize_place ?? null]));
      const diffs = [];
      for (const rr of (data.results || [])) {
        const key = String(rr.registration_id);
        if (!smap.has(key) || rr.is_disqualified) continue;
        const storedPlace = smap.get(key);
        const computedPlace = (rr.place >= 1 && rr.place <= 3) ? rr.place : null;
        if (storedPlace !== computedPlace) {
          diffs.push({ registration_id: rr.registration_id, chest_number: rr.chest_number,
            stored: storedPlace, computed: computedPlace });
        }
      }
      if (!diffs.length) continue;
      const { rows: meta } = await pool.query(
        `SELECT e.event_code, e.event_name, c.name AS category_name,
                COALESCE(ag.label, ag.code) AS age_group_label
           FROM events e LEFT JOIN categories c ON c.id = e.category_id
           LEFT JOIN age_groups ag ON ag.id = $2 WHERE e.id = $1`, [eventId, ag]);
      const regIds = diffs.map((d) => d.registration_id);
      const { rows: names } = await pool.query(
        `SELECT r.id, COALESCE(p.full_name, t.team_name) AS name
           FROM registrations r LEFT JOIN participants p ON p.id = r.participant_id
           LEFT JOIN teams t ON t.id = r.team_id WHERE r.id = ANY($1)`, [regIds]);
      const nmap = new Map(names.map((x) => [String(x.id), x.name]));
      out.push({
        event_id: eventId, age_group_id: ag,
        event_code: meta[0]?.event_code, event_name: meta[0]?.event_name,
        category_name: meta[0]?.category_name, age_group_label: meta[0]?.age_group_label,
        mismatches: diffs.map((d) => ({ ...d, name: nmap.get(String(d.registration_id)) || '' })),
      });
    }
    out.sort((a, b) => (a.event_code || '').localeCompare(b.event_code || '')
      || (a.age_group_label || '').localeCompare(b.age_group_label || ''));
    res.json({ count: out.length, groups: out });
  } catch (err) { next(err); }
});

module.exports = router;

