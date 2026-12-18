// src/routes/admin.awards.routes.js  (mounted at /api/admin/awards)
// Rule #15: Group Championship = ONE award per age group (gender-agnostic).
// Rule #16: school awards = SUM(rank_points + grade_points + participation_bonus_pts) per school.
// Rule #24: Awards screen is Chairman-only (SuperAdmin allowed as system owner).
//
// Computed LIVE from the schema views (v_school_award_totals / v_group_championship),
// which aggregate FINALISED results (Stage 1). No separate `awards` table.
const express = require('express');
const pool = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { logAudit } = require('../utils/audit');

const router = express.Router();
router.use(authenticate, requireRole('Chairman', 'SuperAdmin'));

// A KCA member ID counts as real only if it contains a digit, is not all zeros,
// is at least 2 chars, and is not a junk token (Nil/No/NA/None/0 ...). Parents
// with a valid ID are treated as active members for the §5.4 audit (verify the
// actual membership manually); junk IDs are ignored.
const MEMBER_JUNK = new Set(['NA', 'NIL', 'NILL', 'NONE', 'NO', 'N0', 'NAN', 'NILNIL', 'ZERO', 'NILLL']);
function validMemberId(v) {
  if (!v) return false;
  const n = String(v).trim().toUpperCase().replace(/[\s.\-/]/g, '');
  if (n.length < 2) return false;
  if (/^0+$/.test(n)) return false;
  if (!/[0-9]/.test(n)) return false;
  if (MEMBER_JUNK.has(n)) return false;
  return true;
}

async function resolveYearId(param) {
  if (param && param !== 'active') return Number(param);
  const { rows } = await pool.query(`SELECT id FROM year_config WHERE is_active = TRUE LIMIT 1`);
  return rows[0]?.id || null;
}

// Teacher Awards (rule #17), Dance and Music awarded SEPARATELY. A normalised
// key (case-insensitive, trimmed, single-spaced) groups spelling variants so a
// teacher isn't split across rows; the display name is the most common spelling.
// Genuinely different spellings are merged by staff with the clean-up tool.
const tkey = (field) => `lower(btrim(regexp_replace(reg.${field}, '\\s+', ' ', 'g')))`;

// Best Teacher for ONE category (field = dance_teacher | music_teacher).
const teacherAwardSql = (field) => `
  SELECT mode() WITHIN GROUP (ORDER BY btrim(regexp_replace(reg.${field}, '\\s+', ' ', 'g'))) AS teacher_name,
         ${tkey(field)} AS tkey,
         ROUND(SUM(er.total_points)::numeric, 2) AS total_points,
         COUNT(*)::int AS entries
  FROM event_results er JOIN registrations reg ON reg.id = er.registration_id
  WHERE reg.year_id = $1 AND er.is_finalised = TRUE
    AND reg.${field} IS NOT NULL AND reg.${field} <> 'NOT_APPLICABLE' AND btrim(reg.${field}) <> ''
  GROUP BY ${tkey(field)}
  ORDER BY total_points DESC NULLS LAST, teacher_name`;

// All teachers in a category (finalised or not) — drives the clean-up tool.
const teacherListSql = (field) => `
  SELECT mode() WITHIN GROUP (ORDER BY btrim(regexp_replace(reg.${field}, '\\s+', ' ', 'g'))) AS teacher_name,
         ${tkey(field)} AS tkey,
         COUNT(*) FILTER (WHERE er.is_finalised)::int AS entries,
         COUNT(*)::int AS registrations,
         COUNT(DISTINCT btrim(reg.${field}))::int AS spellings,
         ROUND(COALESCE(SUM(er.total_points) FILTER (WHERE er.is_finalised), 0)::numeric, 2) AS total_points
  FROM registrations reg
  LEFT JOIN event_results er ON er.registration_id = reg.id
  WHERE reg.year_id = $1 AND reg.${field} IS NOT NULL AND reg.${field} <> 'NOT_APPLICABLE' AND btrim(reg.${field}) <> ''
  GROUP BY ${tkey(field)}
  ORDER BY teacher_name`;

// Top participants by TOTAL finalised points, within each age group (top 5,
// ties shown). Individual participants only (team entries excluded).
const ageGroupToppersSql = `
  SELECT * FROM (
    SELECT q.*, RANK() OVER (PARTITION BY q.age_group_id ORDER BY q.total_points DESC) AS rnk
    FROM (
      SELECT ag.id AS age_group_id, ag.label AS age_group_label, ag.code AS age_group_code, ag.sort_order,
             p.id AS participant_id, p.full_name, sch.name AS school,
             ROUND(SUM(er.total_points)::numeric, 2) AS total_points, COUNT(*)::int AS entries
      FROM event_results er
      JOIN registrations reg ON reg.id = er.registration_id
      JOIN participants p ON p.id = reg.participant_id
      JOIN age_groups ag ON ag.id = reg.age_group_id
      LEFT JOIN schools sch ON sch.id = p.school_id
      WHERE reg.year_id = $1 AND er.is_finalised = TRUE AND reg.participant_id IS NOT NULL
      GROUP BY ag.id, ag.label, ag.code, ag.sort_order, p.id, p.full_name, sch.name
    ) q
  ) r
  WHERE rnk <= 5
  ORDER BY sort_order NULLS LAST, rnk, full_name`;

// Overall top participants by TOTAL finalised points, within each event
// category across ALL age groups (top 5, ties shown). Individuals only.
const categoryToppersSql = `
  SELECT * FROM (
    SELECT q.*, RANK() OVER (PARTITION BY q.category_id ORDER BY q.total_points DESC) AS rnk
    FROM (
      SELECT c.id AS category_id, c.name AS category_name, c.sort_order,
             p.id AS participant_id, p.full_name, sch.name AS school,
             ROUND(SUM(er.total_points)::numeric, 2) AS total_points, COUNT(*)::int AS entries
      FROM event_results er
      JOIN registrations reg ON reg.id = er.registration_id
      JOIN participants p ON p.id = reg.participant_id
      JOIN events e ON e.id = reg.event_id
      JOIN categories c ON c.id = e.category_id
      LEFT JOIN schools sch ON sch.id = p.school_id
      WHERE reg.year_id = $1 AND er.is_finalised = TRUE AND reg.participant_id IS NOT NULL
      GROUP BY c.id, c.name, c.sort_order, p.id, p.full_name, sch.name
    ) q
  ) r
  WHERE rnk <= 5
  ORDER BY sort_order NULLS LAST, rnk, full_name`;

// GET /api/admin/awards/:year_id/standings   (year_id may be 'active')
router.get('/:year_id/standings', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });

    const { rows: schoolAwards } = await pool.query(
      `SELECT school_id, school_name, total_rank_points, total_grade_points,
              total_participation_pts, grand_total
       FROM v_school_award_totals WHERE year_id = $1
       ORDER BY grand_total DESC NULLS LAST, school_name`, [yearId]);

    const { rows: groupChampionship } = await pool.query(
      `SELECT age_group_id, age_group_label, school_id, school_name, total_points
       FROM v_group_championship WHERE year_id = $1
       ORDER BY age_group_label, total_points DESC NULLS LAST`, [yearId]);

    const { rows: danceTeacherAwards } = await pool.query(teacherAwardSql('dance_teacher'), [yearId]);
    const { rows: musicTeacherAwards } = await pool.query(teacherAwardSql('music_teacher'), [yearId]);
    const { rows: ageGroupToppers } = await pool.query(ageGroupToppersSql, [yearId]);
    const { rows: categoryToppers } = await pool.query(categoryToppersSql, [yearId]);

    res.json({ year_id: yearId, school_awards: schoolAwards, group_championship: groupChampionship,
      dance_teacher_awards: danceTeacherAwards, music_teacher_awards: musicTeacherAwards,
      age_group_toppers: ageGroupToppers, category_toppers: categoryToppers });
  } catch (err) { next(err); }
});

