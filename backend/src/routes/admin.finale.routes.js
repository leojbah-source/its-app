// src/routes/admin.finale.routes.js  (mounted at /api/admin/finale)
// Grand Finale trophy distribution. Per age group, the prize winners in
// descending total points, each with their trophy count and prizes. Championship
// title winners (already awarded on stage) stay in the list but are flagged.
// An attendance toggle marks present/absent; a shared, auto-refreshing board lets
// the MCs and the trophy table see the live call order and who is present.
const express = require('express');
const pool = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { computeFinaleRows, computeChampionship, resolveYearId } = require('./admin.awards.routes');

const router = express.Router();
router.use(authenticate);

const viewRoles = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'Registrar', 'Accountant', 'EventStaff', 'Media', 'Viewer'];
const editRoles = ['SuperAdmin', 'Chairman', 'Coordinator', 'Admin', 'EventStaff'];
const resetRoles = ['SuperAdmin', 'Chairman', 'Coordinator'];

function titleMap(d) {
  const m = new Map();
  const add = (pid, label) => { if (!pid) return; if (!m.has(pid)) m.set(pid, []); m.get(pid).push(label); };
  if (d.kalathilakam) add(d.kalathilakam.winner, 'Kalathilakam');
  if (d.kalaprathibha) add(d.kalaprathibha.winner, 'Kalaprathibha');
  for (const g of (d.groups || [])) { add(g.champion, 'Group Champion'); add(g.special, 'KCA Special'); }
  for (const r of (d.ratna || [])) add(r.winner, r.label);
  return m;
}

// The group list + title winners are expensive to compute, so cache them briefly;
// attendance is always read fresh so the board stays near-live.
let cache = { yearId: null, at: 0, groups: null, titles: null };
async function getStructure(yearId) {
  const now = Date.now();
  if (cache.yearId === yearId && cache.groups && now - cache.at < 10000) return cache;
  const [groups, champ] = await Promise.all([computeFinaleRows(yearId), computeChampionship(yearId)]);
  cache = { yearId, at: now, groups, titles: titleMap(champ) };
  return cache;
}

// GET /api/admin/finale/distribution — live per-group distribution lists.
router.get('/distribution', requireRole(...viewRoles), async (req, res, next) => {
  try {
    const yearId = await resolveYearId('active');
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const [{ groups, titles }, att] = await Promise.all([
      getStructure(yearId),
      pool.query(`SELECT participant_id, status FROM finale_attendance WHERE year_id = $1`, [yearId]),
    ]);
    const attMap = new Map(att.rows.map((r) => [r.participant_id, r.status]));
    const out = groups.map((g) => ({
      label: g.label, ag_sort: g.ag_sort,
      people: g.people.map((p) => ({
        pid: p.pid, name: p.name, total_points: p.total_points,
        prize_count: p.prize_count,
        firsts: p.first.length, seconds: p.second.length, thirds: p.third.length,
        first: p.first, second: p.second, third: p.third,
        awarded: titles.has(p.pid), award_labels: titles.get(p.pid) || [],
        status: attMap.get(p.pid) || 'present',
      })),
    }));
    res.json({ year_id: yearId, groups: out, can_edit: editRoles.includes(req.user.role), can_reset: resetRoles.includes(req.user.role) });
  } catch (err) { next(err); }
});

// POST /api/admin/finale/attendance { participant_id, status: 'present'|'absent' }
router.post('/attendance', requireRole(...editRoles), async (req, res, next) => {
  try {
    const yearId = await resolveYearId('active');
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const pid = parseInt(req.body.participant_id, 10);
    const status = req.body.status === 'absent' ? 'absent' : 'present';
    if (!pid) return res.status(400).json({ error: 'participant_id is required' });
    await pool.query(
      `INSERT INTO finale_attendance (year_id, participant_id, status, updated_at, updated_by)
       VALUES ($1,$2,$3,NOW(),$4)
       ON CONFLICT (year_id, participant_id)
       DO UPDATE SET status = EXCLUDED.status, updated_at = NOW(), updated_by = EXCLUDED.updated_by`,
      [yearId, pid, status, req.user.id]);
    res.json({ ok: true, participant_id: pid, status });
  } catch (err) { next(err); }
});

// POST /api/admin/finale/attendance/reset — clear all finale attendance (e.g.
// between rehearsal and the real ceremony). Everyone goes back to Present.
router.post('/attendance/reset', requireRole(...resetRoles), async (req, res, next) => {
  try {
    const yearId = await resolveYearId('active');
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    const r = await pool.query(`DELETE FROM finale_attendance WHERE year_id = $1`, [yearId]);
    res.json({ ok: true, cleared: r.rowCount });
  } catch (err) { next(err); }
});

module.exports = router;