// ── Grand Finale award call-out ──────────────────────────────────────────────
// Per age group, the individual prize winners ordered by total points (desc),
// each with the prizes they won grouped 1st -> 2nd -> 3rd. Basis: finalised
// individual results (same total-points basis as the age-group toppers). Team
// prizes are awarded separately and are not included here.
async function computeFinaleRows(yearId) {
  const { rows: tot } = await pool.query(
    `SELECT p.id AS pid, p.full_name, sch.name AS school,
            ag.id AS ag_id, ag.label AS age_group_label, ag.sort_order AS ag_sort,
            ROUND(SUM(er.total_points)::numeric, 2) AS total_points,
            COUNT(*) FILTER (WHERE er.prize_place IN (1,2,3) AND COALESCE(er.is_disqualified,FALSE)=FALSE) AS prize_count
       FROM event_results er
       JOIN registrations reg ON reg.id = er.registration_id
       JOIN participants p ON p.id = reg.participant_id
       JOIN age_groups ag ON ag.id = reg.age_group_id
       LEFT JOIN schools sch ON sch.id = p.school_id
      WHERE reg.year_id = $1 AND er.is_finalised = TRUE AND reg.participant_id IS NOT NULL
      GROUP BY p.id, p.full_name, sch.name, ag.id, ag.label, ag.sort_order
     HAVING COUNT(*) FILTER (WHERE er.prize_place IN (1,2,3) AND COALESCE(er.is_disqualified,FALSE)=FALSE) > 0
      ORDER BY ag.sort_order NULLS LAST, total_points DESC NULLS LAST, p.full_name`, [yearId]);

  const { rows: prizes } = await pool.query(
    `SELECT reg.participant_id AS pid, e.event_name, e.event_code, er.prize_place,
            c.sort_order AS cat_sort
       FROM event_results er
       JOIN registrations reg ON reg.id = er.registration_id
       JOIN events e ON e.id = reg.event_id
       LEFT JOIN categories c ON c.id = e.category_id
      WHERE reg.year_id = $1 AND er.is_finalised = TRUE AND reg.participant_id IS NOT NULL
        AND er.prize_place IN (1,2,3) AND COALESCE(er.is_disqualified,FALSE)=FALSE
      ORDER BY reg.participant_id, er.prize_place, c.sort_order NULLS LAST, e.event_code`, [yearId]);

  const byPid = new Map();
  for (const r of prizes) {
    if (!byPid.has(r.pid)) byPid.set(r.pid, { 1: [], 2: [], 3: [] });
    byPid.get(r.pid)[r.prize_place].push(r.event_name);
  }
  const groups = [];
  let cur = null;
  for (const t of tot) {
    if (!cur || cur.ag_id !== t.ag_id) {
      cur = { ag_id: t.ag_id, label: t.age_group_label || 'Group', ag_sort: t.ag_sort, people: [] };
      groups.push(cur);
    }
    const pr = byPid.get(t.pid) || { 1: [], 2: [], 3: [] };
    cur.people.push({
      pid: t.pid, name: t.full_name, school: t.school || '',
      total_points: Number(t.total_points || 0),
      first: pr[1], second: pr[2], third: pr[3],
      prize_count: pr[1].length + pr[2].length + pr[3].length,
    });
  }
  return groups;
}

const sheetName = (s, i) => (String(s || `Group ${i + 1}`).replace(/[:\\/?*\[\]]/g, ' ').slice(0, 31) || `Group ${i + 1}`);

// GET /api/admin/awards/:year_id/finale-awards-xlsx — detailed call-out sheet per
// group: name, total points, and the prizes won (1st, then 2nd, then 3rd).
router.get('/:year_id/finale-awards-xlsx', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const { rows: yc } = await pool.query(`SELECT event_year_label FROM year_config WHERE id = $1`, [yearId]);
    const yearLabel = yc[0]?.event_year_label || 'ITS';
    const groups = await computeFinaleRows(yearId);

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); wb.creator = 'KCA ITS'; wb.created = new Date();
    if (!groups.length) wb.addWorksheet('No winners');
    const ORD = { first: 'FIRST', second: 'SECOND', third: 'THIRD' };
    groups.forEach((g, i) => {
      const ws = wb.addWorksheet(sheetName(g.label, i));
      ws.columns = [
        { header: 'Order', key: 'order', width: 7 },
        { header: 'Participant', key: 'name', width: 34 },
        { header: 'Total pts', key: 'total', width: 10 },
        { header: 'Count', key: 'count', width: 7 },
        { header: 'Prize', key: 'prize', width: 9 },
        { header: 'Event', key: 'event', width: 44 },
      ];
      ws.mergeCells('A1:F1');
      ws.getCell('A1').value = `${g.label} — Prize winners by total points — ${yearLabel}`;
      ws.getCell('A1').font = { bold: true, size: 13 };
      const hr = ws.addRow(['Order', 'Participant', 'Total pts', 'Count', 'Prize', 'Event']);
      hr.font = { bold: true };
      hr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }; });
      g.people.forEach((p, idx) => {
        // One row per prize, ordered FIRST -> SECOND -> THIRD. Count is this child's
        // running trophy number (its last value = how many trophies the child gets).
        // Participant details sit on the first prize row, which is bold with a top
        // border so each child is easy to find.
        const prizeRows = [];
        ['first', 'second', 'third'].forEach((lvl) => (p[lvl] || []).forEach((ev) => prizeRows.push({ prize: ORD[lvl], event: ev })));
        if (prizeRows.length === 0) prizeRows.push({ prize: '', event: '(no prize events)' });
        prizeRows.forEach((pr, j) => {
          const first = j === 0;
          const row = ws.addRow({
            order: first ? idx + 1 : '', name: first ? p.name : '',
            total: first ? p.total_points : '', count: j + 1, prize: pr.prize, event: pr.event,
          });
          if (first) {
            row.eachCell((c) => { c.border = { top: { style: 'thin', color: { argb: 'FFBFC7D1' } } }; });
            row.getCell('name').font = { bold: true };
          }
        });
      });
      ws.getColumn('total').numFmt = '0.##';
      ws.views = [{ state: 'frozen', ySplit: 2 }];
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ITS-finale-awards-${yearLabel}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

// GET /api/admin/awards/:year_id/finale-order-xlsx — volunteers' standing-order
// list per group: just the call sequence (name, points, prize counts).
router.get('/:year_id/finale-order-xlsx', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const { rows: yc } = await pool.query(`SELECT event_year_label FROM year_config WHERE id = $1`, [yearId]);
    const yearLabel = yc[0]?.event_year_label || 'ITS';
    const groups = await computeFinaleRows(yearId);

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); wb.creator = 'KCA ITS'; wb.created = new Date();
    if (!groups.length) wb.addWorksheet('No winners');
    groups.forEach((g, i) => {
      const ws = wb.addWorksheet(sheetName(g.label, i));
      ws.columns = [
        { header: 'Order', key: 'order', width: 7 },
        { header: 'Participant', key: 'name', width: 30 },
        { header: 'School', key: 'school', width: 26 },
        { header: 'Total pts', key: 'total', width: 10 },
        { header: '1st', key: 'c1', width: 6 },
        { header: '2nd', key: 'c2', width: 6 },
        { header: '3rd', key: 'c3', width: 6 },
        { header: 'Prizes', key: 'count', width: 8 },
      ];
      ws.mergeCells('A1:H1');
      ws.getCell('A1').value = `${g.label} — Standing order (call in this order) — ${yearLabel}`;
      ws.getCell('A1').font = { bold: true, size: 13 };
      const hr = ws.addRow(['Order', 'Participant', 'School', 'Total pts', '1st', '2nd', '3rd', 'Prizes']);
      hr.font = { bold: true };
      hr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }; });
      g.people.forEach((p, idx) => ws.addRow({
        order: idx + 1, name: p.name, school: p.school, total: p.total_points,
        c1: p.first.length, c2: p.second.length, c3: p.third.length, count: p.prize_count,
      }));
      ws.getColumn('total').numFmt = '0.##';
      ws.views = [{ state: 'frozen', ySplit: 2 }];
    });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ITS-finale-standing-order-${yearLabel}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

// GET /api/admin/awards/:year_id/teacher-entries?teacher=<name>
// View-only drill-down into one teacher's finalised entries: participant/team,
// event, age group, role (dance/music), prize and points — the rows that sum to
// the teacher's total.
router.get('/:year_id/teacher-entries', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const teacher = String(req.query.teacher || '').trim();
    if (!teacher) return res.status(400).json({ error: 'teacher query parameter is required' });
    const category = req.query.category === 'music' ? 'music' : 'dance';
    const field = category === 'music' ? 'music_teacher' : 'dance_teacher';
    // Match by normalised key so every spelling/case variant of this teacher is
    // included; ordered by participant name.
    const { rows } = await pool.query(
      `SELECT COALESCE(p.full_name, tm.team_name) AS entry_name,
              (reg.team_id IS NOT NULL) AS is_team,
              sch.name AS school,
              e.event_code, e.event_name, c.name AS category_name,
              ag.code AS age_group_code, ag.label AS age_group_label,
              er.prize_place, er.grade, er.total_points,
              '${category === 'music' ? 'Music' : 'Dance'}' AS taught_as
         FROM event_results er
         JOIN registrations reg ON reg.id = er.registration_id
         JOIN events e ON e.id = reg.event_id
         LEFT JOIN categories c ON c.id = e.category_id
         LEFT JOIN age_groups ag ON ag.id = reg.age_group_id
         LEFT JOIN participants p ON p.id = reg.participant_id
         LEFT JOIN teams tm ON tm.id = reg.team_id
         LEFT JOIN schools sch ON sch.id = COALESCE(p.school_id, tm.school_id)
        WHERE reg.year_id = $1 AND er.is_finalised = TRUE
          AND reg.${field} <> 'NOT_APPLICABLE'
          AND lower(btrim(regexp_replace(COALESCE(reg.${field}, ''), '\s+', ' ', 'g')))
            = lower(btrim(regexp_replace($2, '\s+', ' ', 'g')))
        ORDER BY entry_name`,
      [yearId, teacher]);
    res.json({ teacher, category, entries: rows });
  } catch (err) { next(err); }
});

// GET /api/admin/awards/:year_id/teacher-entries-xlsx
// Dance & music teacher names with each entry's result. Scored entries come from
// the actual results (event_results) so points/published are always correct even
// for consolidated/merged events; registered entries with no stored result (event
// cancelled, absent, not yet scored) are also listed, with a Status column saying
// which. Covers individual AND team events (team rows expanded to each member);
// the teacher is taken from the registration. Two sheets: Dance events, Music events.
router.get('/:year_id/teacher-entries-xlsx', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const { rows: yc } = await pool.query(`SELECT event_year_label FROM year_config WHERE id = $1`, [yearId]);
    const yearLabel = yc[0]?.event_year_label || 'ITS';

    // Start from the actual results so published entries and their points always
    // show. Using er.event_id (the event the result belongs to) keeps consolidated
    // events correct; team results expand to each member; reg carries the teachers.
    // Two parts: SCORED (from the actual results, correct for consolidated/merged
    // events) and REGISTERED-NO-RESULT (entries that never got a stored result —
    // event cancelled under-strength, absent, or not yet scored). A MERGE moves the
    // registration to the target event, so merged entries appear in the scored part
    // and never duplicate here. Team rows expand to each member in both parts.
    const sql = `
      WITH allrows AS (
        SELECT 'Scored' AS source, FALSE AS cancelled,
          CASE WHEN reg.team_id IS NOT NULL THEN 'Team' ELSE 'Individual' END AS kind,
          e.event_code, e.event_name, c.name AS category_name, c.sort_order AS cat_sort,
          ag.label AS age_group_label, ag.sort_order AS ag_sort,
          t.team_name, COALESCE(mp.full_name, p.full_name) AS participant,
          CASE WHEN reg.team_id IS NOT NULL
               THEN CASE WHEN tm.is_captain THEN 'Captain' WHEN tm.is_substitute THEN 'Substitute' ELSE 'Member' END
               ELSE NULL END AS role,
          COALESCE(msch.name, psch.name) AS school,
          reg.dance_teacher, reg.music_teacher,
          er.grade, er.rank_points, er.total_points::numeric AS total_points, er.prize_place,
          er.is_finalised, er.is_published
        FROM event_results er
        JOIN registrations reg ON reg.id = er.registration_id
        JOIN events e ON e.id = er.event_id
        LEFT JOIN categories c ON c.id = e.category_id
        LEFT JOIN age_groups ag ON ag.id = reg.age_group_id
        LEFT JOIN participants p ON p.id = reg.participant_id
        LEFT JOIN schools psch ON psch.id = p.school_id
        LEFT JOIN teams t ON t.id = reg.team_id
        LEFT JOIN team_members tm ON tm.team_id = t.id
        LEFT JOIN participants mp ON mp.id = tm.participant_id
        LEFT JOIN schools msch ON msch.id = COALESCE(mp.school_id, t.school_id)
        WHERE reg.year_id = $1
        UNION ALL
        SELECT 'Unscored' AS source,
          EXISTS (SELECT 1 FROM event_consolidations x
                   WHERE x.year_id = reg.year_id AND x.kind = 'cancel' AND x.reverted_at IS NULL
                     AND x.source_event_ids[1] = reg.event_id AND x.age_group_id = reg.age_group_id) AS cancelled,
          CASE WHEN reg.team_id IS NOT NULL THEN 'Team' ELSE 'Individual' END AS kind,
          e.event_code, e.event_name, c.name AS category_name, c.sort_order AS cat_sort,
          ag.label AS age_group_label, ag.sort_order AS ag_sort,
          t.team_name, COALESCE(mp.full_name, p.full_name) AS participant,
          CASE WHEN reg.team_id IS NOT NULL
               THEN CASE WHEN tm.is_captain THEN 'Captain' WHEN tm.is_substitute THEN 'Substitute' ELSE 'Member' END
               ELSE NULL END AS role,
          COALESCE(msch.name, psch.name) AS school,
          reg.dance_teacher, reg.music_teacher,
          NULL::text AS grade, NULL::int AS rank_points, NULL::numeric AS total_points,
          NULL::int AS prize_place, NULL::boolean AS is_finalised, NULL::boolean AS is_published
        FROM registrations reg
        JOIN events e ON e.id = reg.event_id
        LEFT JOIN categories c ON c.id = e.category_id
        LEFT JOIN age_groups ag ON ag.id = reg.age_group_id
        LEFT JOIN participants p ON p.id = reg.participant_id
        LEFT JOIN schools psch ON psch.id = p.school_id
        LEFT JOIN teams t ON t.id = reg.team_id
        LEFT JOIN team_members tm ON tm.team_id = t.id
        LEFT JOIN participants mp ON mp.id = tm.participant_id
        LEFT JOIN schools msch ON msch.id = COALESCE(mp.school_id, t.school_id)
        WHERE reg.year_id = $1
          AND NOT EXISTS (SELECT 1 FROM event_results er2 WHERE er2.registration_id = reg.id)
      )
      SELECT * FROM allrows
      ORDER BY cat_sort NULLS LAST, event_code, ag_sort NULLS LAST, team_name NULLS FIRST, participant, source`;
    const { rows } = await pool.query(sql, [yearId]);

    // Classify each row into the Dance or Music sheet. Individual events carry a
    // Natya/Sangeet category; team events sit in a generic 'Team Event' category,
    // so for those we read the event name (a '...Song'/Nadanpattu is music; a
    // dance/Tableau/Mime is dance).
    const teamCat = (c) => /team event/i.test(c || '');
    const isMusic = (r) => /sangeet|music|song/i.test(r.category_name || '')
      || (teamCat(r.category_name) && /song|pattu/i.test(r.event_name || ''));
    const isDance = (r) => /natya|dance/i.test(r.category_name || '')
      || (teamCat(r.category_name) && /dance|tableau|mime/i.test(r.event_name || ''));
    const ord = { 1: '1st', 2: '2nd', 3: '3rd' };
    const clean = (v) => (v && v !== 'NOT_APPLICABLE' && String(v).trim() ? String(v).trim() : '');
    const statusOf = (r) => (r.source === 'Scored'
      ? (r.is_published ? 'Published' : r.is_finalised ? 'Finalised' : 'Scored (draft)')
      : (r.cancelled ? 'Event cancelled' : 'Not scored'));

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); wb.creator = 'KCA ITS'; wb.created = new Date();
    const cols = (teacherHdr) => [
      { header: 'Event code', key: 'event_code', width: 11 },
      { header: 'Event', key: 'event_name', width: 28 },
      { header: 'Category', key: 'category_name', width: 16 },
      { header: 'Age group', key: 'age_group_label', width: 12 },
      { header: 'Type', key: 'kind', width: 10 },
      { header: 'Team', key: 'team_name', width: 24 },
      { header: 'Participant', key: 'participant', width: 26 },
      { header: 'Role', key: 'role', width: 10 },
      { header: 'School', key: 'school', width: 24 },
      { header: teacherHdr, key: 'teacher', width: 24 },
      { header: 'Grade', key: 'grade', width: 7 },
      { header: 'Rank pts', key: 'rank_points', width: 9 },
      { header: 'Total pts', key: 'total_points', width: 9 },
      { header: 'Prize', key: 'prize', width: 7 },
      { header: 'Finalised', key: 'finalised', width: 10 },
      { header: 'Published', key: 'published', width: 10 },
      { header: 'Status', key: 'status', width: 16 },
    ];
    const mkSheet = (title, teacherHdr, pick, field) => {
      const ws = wb.addWorksheet(title);
      ws.columns = cols(teacherHdr);
      const hr = ws.getRow(1); hr.font = { bold: true };
      hr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }; });
      rows.filter((r) => pick(r)).forEach((r) => ws.addRow({
        event_code: r.event_code, event_name: r.event_name, category_name: r.category_name,
        age_group_label: r.age_group_label, kind: r.kind, team_name: r.team_name || '',
        participant: r.participant || '', role: r.role || '', school: r.school || '',
        teacher: clean(r[field]), grade: r.grade || '',
        rank_points: r.rank_points == null ? '' : Number(r.rank_points),
        total_points: r.total_points == null ? '' : Number(r.total_points),
        prize: ord[r.prize_place] || '',
        finalised: r.is_finalised == null ? '' : (r.is_finalised ? 'Yes' : 'No'),
        published: r.is_published == null ? '' : (r.is_published ? 'Yes' : 'No'),
        status: statusOf(r),
      }));
      ws.views = [{ state: 'frozen', ySplit: 1 }];
    };
    mkSheet('Dance events', 'Dance teacher', isDance, 'dance_teacher');
    mkSheet('Music events', 'Music teacher', isMusic, 'music_teacher');

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="ITS-teacher-entries-${yearLabel}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) { next(err); }
});

// GET /api/admin/awards/:year_id/teachers?category=dance|music — distinct
// teachers (sorted by name) with entry counts and points, for the clean-up tool.
router.get('/:year_id/teachers', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const field = req.query.category === 'music' ? 'music_teacher' : 'dance_teacher';
    const { rows } = await pool.query(teacherListSql(field), [yearId]);
    res.json({ category: field === 'music_teacher' ? 'music' : 'dance', teachers: rows });
  } catch (err) { next(err); }
});

// POST /api/admin/awards/:year_id/teachers/rename { category, from, to }
// Merge/rename a teacher: set every registration whose <category>_teacher matches
// `from` (case/space-insensitive) to `to`. Merges if `to` already exists.
router.post('/:year_id/teachers/rename', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const field = req.body.category === 'music' ? 'music_teacher' : 'dance_teacher';
    const from = String(req.body.from || '').trim();
    const to = String(req.body.to || '').trim();
    if (!from || !to) return res.status(400).json({ error: 'from and to are required' });
    const { rows } = await pool.query(
      `UPDATE registrations SET ${field} = $3, updated_at = now()
        WHERE year_id = $1 AND ${field} IS NOT NULL AND ${field} <> 'NOT_APPLICABLE'
          AND lower(btrim(regexp_replace(${field}, '\s+', ' ', 'g')))
            = lower(btrim(regexp_replace($2, '\s+', ' ', 'g')))
        RETURNING id`, [yearId, from, to]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'RENAME_TEACHER', entity: 'registrations',
      details: { category: field, from, to, updated: rows.length } });
    res.json({ updated: rows.length, from, to });
  } catch (err) { next(err); }
});

// GET /api/admin/awards/:year_id/export  -> CSV (both tables stacked)
router.get('/:year_id/export', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const { rows: schools } = await pool.query(
      `SELECT school_name, total_rank_points, total_grade_points, total_participation_pts, grand_total
       FROM v_school_award_totals WHERE year_id = $1 ORDER BY grand_total DESC NULLS LAST`, [yearId]);
    const { rows: groups } = await pool.query(
      `SELECT age_group_label, school_name, total_points
       FROM v_group_championship WHERE year_id = $1 ORDER BY age_group_label, total_points DESC NULLS LAST`, [yearId]);
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [];
    lines.push('SCHOOL AWARDS (rule #16)');
    lines.push('school,rank_points,grade_points,participation_pts,grand_total');
    schools.forEach((r) => lines.push([r.school_name, r.total_rank_points, r.total_grade_points, r.total_participation_pts, r.grand_total].map(q).join(',')));
    lines.push('');
    lines.push('GROUP CHAMPIONSHIP (rule #15)');
    lines.push('age_group,school,total_points');
    groups.forEach((r) => lines.push([r.age_group_label, r.school_name, r.total_points].map(q).join(',')));
    const { rows: danceT } = await pool.query(teacherAwardSql('dance_teacher'), [yearId]);
    const { rows: musicT } = await pool.query(teacherAwardSql('music_teacher'), [yearId]);
    lines.push('');
    lines.push('BEST DANCE TEACHER (rule #17)');
    lines.push('teacher,entries,total_points');
    danceT.forEach((r) => lines.push([r.teacher_name, r.entries, r.total_points].map(q).join(',')));
    lines.push('');
    lines.push('BEST MUSIC TEACHER (rule #17)');
    lines.push('teacher,entries,total_points');
    musicT.forEach((r) => lines.push([r.teacher_name, r.entries, r.total_points].map(q).join(',')));
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="awards_${yearId}.csv"`);
    res.send(lines.join('\n'));
  } catch (err) { next(err); }
});

// GET /api/admin/awards/:year_id/trophy-count  (year_id may be 'active')
// Trophies to procure.
//  Individual (projected maximum): for each individual event x age-group cell
//  that is going ahead (event not cancelled, cell not consolidation-cancelled),
//  project 1st/2nd/3rd capped by the number of entrants — a cell with 2 entrants
//  counts a 1st + 2nd only, a cell with 1 counts a 1st only. Active entrants =
//  status registered/attended. Also reports what is already DECIDED (published).
//  Teams: one trophy per team member (substitutes included) across every team
//  in non-cancelled team events.
async function computeTrophyCount(yearId) {
    // Individual cells + entrant counts (projected max).
    const { rows: cells } = await pool.query(
      `SELECT r.event_id, r.age_group_id, COUNT(*)::int AS n,
              e.event_code, e.event_name, c.name AS category_name, c.sort_order AS cat_sort,
              ag.code AS age_group_code, ag.label AS age_group_label, ag.sort_order AS ag_sort,
              EXISTS (SELECT 1 FROM event_results er JOIN registrations r2 ON r2.id = er.registration_id
                       WHERE r2.event_id = r.event_id AND r2.age_group_id = r.age_group_id
                         AND er.is_published = TRUE) AS published
         FROM registrations r
         JOIN events e ON e.id = r.event_id
         LEFT JOIN categories c ON c.id = e.category_id
         LEFT JOIN age_groups ag ON ag.id = r.age_group_id
        WHERE r.year_id = $1 AND e.event_kind = 'individual' AND e.is_cancelled = FALSE
          AND r.participant_id IS NOT NULL
          AND r.status IN ('registered','attended')
          AND NOT EXISTS (SELECT 1 FROM event_consolidations x
                           WHERE x.kind = 'cancel' AND x.reverted_at IS NULL
                             AND x.source_event_ids[1] = r.event_id AND x.age_group_id = r.age_group_id)
        GROUP BY r.event_id, r.age_group_id, e.event_code, e.event_name, c.name, c.sort_order,
                 ag.code, ag.label, ag.sort_order
        ORDER BY cat_sort NULLS LAST, event_code, ag_sort NULLS LAST`, [yearId]);

    let first = 0, second = 0, third = 0, cellsPublished = 0;
    const cellRows = cells.map((r) => {
      if (r.n >= 2) { first += 1; second += 1; }
      if (r.n >= 3) third += 1;
      if (r.published) cellsPublished += 1;
      return {
        event_code: r.event_code, event_name: r.event_name,
        category_name: r.category_name, age_group_code: r.age_group_code,
        age_group_label: r.age_group_label, entrants: r.n,
        trophies: r.n < 2 ? 0 : Math.min(3, r.n), published: !!r.published };
    });

    // Already DECIDED (published) individual places — catches ties (e.g. two 2nds).
    const { rows: decided } = await pool.query(
      `SELECT er.prize_place, COUNT(*)::int AS n
         FROM event_results er
         JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = er.event_id
        WHERE r.year_id = $1 AND e.event_kind = 'individual' AND er.is_published = TRUE
          AND COALESCE(er.is_disqualified, FALSE) = FALSE AND er.prize_place IN (1,2,3)
        GROUP BY er.prize_place`, [yearId]);
    const dmap = { 1: 0, 2: 0, 3: 0 };
    for (const d of decided) dmap[d.prize_place] = d.n;
    const { rows: extras } = await pool.query(
      `SELECT er.extra_prize_type, COUNT(*)::int AS n
         FROM event_results er
         JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = er.event_id
        WHERE r.year_id = $1 AND e.event_kind = 'individual' AND er.is_published = TRUE
          AND COALESCE(er.is_disqualified, FALSE) = FALSE
          AND er.extra_prize_type IS NOT NULL
        GROUP BY er.extra_prize_type`, [yearId]);
    const extraMap = { additional_3rd: 0, consolation: 0 };
    for (const x of extras) extraMap[x.extra_prize_type] = x.n;

    // Line-by-line list of every published individual result carrying an extra
    // prize, so the actual grants can be verified (and any wrong one spotted).
    const { rows: extraDetail } = await pool.query(
      `SELECT e.event_code, e.event_name, ag.code AS age_group_code,
              ca.chest_number, p.full_name AS name, er.extra_prize_type,
              COALESCE(er.is_disqualified, FALSE) AS disqualified
         FROM event_results er
         JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = er.event_id
         LEFT JOIN age_groups ag ON ag.id = r.age_group_id
         LEFT JOIN participants p ON p.id = r.participant_id
         LEFT JOIN chest_assignments ca ON ca.registration_id = r.id
        WHERE r.year_id = $1 AND e.event_kind = 'individual' AND er.is_published = TRUE
          AND er.extra_prize_type IS NOT NULL
        ORDER BY e.event_code, ag.sort_order NULLS LAST, ca.chest_number NULLS LAST`, [yearId]);

    // Teams — per (event x age group) contest, the top min(teams,3) teams win
    // (1 team -> 1st only; 2 -> 1st,2nd; 3+ -> top 3). Every member of a winning
    // team (substitutes included) gets a trophy. Projection takes the LARGEST
    // teams in each cell as the upper bound; 'decided' uses published placings.
    const { rows: teamRows } = await pool.query(
      `SELECT t.event_id, t.age_group_id, e.event_code, e.event_name,
              ag.code AS age_group_code, ag.sort_order AS ag_sort,
              t.id AS team_id, COUNT(tm.id)::int AS member_count
         FROM teams t
         JOIN events e ON e.id = t.event_id
         LEFT JOIN age_groups ag ON ag.id = t.age_group_id
         LEFT JOIN team_members tm ON tm.team_id = t.id
        WHERE t.year_id = $1 AND e.event_kind = 'team' AND e.is_cancelled = FALSE
        GROUP BY t.event_id, t.age_group_id, e.event_code, e.event_name, ag.code, ag.sort_order, t.id
        ORDER BY e.event_code, ag_sort NULLS LAST`, [yearId]);
    const teamCells = new Map();
    for (const r of teamRows) {
      const key = `${r.event_id}:${r.age_group_id}`;
      if (!teamCells.has(key)) teamCells.set(key, {
        event_code: r.event_code, event_name: r.event_name,
        age_group_code: r.age_group_code, sizes: [] });
      teamCells.get(key).sizes.push(r.member_count || 0);
    }
    let teamTrophies = 0, teamWinningTeams = 0, teamTotalTeams = 0;
    let teamFirst = 0, teamSecond = 0, teamThird = 0;
    const teamCellRows = [];
    for (const cell of teamCells.values()) {
      const sizes = cell.sizes.slice().sort((a, b) => b - a);
      const winners = Math.min(sizes.length, 3);
      // Projection assigns 1st to the largest team, 2nd to the next, 3rd to the next.
      const p1 = winners >= 1 ? (sizes[0] || 0) : 0;
      const p2 = winners >= 2 ? (sizes[1] || 0) : 0;
      const p3 = winners >= 3 ? (sizes[2] || 0) : 0;
      const trophies = p1 + p2 + p3;
      teamFirst += p1; teamSecond += p2; teamThird += p3;
      teamTrophies += trophies; teamWinningTeams += winners; teamTotalTeams += sizes.length;
      teamCellRows.push({ event_code: cell.event_code, event_name: cell.event_name,
        age_group_code: cell.age_group_code, teams: sizes.length,
        winning_teams: winners, first: p1, second: p2, third: p3, trophies });
    }
    // Decided (published) team trophies: members of teams actually placed 1-3.
    const { rows: tdec } = await pool.query(
      `SELECT COALESCE(SUM(mc.n), 0)::int AS trophies, COUNT(*)::int AS winning_teams
         FROM event_results er
         JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = er.event_id
         JOIN teams t ON t.id = r.team_id
         JOIN LATERAL (SELECT COUNT(*)::int AS n FROM team_members tm WHERE tm.team_id = t.id) mc ON TRUE
        WHERE r.year_id = $1 AND e.event_kind = 'team' AND er.is_published = TRUE
          AND COALESCE(er.is_disqualified, FALSE) = FALSE AND er.prize_place IN (1,2,3)`, [yearId]);
    const teamDecided = tdec[0] || { trophies: 0, winning_teams: 0 };

    // ACTUAL present members of the winning teams, by place (absentees removed,
    // substitutes included) — matches the Results export 'Team winners - members'.
    const { rows: tpres } = await pool.query(
      `SELECT er.prize_place, COUNT(*)::int AS members
         FROM event_results er
         JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = er.event_id
         JOIN teams t ON t.id = r.team_id
         JOIN team_members tm ON tm.team_id = t.id
        WHERE r.year_id = $1 AND e.event_kind = 'team'
          AND (er.is_finalised = TRUE OR er.is_published = TRUE)
          AND COALESCE(er.is_disqualified, FALSE) = FALSE AND er.prize_place IN (1,2,3)
          AND COALESCE(tm.attendance_status, 'present') <> 'absent'
        GROUP BY er.prize_place`, [yearId]);
    const tp = { 1: 0, 2: 0, 3: 0 };
    for (const x of tpres) tp[x.prize_place] = x.members;
    const teamPresent = { first: tp[1], second: tp[2], third: tp[3], total: tp[1] + tp[2] + tp[3] };
    const { rows: twt } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM event_results er
         JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = er.event_id
        WHERE r.year_id = $1 AND e.event_kind = 'team'
          AND (er.is_finalised = TRUE OR er.is_published = TRUE)
          AND COALESCE(er.is_disqualified, FALSE) = FALSE AND er.prize_place IN (1,2,3)`, [yearId]);
    const teamPresentTeams = twt[0]?.n || 0;

    const individualProjectedTotal = first + second + third;
    return {
      year_id: yearId,
      individual: {
        projected: { first, second, third, total: individualProjectedTotal },
        cells_total: cells.length,
        cells_published: cellsPublished,
        decided_published: { first: dmap[1], second: dmap[2], third: dmap[3],
          additional_3rd: extraMap.additional_3rd, consolation: extraMap.consolation },
        extra_detail: extraDetail,
        cells: cellRows,
      },
      team: {
        projected: { first: teamFirst, second: teamSecond, third: teamThird, total: teamTrophies },
        trophies: teamTrophies,
        winning_teams: teamWinningTeams,
        total_teams: teamTotalTeams,
        decided: { trophies: teamDecided.trophies, winning_teams: teamDecided.winning_teams },
        present: teamPresent, present_teams: teamPresentTeams,
        cells: teamCellRows,
      },
      grand_total: individualProjectedTotal + teamTrophies,
    };
}

router.get('/:year_id/trophy-count', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    res.json(await computeTrophyCount(yearId));
  } catch (err) { next(err); }
});

// GET /api/admin/awards/:year_id/trophy-count-xlsx — shop order workbook.
router.get('/:year_id/trophy-count-xlsx', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const { rows: yc } = await pool.query(
      `SELECT event_year_label FROM year_config WHERE id = $1`, [yearId]);
    const yearLabel = yc[0] && yc[0].event_year_label ? yc[0].event_year_label : 'ITS';
    const d = await computeTrophyCount(yearId);
    const ip = d.individual.projected, tp = d.team.projected;
    const tpres = d.team.present || tp; // actual present members of placed teams
    const add3 = (d.individual.decided_published && d.individual.decided_published.additional_3rd) || 0;

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'KCA ITS'; wb.created = new Date();

    // Sheet 1 — Shop Order (what to send the trophy shop).
    const ws = wb.addWorksheet('Shop Order');
    ws.mergeCells('A1:C1');
    ws.getCell('A1').value = `Trophy order \u2014 ${yearLabel}`;
    ws.getCell('A1').font = { bold: true, size: 14 };
    ws.addRow([]);
    const head = ws.addRow(['Trophy type', 'Place', 'Quantity']);
    head.font = { bold: true };
    head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }; });
    const rows = [
      ['Individual', '1st place', ip.first],
      ['Individual', '2nd place', ip.second],
      ['Individual', '3rd place', ip.third + add3],
      ['Individual', 'Subtotal', ip.total + add3],
      ['Team', '1st place', tpres.first],
      ['Team', '2nd place', tpres.second],
      ['Team', '3rd place', tpres.third],
      ['Team', 'Subtotal', tpres.total],
    ];
    rows.forEach((r) => {
      const row = ws.addRow(r);
      if (r[1] === 'Subtotal') row.font = { bold: true, italic: true };
    });
    const grand = ws.addRow(['TOTAL (all trophies)', '', ip.total + add3 + tpres.total]);
    grand.font = { bold: true };
    ws.columns = [{ width: 24 }, { width: 14 }, { width: 12 }];
    ws.addRow([]);
    const note = ws.addRow([`Note: Individual and Team trophies are different types. Individual figures are the projected maximum from current entries; 3rd place includes ${add3} additional 3rd prize(s) granted, so it matches the Results export. Team figures are the ACTUAL present members of the winning teams (absentees removed, substitutes included) — they match the Results export 'Team winners - members' sheet. (Pre-results estimate, counting absentees: Team 1st ${tp.first} · 2nd ${tp.second} · 3rd ${tp.third}.)`]);
    ws.mergeCells(note.number, 1, note.number, 3);
    note.getCell(1).alignment = { wrapText: true };
    note.getCell(1).font = { italic: true, color: { argb: 'FF666666' } };
    ws.getRow(note.number).height = 46;

    // Sheet 2 — Individual detail.
    const wi = wb.addWorksheet('Individual detail');
    wi.columns = [
      { header: 'Event', key: 'ev', width: 34 },
      { header: 'Group', key: 'ag', width: 10 },
      { header: 'Entrants', key: 'n', width: 10 },
      { header: '1st', key: 'p1', width: 6 },
      { header: '2nd', key: 'p2', width: 6 },
      { header: '3rd', key: 'p3', width: 6 },
      { header: 'Trophies', key: 't', width: 10 },
    ];
    d.individual.cells.forEach((r) => wi.addRow({
      ev: `${r.event_code} ${r.event_name}`, ag: r.age_group_code,
      n: r.entrants, p1: r.entrants >= 1 ? 1 : 0, p2: r.entrants >= 2 ? 1 : 0,
      p3: r.entrants >= 3 ? 1 : 0, t: r.trophies }));
    wi.getRow(1).font = { bold: true };
    wi.views = [{ state: 'frozen', ySplit: 1 }];

    // Sheet 3 — Team detail (members per winning place).
    const wt = wb.addWorksheet('Team detail');
    wt.columns = [
      { header: 'Event', key: 'ev', width: 36 },
      { header: 'Group', key: 'ag', width: 10 },
      { header: 'Teams', key: 'teams', width: 8 },
      { header: 'Winning', key: 'win', width: 9 },
      { header: '1st (members)', key: 'p1', width: 14 },
      { header: '2nd (members)', key: 'p2', width: 14 },
      { header: '3rd (members)', key: 'p3', width: 14 },
      { header: 'Trophies', key: 't', width: 10 },
    ];
    d.team.cells.forEach((r) => wt.addRow({
      ev: `${r.event_code} ${r.event_name}`, ag: r.age_group_code || '',
      teams: r.teams, win: r.winning_teams, p1: r.first, p2: r.second, p3: r.third, t: r.trophies }));
    wt.getRow(1).font = { bold: true };
    wt.views = [{ state: 'frozen', ySplit: 1 }];

    // Sheet 4 — the additional 3rds counted above, itemised for verification.
    const a3 = (d.individual.extra_detail || []).filter((r) => r.extra_prize_type === 'additional_3rd' && !r.disqualified);
    const wa = wb.addWorksheet('Additional 3rds');
    wa.columns = [
      { header: 'Event', key: 'ev', width: 34 },
      { header: 'Group', key: 'ag', width: 10 },
      { header: 'Chest', key: 'chest', width: 8 },
      { header: 'Participant', key: 'name', width: 26 },
    ];
    a3.forEach((r) => wa.addRow({ ev: `${r.event_code || ''} ${r.event_name || ''}`.trim(),
      ag: r.age_group_code || '', chest: r.chest_number ?? '', name: String(r.name || '').toUpperCase() }));
    wa.addRow({});
    const a3tot = wa.addRow({ name: 'TOTAL additional 3rd trophies', chest: a3.length }); a3tot.font = { bold: true };
    wa.getRow(1).font = { bold: true };
    wa.views = [{ state: 'frozen', ySplit: 1 }];

    const buf = await wb.xlsx.writeBuffer();
    const label = String(yearLabel).replace(/[^A-Za-z0-9]+/g, '-');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="trophy-order-${label}.xlsx"`);
    res.send(Buffer.from(buf));
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// GET /:year_id/championship-audit  (Chairman/SuperAdmin)
// Applies the General Rules §5 qualification criteria to FINALISED individual
// results + team participation, and reports each candidate with per-criterion
// pass/fail so the Chairman can verify the winners. Read-only. Gender and KCA
// membership are read from participants (participants.gender / membership_status).
// Team-event points are NOT added to championship totals (§4); team
// participation and team A/B grade are used only as qualifiers.
// ---------------------------------------------------------------------------
async function computeChampionship(yearId) {
    const { rows: ycRows } = await pool.query(
      `SELECT member_subscription_upto FROM year_config WHERE id = $1`, [yearId]);
    const requiredUpto = ycRows[0]?.member_subscription_upto || null;

    const { rows: ind } = await pool.query(
      `SELECT p.id AS pid, p.full_name, p.gender,
              COALESCE(sch.name,'') AS school,
              ag.id AS ag_id, ag.label AS ag_label, ag.sort_order AS ag_sort,
              c.name AS cat_name, c.sort_order AS cat_sort,
              er.prize_place, er.grade,
              (er.rank_points + er.grade_points)::float AS pts,
              er.is_published,
              u.kca_member_no AS member_no, u.membership_status AS member_status
         FROM event_results er
         JOIN registrations reg ON reg.id = er.registration_id
         JOIN participants p    ON p.id = reg.participant_id
         LEFT JOIN users u      ON u.id = p.created_by
         JOIN events e          ON e.id = reg.event_id
         JOIN categories c      ON c.id = e.category_id
         JOIN age_groups ag     ON ag.id = reg.age_group_id
         LEFT JOIN schools sch  ON sch.id = p.school_id
        WHERE reg.year_id = $1 AND er.is_finalised = TRUE
          AND reg.participant_id IS NOT NULL AND e.event_kind = 'individual'
          AND COALESCE(er.is_disqualified, FALSE) = FALSE`, [yearId]);

    const { rows: team } = await pool.query(
      `SELECT tm.participant_id AS pid, e.event_name,
              tm.attendance_status AS att, er.grade AS team_grade,
              er.prize_place AS team_place
         FROM team_members tm
         JOIN teams t           ON t.id = tm.team_id
         JOIN registrations reg ON reg.team_id = t.id
         JOIN events e          ON e.id = reg.event_id
         LEFT JOIN event_results er ON er.registration_id = reg.id AND er.is_finalised = TRUE
        WHERE t.year_id = $1 AND e.event_kind = 'team'
          AND COALESCE(e.is_cancelled, FALSE) = FALSE`, [yearId]);

    const P = new Map();
    const get = (r) => {
      if (!P.has(r.pid)) P.set(r.pid, {
        pid: r.pid, name: r.full_name, school: r.school,
        gender: r.gender || null,
        member_no: r.member_no || null, member_status: r.member_status || null,
        member: validMemberId(r.member_no),
        ag_id: r.ag_id, ag_label: r.ag_label, ag_sort: r.ag_sort,
        firsts: 0, seconds: 0, thirds: 0, aGrades: 0,
        catPrize: new Set(), cat: new Map(), unpublished: 0,
        team: { participated: false, ab: false, events: [] },
      });
      return P.get(r.pid);
    };
    for (const r of ind) {
      const d = get(r);
      const pts = Number(r.pts) || 0;
      if (r.grade === 'A') d.aGrades += 1;
      if (r.prize_place === 1) d.firsts += 1;
      else if (r.prize_place === 2) d.seconds += 1;
      else if (r.prize_place === 3) d.thirds += 1;
      if (r.prize_place >= 1 && r.prize_place <= 3) d.catPrize.add(r.cat_name);
      if (!r.is_published) d.unpublished += 1;
      let cm = d.cat.get(r.cat_name);
      if (!cm) { cm = { name: r.cat_name, sort: r.cat_sort, results: [], firsts: 0, aGrades: 0 }; d.cat.set(r.cat_name, cm); }
      cm.results.push(pts);
      if (r.prize_place === 1) cm.firsts += 1;
      if (r.grade === 'A') cm.aGrades += 1;
    }
    for (const r of team) {
      const d = P.get(r.pid);
      if (!d) continue;
      const present = r.att !== 'absent';
      if (present) {
        d.team.participated = true;
        if (r.team_grade === 'A' || r.team_grade === 'B') d.team.ab = true;
      }
      d.team.events.push({ event: r.event_name, grade: r.team_grade || null, place: r.team_place || null, present });
    }

    const list = [];
    for (const d of P.values()) {
      let points = 0, capped = 0;
      const catPts = {};
      for (const cm of d.cat.values()) {
        const s = cm.results.reduce((a, b) => a + b, 0);
        points += s;
        capped += cm.results.slice().sort((a, b) => b - a).slice(0, 6).reduce((a, b) => a + b, 0);
        catPts[cm.name] = { points: Math.round(s * 100) / 100, firsts: cm.firsts, aGrades: cm.aGrades };
      }
      list.push({
        pid: d.pid, name: d.name, school: d.school, gender: d.gender, member: d.member,
        ag_id: d.ag_id, ag_label: d.ag_label, ag_sort: d.ag_sort,
        points: Math.round(points * 100) / 100, capped_points: Math.round(capped * 100) / 100,
        firsts: d.firsts, seconds: d.seconds, thirds: d.thirds, a_grades: d.aGrades,
        cat_prize_count: d.catPrize.size, categories: [...d.catPrize].sort(),
        cat_points: catPts, team: d.team, unpublished: d.unpublished,
        member_no: d.member_no, member_status: d.member_status,
      });
    }

    const byPoints = (a, b) => b.points - a.points || b.firsts - a.firsts || b.seconds - a.seconds || b.thirds - a.thirds || a.name.localeCompare(b.name);
    const byCapped = (a, b) => b.capped_points - a.capped_points || b.firsts - a.firsts || b.seconds - a.seconds || b.thirds - a.thirds || a.name.localeCompare(b.name);

    // §5.5 Kalathilakam (girl) / §5.6 Kalaprathibha (boy) — computed FIRST because they
    // outrank the Group Championship (§5.6.1).
    const indivQual = (p) => p.firsts >= 1 && p.a_grades >= 1 && p.cat_prize_count >= 3 && p.team.ab;
    const mkTop = (gender) => {
      const poolG = list.filter(p => p.gender === gender);
      const q = poolG.filter(indivQual).sort(byCapped);
      const top = poolG.slice().sort(byCapped).slice(0, 15);
      const keep = new Set([...q.map(p => p.pid), ...top.map(p => p.pid)]);
      return {
        winner: q[0] ? q[0].pid : null,
        candidates: poolG.filter(p => keep.has(p.pid)).sort(byCapped).map(p => ({ ...p, qualifies: indivQual(p),
          fail: [ p.firsts < 1 && 'no 1st', p.a_grades < 1 && 'no A grade', p.cat_prize_count < 3 && 'prizes in <3 categories', !p.team.ab && 'no A/B grade in a team event' ].filter(Boolean) })),
      };
    };
    const kalathilakam = mkTop('F');
    const kalaprathibha = mkTop('M');
    const topAwardWinners = new Set([kalathilakam.winner, kalaprathibha.winner].filter(Boolean));

    // §5.3 Group Championship (one per age group) + §5.4 KCA Special
    const groupQual = (p) => p.firsts >= 1 && p.a_grades >= 1 && p.cat_prize_count >= 3 && p.team.participated;
    const ags = new Map();
    for (const p of list) {
      if (!ags.has(p.ag_id)) ags.set(p.ag_id, { ag_id: p.ag_id, ag_label: p.ag_label, ag_sort: p.ag_sort, all: [] });
      ags.get(p.ag_id).all.push(p);
    }
    const groups = [...ags.values()].sort((a, b) => (a.ag_sort ?? 999) - (b.ag_sort ?? 999));
    for (const g of groups) {
      g.all.sort(byPoints);
      const q = g.all.filter(groupQual).sort(byPoints);
      // §5.6.1 — the Kalathilakam/Kalaprathibha winner cannot also take the Group
      // Championship; it passes to the next qualifier in the group.
      const champ = q.find((p) => !topAwardWinners.has(p.pid)) || null;
      g.champion = champ ? champ.pid : null;
      g.qualified = q.map(p => p.pid);
      let special = null;
      if (!champ || !champ.member) {
        const sq = g.all.filter(p => p.member && p.firsts >= 1 && p.a_grades >= 1 && p.team.participated && p.points >= 35).sort(byPoints);
        special = sq[0] ? sq[0].pid : null;
      }
      g.special = special;
      g.champion_is_member = champ ? champ.member : false;
      const keep = new Set([...g.qualified, ...g.all.slice(0, 12).map(p => p.pid)]);
      if (special) keep.add(special);
      g.candidates = g.all.filter(p => keep.has(p.pid)).map(p => ({ ...p, qualifies: groupQual(p),
        top_award: kalathilakam.winner === p.pid ? 'Kalathilakam' : kalaprathibha.winner === p.pid ? 'Kalaprathibha' : null,
        fail: [ p.firsts < 1 && 'no 1st', p.a_grades < 1 && 'no A grade', p.cat_prize_count < 3 && 'prizes in <3 categories', !p.team.participated && 'no team event' ].filter(Boolean) }));
      delete g.all;
    }

    // §5.4 verification: every participant whose parent entered a KCA member ID,
    // grouped by age group, with points so the Chairman can check the codes.
    const byAgAll = new Map();
    for (const p of list) { if (!byAgAll.has(p.ag_id)) byAgAll.set(p.ag_id, []); byAgAll.get(p.ag_id).push(p); }
    const kca_by_group = groups.map((g) => {
      const all = byAgAll.get(g.ag_id) || [];
      const members = all.filter((p) => p.member).sort(byPoints); // valid IDs only
      const invalid_ids = all.filter((p) => p.member_no && !p.member).length;
      return {
        ag_id: g.ag_id, ag_label: g.ag_label, special: g.special, champion_is_member: g.champion_is_member,
        invalid_ids,
        members: members.map((p) => ({
          pid: p.pid, name: p.name, school: p.school,
          member_no: p.member_no, member_status: p.member_status,
          points: p.points, firsts: p.firsts, a_grades: p.a_grades, cat_prize_count: p.cat_prize_count,
          team: p.team.participated,
          meets54: p.firsts >= 1 && p.a_grades >= 1 && p.team.participated && p.points >= 35,
          fail54: [ p.firsts < 1 && 'no 1st', p.a_grades < 1 && 'no A grade', !p.team.participated && 'no team event', p.points < 35 && '<35 pts' ].filter(Boolean),
        })),
      };
    });

    // §5.7 Special (Ratna) awards per category
    const RATNA = [
      { key: 'natya', label: 'Natya Ratna (Dance)', match: 'Natya' },
      { key: 'sangeet', label: 'Sangeeta Ratna (Song)', match: 'Sangeet' },
      { key: 'kala', label: 'Kala Ratna (Arts & Crafts)', match: 'Kala' },
      { key: 'sahitya', label: 'Sahitya Ratna (Literary)', match: 'Sahitya' },
    ];
    const ratna = RATNA.map(rn => {
      const cands = [];
      for (const p of list) {
        const catName = Object.keys(p.cat_points).find(n => n.includes(rn.match));
        if (!catName) continue;
        const cp = p.cat_points[catName];
        const qualifies = cp.firsts >= 1 && cp.aGrades >= 1 && p.team.participated;
        cands.push({ pid: p.pid, name: p.name, school: p.school, ag_label: p.ag_label, gender: p.gender,
          cat_points: cp.points, firsts_in_cat: cp.firsts, a_in_cat: cp.aGrades, team: p.team.participated,
          qualifies, fail: [ cp.firsts < 1 && 'no 1st', cp.aGrades < 1 && 'no A grade', !p.team.participated && 'no team event' ].filter(Boolean) });
      }
      cands.sort((a, b) => b.cat_points - a.cat_points || b.firsts_in_cat - a.firsts_in_cat || a.name.localeCompare(b.name));
      const q = cands.filter(c => c.qualifies);
      const keep = new Set([...q.map(c => c.pid), ...cands.slice(0, 10).map(c => c.pid)]);
      return { key: rn.key, label: rn.label, winner: q[0] ? q[0].pid : null, candidates: cands.filter(c => keep.has(c.pid)) };
    });

    return {
      year_id: yearId,
      note: 'Computed from FINALISED individual results + team participation. Team-event points are excluded from championship totals (rule §4); team participation and team A/B grade are used only as qualifiers. Group Championship and Special Group Championship use full individual points; Kalathilakam/Kalaprathibha use points capped at the best 6 results per category (§5.5.5).',
      data_caveats: {
        participants_with_unpublished_results: list.filter(p => p.unpublished > 0).length,
        gender_unknown: list.filter(p => !p.gender).length,
      },
      required_subscription_upto: requiredUpto,
      groups, kca_by_group, kalathilakam, kalaprathibha, ratna,
    };
}

router.get('/:year_id/championship-audit', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    res.json(await computeChampionship(yearId));
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// GET /:year_id/participant/:pid — one participant's full finalised result
// breakdown (to verify a topper before announcing). Read-only.
// ---------------------------------------------------------------------------
router.get('/:year_id/participant/:pid', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    const pid = parseInt(req.params.pid, 10);
    if (!yearId || !pid) return res.status(400).json({ error: 'Bad request' });
    const { rows: pr } = await pool.query(
      `SELECT p.full_name, p.gender, COALESCE(sch.name,'') AS school,
              ag.label AS age_group, p.membership_status, u.kca_member_no AS member_no
         FROM participants p
         LEFT JOIN schools sch ON sch.id = p.school_id
         LEFT JOIN age_groups ag ON ag.id = p.age_group_id
         LEFT JOIN users u ON u.id = p.created_by
        WHERE p.id = $1`, [pid]);
    if (!pr.length) return res.status(404).json({ error: 'Participant not found' });
    const { rows: ind } = await pool.query(
      `SELECT e.event_code, e.event_name, c.name AS category,
              ca.chest_number, er.prize_place, er.grade,
              er.rank_points::float AS rank_points, er.grade_points::float AS grade_points,
              (er.rank_points + er.grade_points)::float AS total,
              er.extra_prize_type, er.is_published,
              COALESCE(er.is_disqualified, FALSE) AS disqualified
         FROM event_results er
         JOIN registrations r ON r.id = er.registration_id
         JOIN events e ON e.id = er.event_id
         LEFT JOIN categories c ON c.id = e.category_id
         LEFT JOIN chest_assignments ca ON ca.registration_id = r.id
        WHERE r.participant_id = $1 AND er.is_finalised = TRUE AND e.event_kind = 'individual'
        ORDER BY c.sort_order NULLS LAST, e.event_code`, [pid]);
    const { rows: teams } = await pool.query(
      `SELECT e.event_name, tm.attendance_status AS att,
              er.grade AS team_grade, er.prize_place AS team_place
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         JOIN registrations r ON r.team_id = t.id
         JOIN events e ON e.id = r.event_id
         LEFT JOIN event_results er ON er.registration_id = r.id AND er.is_finalised = TRUE
        WHERE tm.participant_id = $1 AND e.event_kind = 'team' AND COALESCE(e.is_cancelled, FALSE) = FALSE
        ORDER BY e.event_name`, [pid]);
    res.json({ participant: pr[0], member_valid: validMemberId(pr[0].member_no), individual: ind, teams });
  } catch (err) { next(err); }
});

// ── GET /api/admin/awards/:year_id/championship-xlsx ──────────────────────────
// Final Awards workbook: Sheet 1 = every championship/special award with the
// winner's name, school and points (NO school or teacher awards); Sheet 2 = each
// winner's individual trophy details (the events they placed 1st/2nd/3rd in).
router.get('/:year_id/championship-xlsx', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const d = await computeChampionship(yearId);
    const { rows: yc } = await pool.query(`SELECT event_year_label FROM year_config WHERE id = $1`, [yearId]);
    const yearLabel = yc[0] && yc[0].event_year_label ? yc[0].event_year_label : 'ITS';

    const findC = (arr, pid) => (arr || []).find((x) => x.pid === pid) || null;
    const placeLabel = (n) => (n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : '');
    const awardRows = [];
    const winners = new Map(); // pid -> { name, school, awards: [] }
    const addWinner = (c, label) => {
      if (!c) return;
      if (!winners.has(c.pid)) winners.set(c.pid, { pid: c.pid, name: c.name, school: c.school || '', awards: [] });
      winners.get(c.pid).awards.push(label);
    };

    // 1) Kalathilakam & Kalaprathibha (top-most awards).
    const kt = findC(d.kalathilakam.candidates, d.kalathilakam.winner);
    if (kt) { awardRows.push(['Kalathilakam (top Girl)', kt.ag_label || 'Overall', kt.name, kt.school || '', kt.capped_points, kt.pid]); addWinner(kt, 'Kalathilakam'); }
    const kp = findC(d.kalaprathibha.candidates, d.kalaprathibha.winner);
    if (kp) { awardRows.push(['Kalaprathibha (top Boy)', kp.ag_label || 'Overall', kp.name, kp.school || '', kp.capped_points, kp.pid]); addWinner(kp, 'Kalaprathibha'); }
    // 2) Group Championship (per age group; Kalathilakam/Kalaprathibha already excluded).
    for (const g of d.groups) {
      const champ = findC(g.candidates, g.champion);
      if (champ) { awardRows.push(['Group Championship', g.ag_label, champ.name, champ.school || '', champ.points, champ.pid]); addWinner(champ, `Group Championship (${g.ag_label})`); }
    }
    // 3) Ratna awards.
    for (const r of d.ratna) {
      const w = findC(r.candidates, r.winner);
      if (w) { awardRows.push([r.label, 'Overall', w.name, w.school || '', w.cat_points, w.pid]); addWinner(w, r.label); }
    }
    // 4) KCA Special Group Championship (only where the group champion is not a KCA member).
    for (const g of d.groups) {
      const kg = (d.kca_by_group || []).find((k) => k.ag_id === g.ag_id) || {};
      const special = findC(g.candidates, g.special) || findC(kg.members, g.special);
      if (special) { awardRows.push(['KCA Special Group Championship', g.ag_label, special.name, special.school || '', special.points, special.pid]); addWinner(special, `KCA Special (${g.ag_label})`); }
    }

    // Contact number for each winner (guardian phone, else parent account phone/WhatsApp).
    const pids = [...winners.keys()];
    const contactMap = new Map();
    if (pids.length) {
      const { rows: cc } = await pool.query(
        `SELECT p.id AS pid,
                COALESCE(NULLIF(p.guardian_phone,''), NULLIF(u.phone,''), NULLIF(u.whatsapp_number,'')) AS contact
           FROM participants p LEFT JOIN users u ON u.id = p.created_by
          WHERE p.id = ANY($1)`, [pids]);
      for (const r of cc) contactMap.set(r.pid, r.contact || '');
    }
    // Per-winner individual trophies (placed 1st/2nd/3rd), from finalised results.
    const byPid = new Map();
    if (pids.length) {
      const { rows: tr } = await pool.query(
        `SELECT r.participant_id AS pid, e.event_code, e.event_name, c.name AS category,
                ag.label AS age_group, er.prize_place, er.grade,
                (er.rank_points + er.grade_points)::float AS points
           FROM event_results er
           JOIN registrations r ON r.id = er.registration_id
           JOIN events e ON e.id = er.event_id
           LEFT JOIN categories c ON c.id = e.category_id
           LEFT JOIN age_groups ag ON ag.id = r.age_group_id
          WHERE r.participant_id = ANY($1) AND er.is_finalised = TRUE
            AND e.event_kind = 'individual' AND er.prize_place IN (1,2,3)
            AND COALESCE(er.is_disqualified, FALSE) = FALSE
          ORDER BY r.participant_id, c.sort_order NULLS LAST, e.event_code`, [pids]);
      for (const r of tr) { if (!byPid.has(r.pid)) byPid.set(r.pid, []); byPid.get(r.pid).push(r); }
    }

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); wb.creator = 'KCA ITS'; wb.created = new Date();

    const ws = wb.addWorksheet('Awards');
    ws.mergeCells('A1:E1');
    ws.getCell('A1').value = `Championship & Special Awards — ${yearLabel}`;
    ws.getCell('A1').font = { bold: true, size: 14 };
    ws.addRow([]);
    const h = ws.addRow(['Award', 'Group / Scope', 'Winner', 'School', 'Contact', 'Points']);
    h.font = { bold: true };
    h.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }; });
    // contact sits between School and Points; winners map keyed by pid order matches awardRows.
    awardRows.forEach((r) => ws.addRow([r[0], r[1], r[2], r[3], contactMap.get(r[5]) || '', r[4]]));
    ws.columns = [{ width: 34 }, { width: 14 }, { width: 26 }, { width: 26 }, { width: 14 }, { width: 10 }];
    ws.getColumn(6).numFmt = '0.0';
    ws.views = [{ state: 'frozen', ySplit: 3 }];

    const wt = wb.addWorksheet('Winner trophy details');
    wt.columns = [
      { header: 'Winner', key: 'w', width: 26 },
      { header: 'Contact', key: 'ct', width: 14 },
      { header: 'Awards won', key: 'aw', width: 34 },
      { header: 'Group', key: 'g', width: 9 },
      { header: 'Event', key: 'ev', width: 38 },
      { header: 'Prize', key: 'pz', width: 7 },
      { header: 'Grade', key: 'gr', width: 7 },
      { header: 'Points', key: 'pts', width: 8 },
    ];
    for (const [pid, w] of winners) {
      const rows = byPid.get(pid) || [];
      const awStr = w.awards.join('; ');
      if (!rows.length) { wt.addRow({ w: w.name, ct: contactMap.get(pid) || '', aw: awStr }); continue; }
      rows.forEach((r, i) => wt.addRow({
        w: i === 0 ? w.name : '', ct: i === 0 ? (contactMap.get(pid) || '') : '', aw: i === 0 ? awStr : '',
        g: r.age_group || '', ev: r.event_name,
        pz: placeLabel(r.prize_place), gr: r.grade || '', pts: r.points }));
    }
    wt.getRow(1).font = { bold: true };
    wt.getColumn('pts').numFmt = '0.0';
    wt.views = [{ state: 'frozen', ySplit: 1 }];

    const buf = await wb.xlsx.writeBuffer();
    const label = String(yearLabel).replace(/[^A-Za-z0-9]+/g, '-');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="awards-${label}.xlsx"`);
    res.send(Buffer.from(buf));
  } catch (err) { next(err); }
});

// ── GET /api/admin/awards/:year_id/championship-awards ───────────────────────
// Ordered championship/special award winners (names, scope, points, photo) for
// the Results Poster. Same order/exclusions as the Awards Excel.
router.get('/:year_id/championship-awards', async (req, res, next) => {
  try {
    const yearId = await resolveYearId(req.params.year_id);
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const d = await computeChampionship(yearId);
    const { rows: yc } = await pool.query(
      `SELECT event_year_label, its_logo_url, kca_logo_url, sponsor_logo_url FROM year_config WHERE id = $1`, [yearId]);
    const findC = (arr, pid) => (arr || []).find((x) => x.pid === pid) || null;
    const awards = [];
    const push = (label, scope, c, pts) => {
      if (c) awards.push({ award: label, scope, pid: c.pid, name: c.name, school: c.school || '', points: pts });
    };
    const kt = findC(d.kalathilakam.candidates, d.kalathilakam.winner);
    if (kt) push('Kalathilakam', kt.ag_label || 'Overall', kt, kt.capped_points);
    const kp = findC(d.kalaprathibha.candidates, d.kalaprathibha.winner);
    if (kp) push('Kalaprathibha', kp.ag_label || 'Overall', kp, kp.capped_points);
    for (const g of d.groups) { const c = findC(g.candidates, g.champion); if (c) push('Group Championship', g.ag_label, c, c.points); }
    for (const r of d.ratna) { const w = findC(r.candidates, r.winner); if (w) push(r.label, 'Overall', w, w.cat_points); }
    for (const g of d.groups) {
      const kg = (d.kca_by_group || []).find((k) => k.ag_id === g.ag_id) || {};
      const sp = findC(g.candidates, g.special) || findC(kg.members, g.special);
      if (sp) push('KCA Special Group Championship', g.ag_label, sp, sp.points);
    }
    const pids = [...new Set(awards.map((a) => a.pid))];
    const photo = new Map();
    if (pids.length) {
      const { rows } = await pool.query(`SELECT id, photo_url FROM participants WHERE id = ANY($1)`, [pids]);
      for (const r of rows) photo.set(r.id, r.photo_url);
    }
    awards.forEach((a) => { a.photo_url = photo.get(a.pid) || null; });
    res.json({ year_label: yc[0]?.event_year_label || 'ITS',
      its_logo_url: yc[0]?.its_logo_url || null, kca_logo_url: yc[0]?.kca_logo_url || null,
      sponsor_logo_url: yc[0]?.sponsor_logo_url || null, awards });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.computeFinaleRows = computeFinaleRows;
module.exports.computeChampionship = computeChampionship;
module.exports.resolveYearId = resolveYearId;



