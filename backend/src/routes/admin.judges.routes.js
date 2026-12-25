// src/routes/admin.judges.routes.js  (mounted at /api/admin/judges)
// Judge profiles, blacklist (rule #10), manual OTP (rule #12) and event
// assignment (≈3 judges per event). Contact fields (phone/whatsapp/email) are
// restricted to SuperAdmin/Chairman (rule #11) — everyone else gets the public
// projection (v_judges_public equivalent) plus a has_contact flag.
//
// Real schema (verified):
//   judges(id, user_id, full_name, phone, whatsapp, email, bio,
//          is_blacklisted, blacklist_reason, blacklist_date, blacklisted_by,
//          otp_code, otp_sent_at, otp_sent_by, created_at, updated_at)
//   judge_assignments(id, judge_id, event_id, time_slot_id, assigned_by,
//          assigned_at, UNIQUE(judge_id, event_id, time_slot_id))
const express = require('express');
const pool = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { logAudit } = require('../utils/audit');
const { createOtp, revokeOtps, currentOtp } = require('../utils/otp');
const { normalizePhone } = require('../utils/phone');
const multer = require('multer');
const { uploadDir } = require('../utils/uploads');
const { sendWhatsApp } = require('../utils/notify');

const router = express.Router();
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
router.use(authenticate);

// Judging section is restricted to Chairman + SuperAdmin (separate access level).
const staffRoles = ['SuperAdmin', 'Admin', 'Chairman'];
const manageRoles = ['SuperAdmin', 'Chairman'];
const assignRoles = ['SuperAdmin', 'Admin', 'Chairman'];
const canSeeContact = (role) => role === 'SuperAdmin' || role === 'Chairman';

const n = (v) => (v === '' || v === undefined || v === null ? null : v);
// expertise arrives as an array of category codes; null = leave untouched.
const arr = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : null);

// ── GET /api/admin/judges — list with assignment counts ──────────────────────
// Public projection for all staff; contact fields only for SuperAdmin/Chairman.
router.get('/', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const withContact = canSeeContact(req.user.role);
    const { rows } = await pool.query(
      `SELECT j.id, j.full_name, j.bio, j.detailed_bio, j.category_bios, j.expertise,
              j.is_blacklisted, j.blacklist_reason, j.blacklist_date, j.photo_url,
              (j.phone IS NOT NULL OR j.whatsapp IS NOT NULL OR j.email IS NOT NULL) AS has_contact,
              j.otp_sent_at, (j.active_session IS NOT NULL) AS session_active,
              ${withContact ? 'j.phone, j.whatsapp, j.email,' : ''}
              COUNT(ja.id)::int AS assignment_count
       FROM judges j
       LEFT JOIN judge_assignments ja ON ja.judge_id = j.id
       GROUP BY j.id
       ORDER BY j.full_name`);
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/performance — per-judge marking metrics + rating ──
// Chairman view (confidential). Computes, from the judges' own marks, how each judge
// marked contestants: panel alignment (gap from the other judges), harsh/lenient
// tendency, and discrimination (score spread). Suggests a /10 and returns the
// Chairman's stored rating + notes.
router.get('/performance', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { rows: yc } = await pool.query(`SELECT id FROM year_config WHERE is_active = TRUE LIMIT 1`);
    const yearId = yc[0]?.id || null;
    if (!yearId) return res.status(400).json({ error: 'No active year' });

    const { rows: marks } = await pool.query(
      `SELECT ja.judge_id, ja.event_id, r.age_group_id, s.registration_id,
              s.score_value, ec.max_score
         FROM scores s
         JOIN judge_assignments ja ON ja.id = s.judge_assignment_id
         JOIN registrations r ON r.id = s.registration_id
         JOIN event_criteria ec ON ec.id = s.criterion_id
         JOIN events e ON e.id = ja.event_id
        WHERE e.year_id = $1`, [yearId]);

    const { rows: judges } = await pool.query(
      `SELECT j.id, j.full_name, j.is_blacklisted,
              pr.rating, pr.notes, pr.reviewed_at, u.full_name AS reviewed_by_name
         FROM judges j
         LEFT JOIN judge_performance_reviews pr ON pr.judge_id = j.id AND pr.year_id = $1
         LEFT JOIN users u ON u.id = pr.reviewed_by
        ORDER BY j.full_name`, [yearId]);

    // Sum each judge's score & max per contestant -> their percentage for that contestant.
    const jc = new Map();
    for (const m of marks) {
      const cKey = `${m.event_id}|${m.age_group_id}|${m.registration_id}`;
      const jcKey = `${m.judge_id}|${cKey}`;
      let a = jc.get(jcKey);
      if (!a) { a = { sum: 0, max: 0, judge_id: m.judge_id, cKey }; jc.set(jcKey, a); }
      a.sum += Number(m.score_value); a.max += Number(m.max_score);
    }
    // contestant -> Map(judge_id -> pct)
    const contestantJudges = new Map();
    for (const a of jc.values()) {
      if (!(a.max > 0)) continue;
      const pct = (a.sum / a.max) * 100;
      let cm = contestantJudges.get(a.cKey);
      if (!cm) { cm = new Map(); contestantJudges.set(a.cKey, cm); }
      cm.set(a.judge_id, pct);
    }
    const perJudge = new Map();
    for (const cm of contestantJudges.values()) {
      const entries = [...cm.entries()];
      for (const [jid, pct] of entries) {
        let pj = perJudge.get(jid);
        if (!pj) { pj = { pcts: [], devs: [], absDevs: [], peerAvgs: [] }; perJudge.set(jid, pj); }
        pj.pcts.push(pct);
        const others = entries.filter(([k]) => k !== jid).map(([, p]) => p);
        if (others.length) {
          const peerAvg = others.reduce((x, y) => x + y, 0) / others.length;
          pj.devs.push(pct - peerAvg);
          pj.absDevs.push(Math.abs(pct - peerAvg));
          pj.peerAvgs.push(peerAvg);
        }
      }
    }
    const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const std = (a) => { if (a.length < 2) return 0; const mu = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - mu) ** 2, 0) / a.length); };
    const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

    const out = judges.map((j) => {
      const pj = perJudge.get(j.id);
      const contestants = pj ? pj.pcts.length : 0;
      const compared = pj ? pj.absDevs.length : 0;
      const meanAbsDev = pj ? mean(pj.absDevs) : null;
      const tendency = pj ? mean(pj.devs) : null;
      const spread = pj ? std(pj.pcts) : null;
      const peerSpread = pj ? std(pj.peerAvgs) : null;
      let suggested = null;
      if (compared >= 3 && meanAbsDev != null) {
        const alignPts = 6 * Math.max(0, Math.min(1, 1 - meanAbsDev / 20));
        const ref = Math.max(peerSpread || 0, 6);
        const discPts = 4 * Math.max(0, Math.min(1, (spread || 0) / ref));
        suggested = r1(alignPts + discPts);
      }
      return {
        judge_id: j.id, full_name: j.full_name, is_blacklisted: j.is_blacklisted,
        contestants, compared,
        align_gap: r1(meanAbsDev), tendency: r1(tendency), spread: r1(spread),
        suggested,
        rating: j.rating != null ? Number(j.rating) : null,
        notes: j.notes || '', reviewed_at: j.reviewed_at, reviewed_by_name: j.reviewed_by_name || null,
      };
    });
    res.json({ judges: out });
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/performance/:judge_id — save the Chairman's rating ─
router.post('/performance/:judge_id', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { rows: yc } = await pool.query(`SELECT id FROM year_config WHERE is_active = TRUE LIMIT 1`);
    const yearId = yc[0]?.id || null;
    if (!yearId) return res.status(400).json({ error: 'No active year' });
    let { rating, notes } = req.body;
    rating = (rating === '' || rating === undefined || rating === null) ? null : Number(rating);
    if (rating != null && (!Number.isFinite(rating) || rating < 0 || rating > 10)) {
      return res.status(400).json({ error: 'Rating must be between 0 and 10.' });
    }
    const { rows } = await pool.query(
      `INSERT INTO judge_performance_reviews (judge_id, year_id, rating, notes, reviewed_by, reviewed_at)
       VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (judge_id, year_id) DO UPDATE SET
         rating = EXCLUDED.rating, notes = EXCLUDED.notes, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now()
       RETURNING rating, notes`,
      [req.params.judge_id, yearId, rating, (notes || '').trim() || null, req.user.id]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'RATE_JUDGE', entity: 'judge_performance_reviews', entityId: req.params.judge_id, details: { rating, year_id: yearId } });
    res.json({ ok: true, rating: rows[0].rating != null ? Number(rows[0].rating) : null, notes: rows[0].notes || '' });
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/blacklist-report — blacklisted judges (rule #10) ───
router.get('/blacklist-report', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { rows: yc } = await pool.query(`SELECT id FROM year_config WHERE is_active = TRUE LIMIT 1`);
    const yearId = yc[0]?.id || null;
    const { rows } = await pool.query(
      `SELECT j.id, j.full_name, j.blacklist_reason, j.blacklist_date,
              COUNT(ja.id)::int AS assignments_this_year
       FROM judges j
       LEFT JOIN judge_assignments ja ON ja.judge_id = j.id
       LEFT JOIN events e ON e.id = ja.event_id AND ($1::int IS NULL OR e.year_id = $1)
       WHERE j.is_blacklisted = TRUE
       GROUP BY j.id
       ORDER BY j.blacklist_date DESC NULLS LAST, j.full_name`, [yearId]);
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/:id/full — contact details (SuperAdmin/Chairman) ───
router.get('/:id/full', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM judges WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Judge not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'VIEW_JUDGE_CONTACT', entity: 'judges', entityId: req.params.id });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/:id/assignments — events this judge is on ──────────
router.get('/:id/assignments', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT ja.id AS assignment_id, ja.event_id, ja.time_slot_id, ja.assigned_at,
              e.event_code, e.event_name, c.name AS category_name
       FROM judge_assignments ja
       JOIN events e ON e.id = ja.event_id
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE ja.judge_id = $1
       ORDER BY e.event_code`, [req.params.id]);
    res.json(rows);
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges — create (SuperAdmin/Chairman) ────────────────────
// ── POST /api/admin/judges/photo — upload a judge photo (resized square-ish) ─
router.post('/photo', requireRole(...manageRoles), photoUpload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const sharp = require('sharp');
    const path = require('path');
    const name = `judge-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    await sharp(req.file.buffer).rotate().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toFile(path.join(uploadDir, name));
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'UPLOAD_JUDGE_PHOTO', entity: 'judges' });
    res.json({ url: `/uploads/${name}` });
  } catch (err) { next(err); }
});

router.post('/', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { full_name, bio, detailed_bio, expertise, phone, whatsapp, email, category_bios, photo_url } = req.body;
    if (!full_name?.trim()) return res.status(400).json({ error: 'full_name is required' });
    const catBios = (category_bios && typeof category_bios === 'object') ? JSON.stringify(category_bios) : '{}';
    const { rows } = await pool.query(
      `INSERT INTO judges (full_name, bio, detailed_bio, expertise, phone, whatsapp, email, category_bios, photo_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) RETURNING *`,
      [full_name.trim(), n(bio), n(detailed_bio), arr(expertise) || [], n(phone) && normalizePhone(phone), n(whatsapp), n(email), catBios, n(photo_url)]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CREATE_JUDGE', entity: 'judges', entityId: rows[0].id });
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

// ── PUT /api/admin/judges/:id — update (SuperAdmin/Chairman) ─────────────────
router.put('/:id', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { full_name, bio, detailed_bio, expertise, phone, whatsapp, email, category_bios, photo_url } = req.body;
    const catBios = (category_bios && typeof category_bios === 'object') ? JSON.stringify(category_bios) : null;
    const { rows } = await pool.query(
      `UPDATE judges SET
         full_name    = COALESCE($1, full_name),
         bio          = COALESCE($2, bio),
         detailed_bio = COALESCE($3, detailed_bio),
         expertise    = COALESCE($4, expertise),
         phone        = COALESCE($5, phone),
         whatsapp     = COALESCE($6, whatsapp),
         email        = COALESCE($7, email),
         category_bios = COALESCE($9::jsonb, category_bios),
         photo_url    = COALESCE($10, photo_url),
         updated_at   = NOW()
       WHERE id = $8 RETURNING *`,
      [n(full_name), n(bio), n(detailed_bio), arr(expertise), n(phone) && normalizePhone(phone), n(whatsapp), n(email), req.params.id, catBios, (photo_url ?? null)]);
    if (!rows[0]) return res.status(404).json({ error: 'Judge not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UPDATE_JUDGE', entity: 'judges', entityId: req.params.id });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── DELETE /api/admin/judges/:id — refuse if assigned (blacklist instead) ────
router.delete('/:id', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { rows: asg } = await pool.query(
      `SELECT COUNT(*)::int AS c FROM judge_assignments WHERE judge_id = $1`, [req.params.id]);
    if (asg[0].c > 0)
      return res.status(409).json({ error: `Judge has ${asg[0].c} assignment(s). Unassign them first, or blacklist the judge instead of deleting.` });
    const { rowCount } = await pool.query(`DELETE FROM judges WHERE id = $1`, [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Judge not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'DELETE_JUDGE', entity: 'judges', entityId: req.params.id });
    res.status(204).end();
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/:id/blacklist (rule #10) ──────────────────────────
router.post('/:id/blacklist', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { reason } = req.body;
    if (!reason?.trim()) return res.status(400).json({ error: 'A blacklist reason is required' });
    const { rows } = await pool.query(
      `UPDATE judges SET is_blacklisted = TRUE, blacklist_reason = $1,
         blacklist_date = CURRENT_DATE, blacklisted_by = $2, updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [reason.trim(), req.user.id, req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Judge not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'BLACKLIST_JUDGE', entity: 'judges', entityId: req.params.id, details: { reason } });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/:id/unblacklist ───────────────────────────────────
router.post('/:id/unblacklist', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE judges SET is_blacklisted = FALSE, blacklist_reason = NULL,
         blacklist_date = NULL, blacklisted_by = NULL, updated_at = NOW()
       WHERE id = $1 RETURNING *`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Judge not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UNBLACKLIST_JUDGE', entity: 'judges', entityId: req.params.id });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/:id/reset-session — clear the login lock ──────────
// A judge may only be signed in on one screen; if a judge is locked out (their
// tablet died without signing out), an admin clears the session here so they can
// log in again. Does not disturb any other login.
router.post('/:id/reset-session', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      `UPDATE judges SET active_session = NULL, active_session_at = NULL WHERE id = $1`, [req.params.id]);
    if (!rowCount) return res.status(404).json({ error: 'Judge not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'RESET_JUDGE_SESSION', entity: 'judges', entityId: req.params.id });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/:id/send-otp — manual, at briefing (rule #12) ─────
router.post('/:id/send-otp', requireRole(...assignRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT id, phone FROM judges WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Judge not found' });
    if (!rows[0].phone) return res.status(400).json({ error: 'Judge has no phone number on file' });

    // Deferred-judging events need a standing code (no expiry, reusable until reset).
    const { rows: defr } = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM judge_assignments ja JOIN events e ON e.id = ja.event_id
         WHERE ja.judge_id = $1 AND e.deferred_judging = TRUE
       ) AS deferred`, [req.params.id]);
    const standing = !!defr[0]?.deferred;
    const code = await createOtp(rows[0].phone, { standing });
    const r = await sendWhatsApp(rows[0].phone, `KCA ITS — your judge login OTP is ${code}.`);
    await pool.query(
      `UPDATE judges SET otp_sent_at = NOW(), otp_sent_by = $1 WHERE id = $2`,
      [req.user.id, req.params.id]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'SEND_JUDGE_OTP', entity: 'judges', entityId: req.params.id });
    // Code is returned to the caller (Chairman/SuperAdmin only) so it can be
    // shared manually when WhatsApp is unavailable.
    res.json({ message: r.delivered ? 'OTP sent to judge' : 'WhatsApp not configured — share the code or use the link', link: r.link, code, standing });
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/assign — assign to an event (≈3/event) ────────────
// body: { judge_id, event_id, time_slot_id?, chairman_confirmed? }
router.post('/assign', requireRole(...assignRoles), async (req, res, next) => {
  try {
    const { judge_id, event_id, age_group_id, time_slot_id, chairman_confirmed } = req.body;
    if (!judge_id || !event_id || !age_group_id)
      return res.status(400).json({ error: 'judge_id, event_id and age_group_id are required' });

    // Once results for this age group are published, the panel is locked (no
    // adding or changing judges). Unpublish the results first if a change is needed.
    const { rows: lk } = await pool.query(
      `SELECT (COUNT(*) > 0 AND COUNT(*) FILTER (WHERE er.is_published) = COUNT(*)) AS locked
         FROM registrations rr LEFT JOIN event_results er ON er.registration_id = rr.id
        WHERE rr.event_id = $1 AND rr.age_group_id = $2 AND rr.status = 'attended'`, [event_id, age_group_id]);
    if (lk[0]?.locked)
      return res.status(409).json({ error: 'Results for this age group are published — judge assignments are locked.' });

    const { rows: jr } = await pool.query(`SELECT is_blacklisted FROM judges WHERE id = $1`, [judge_id]);
    if (!jr[0]) return res.status(404).json({ error: 'Judge not found' });

    // Blacklisted judges need Chairman/SuperAdmin confirmation (rule #10).
    if (jr[0].is_blacklisted && !chairman_confirmed)
      return res.status(409).json({ requiresChairmanConfirmation: true,
        warning: 'This judge is blacklisted. Assignment requires Chairman confirmation.' });
    if (jr[0].is_blacklisted && !canSeeContact(req.user.role))
      return res.status(403).json({ error: 'Only the Chairman or SuperAdmin can assign a blacklisted judge' });

    const { rows: existing } = await pool.query(
      `SELECT COUNT(*)::int AS c FROM judge_assignments WHERE event_id = $1 AND age_group_id = $2`,
      [event_id, age_group_id]);

    let inserted;
    try {
      const { rows } = await pool.query(
        `INSERT INTO judge_assignments (judge_id, event_id, age_group_id, time_slot_id, assigned_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [judge_id, event_id, age_group_id, n(time_slot_id), req.user.id]);
      inserted = rows[0];
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'This judge is already assigned to this event + age group' });
      throw e;
    }

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'ASSIGN_JUDGE', entity: 'judge_assignments', entityId: inserted.id,
      details: { judge_id, event_id, age_group_id, wasBlacklisted: jr[0].is_blacklisted } });
    res.status(201).json({
      assignment: inserted,
      group_judge_count: existing[0].c + 1,
      note: existing[0].c + 1 > 3 ? 'More than 3 judges now on this age group.'
        : existing[0].c + 1 < 3 ? `${3 - (existing[0].c + 1)} more judge(s) needed (3 per age group).` : '3 judges assigned — complete.',
    });
  } catch (err) { next(err); }
});

// ── DELETE /api/admin/judges/assign/:assignmentId — unassign ─────────────────
router.delete('/assign/:assignmentId', requireRole(...assignRoles), async (req, res, next) => {
  try {
    const { rows: sc } = await pool.query(
      `SELECT COUNT(*)::int AS c FROM scores WHERE judge_assignment_id = $1`, [req.params.assignmentId]);
    if (sc[0].c > 0)
      return res.status(409).json({ error: 'This judge has already entered scores for the event; cannot unassign.' });
    const { rowCount } = await pool.query(`DELETE FROM judge_assignments WHERE id = $1`, [req.params.assignmentId]);
    if (!rowCount) return res.status(404).json({ error: 'Assignment not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UNASSIGN_JUDGE', entity: 'judge_assignments', entityId: req.params.assignmentId });
    res.status(204).end();
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/event/:eventId — judges assigned to an event ───────
router.get('/event/:eventId', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const ag = req.query.age_group_id ? Number(req.query.age_group_id) : null;
    const { rows } = await pool.query(
      `SELECT ja.id AS assignment_id, ja.time_slot_id, ja.age_group_id, j.id AS judge_id,
              j.full_name, j.is_blacklisted
       FROM judge_assignments ja
       JOIN judges j ON j.id = ja.judge_id
       WHERE ja.event_id = $1 AND ($2::int IS NULL OR ja.age_group_id = $2)
       ORDER BY j.full_name`, [req.params.eventId, ag]);
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/schedule-events — events from the schedule, by date ─
// Powers the assignment picker: one row per scheduled event, EARLIEST DATE
// FIRST, so judges are assigned against the (published) schedule. `published`
// is true when any of the event's schedule rows are confirmed.
router.get('/schedule-events', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { rows: yc } = await pool.query(`SELECT id FROM year_config WHERE is_active = TRUE LIMIT 1`);
    if (!yc[0]) return res.json([]);
    const { rows } = await pool.query(
      `SELECT e.id AS event_id, e.event_code, e.event_name, c.name AS category_name,
              to_char(MIN(s.event_date), 'YYYY-MM-DD') AS earliest_date,
              bool_or(s.status = 'confirmed') AS published,
              string_agg(DISTINCT to_char(s.event_date, 'YYYY-MM-DD'), ', '
                         ORDER BY to_char(s.event_date, 'YYYY-MM-DD')) AS dates
       FROM schedule s
       JOIN events e ON e.id = s.event_id
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE s.year_id = $1
       GROUP BY e.id, e.event_code, e.event_name, c.name
       ORDER BY MIN(s.event_date), e.event_code`, [yc[0].id]);
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/candidates/:eventId — judges for an event (strict) ─
// Only judges whose `expertise` includes the event's category code.
router.get('/candidates/:eventId', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { rows: ev } = await pool.query(
      `SELECT c.code AS category_code, c.name AS category_name
       FROM events e LEFT JOIN categories c ON c.id = e.category_id WHERE e.id = $1`,
      [req.params.eventId]);
    if (!ev[0]) return res.status(404).json({ error: 'Event not found' });
    const code = ev[0].category_code;
    const ag = req.query.age_group_id ? Number(req.query.age_group_id) : null;
    const { rows } = await pool.query(
      `SELECT j.id, j.full_name, j.is_blacklisted, (j.phone IS NOT NULL) AS has_phone,
              EXISTS (SELECT 1 FROM judge_assignments ja
                      WHERE ja.judge_id = j.id AND ja.event_id = $2
                        AND ($3::int IS NULL OR ja.age_group_id = $3)) AS assigned
       FROM judges j
       WHERE $1 = ANY (j.expertise)
       ORDER BY j.full_name`, [code, req.params.eventId, ag]);
    res.json({ category_code: code, category_name: ev[0].category_name, candidates: rows });
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/event-assignments — scheduled (event × age group) rows ─
// ONE ROW per (schedule session date, event, age group), by date — an event
// scheduled across different dates is NOT clubbed. Each row is judged separately.
// Drives the Event assignment table.
router.get('/event-assignments', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { rows: yc } = await pool.query(`SELECT id FROM year_config WHERE is_active = TRUE LIMIT 1`);
    if (!yc[0]) return res.json([]);
    // Expand each schedule row's comma-separated age_groups into one row per group.
    const { rows } = await pool.query(
      `SELECT e.id AS event_id, e.event_code, e.event_name,
              c.code AS category_code, c.name AS category_name,
              to_char(s.event_date, 'YYYY-MM-DD') AS event_date,
              to_char(s.start_time, 'HH24:MI') AS start_time,
              s.venue, (s.status = 'confirmed') AS published,
              ag.id AS age_group_id, ag.code AS age_group_code, ag.label AS age_group_label, ag.sort_order,
              (SELECT COUNT(*)::int FROM registrations r
               WHERE r.event_id = e.id AND r.age_group_id = ag.id AND r.status NOT IN ('withdrawn','swapped')) AS entries,
              (SELECT string_agg(u.full_name, ', ') FROM mc_assignments ma
               JOIN users u ON u.id = ma.user_id WHERE ma.event_id = e.id AND ma.age_group_id = ag.id) AS mc_name,
              (SELECT string_agg(u.full_name, ', ') FROM timer_assignments tia
               JOIN users u ON u.id = tia.user_id WHERE tia.event_id = e.id AND tia.age_group_id = ag.id) AS timer_name,
              -- Results published for this age group → assignments are locked on the UI.
              (SELECT (COUNT(*) > 0 AND COUNT(*) FILTER (WHERE er.is_published) = COUNT(*))
                 FROM registrations rr LEFT JOIN event_results er ON er.registration_id = rr.id
                WHERE rr.event_id = e.id AND rr.age_group_id = ag.id AND rr.status = 'attended') AS results_published
       FROM schedule s
       JOIN events e ON e.id = s.event_id
       LEFT JOIN categories c ON c.id = e.category_id
       CROSS JOIN LATERAL unnest(string_to_array(COALESCE(NULLIF(s.age_groups, ''), s.age_groups), ', ')) AS grp(code)
       JOIN age_groups ag ON ag.year_id = s.year_id AND ag.code = trim(grp.code)
       WHERE s.year_id = $1 AND COALESCE(s.age_groups, '') <> ''
       ORDER BY s.event_date, s.start_time NULLS LAST, e.event_code, ag.sort_order`, [yc[0].id]);

    // judges per (event, age group)
    const byKey = {};
    const pairs = [...new Set(rows.map((r) => `${r.event_id}:${r.age_group_id}`))];
    if (pairs.length) {
      const { rows: asg } = await pool.query(
        `SELECT ja.id AS assignment_id, ja.event_id, ja.age_group_id, j.id AS judge_id, j.full_name,
                j.is_blacklisted, (j.phone IS NOT NULL) AS has_phone
         FROM judge_assignments ja JOIN judges j ON j.id = ja.judge_id
         WHERE ja.age_group_id IS NOT NULL ORDER BY j.full_name`);
      for (const a of asg) (byKey[`${a.event_id}:${a.age_group_id}`] ??= []).push(a);
    }
    res.json(rows.map((r) => ({ ...r, judges: byKey[`${r.event_id}:${r.age_group_id}`] || [] })));
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/by-event — judges per event, ALL age groups merged ──
// One entry per event (active year) with its distinct judges across every age
// group, each marked whether they actually took part ("came"): agreed the
// weightages, marked scoring done, agreed the result, or entered any score.
// Names only (no contact details — rule #11). Powers the "who came" lookup.
router.get('/by-event', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { rows: yc } = await pool.query(`SELECT id FROM year_config WHERE is_active = TRUE LIMIT 1`);
    if (!yc[0]) return res.json([]);
    const { rows } = await pool.query(
      `SELECT e.id AS event_id, e.event_code, e.event_name, c.name AS category_name,
              j.id AS judge_id, j.full_name,
              string_agg(DISTINCT ag.code, ', ' ORDER BY ag.code) AS age_groups,
              bool_or(
                ja.weightages_agreed_at IS NOT NULL
                OR ja.scoring_done_at IS NOT NULL
                OR ja.result_agreed_at IS NOT NULL
                OR EXISTS (SELECT 1 FROM scores s WHERE s.judge_assignment_id = ja.id)
              ) AS came
         FROM judge_assignments ja
         JOIN judges j ON j.id = ja.judge_id
         JOIN events e ON e.id = ja.event_id
         LEFT JOIN categories c ON c.id = e.category_id
         LEFT JOIN age_groups ag ON ag.id = ja.age_group_id
        WHERE e.year_id = $1
        GROUP BY e.id, e.event_code, e.event_name, c.name, j.id, j.full_name
        ORDER BY e.event_code, j.full_name`, [yc[0].id]);
    const byEvent = new Map();
    for (const r of rows) {
      if (!byEvent.has(r.event_id)) byEvent.set(r.event_id, {
        event_id: r.event_id, event_code: r.event_code, event_name: r.event_name,
        category_name: r.category_name, judges: [] });
      byEvent.get(r.event_id).judges.push({
        judge_id: r.judge_id, full_name: r.full_name, age_groups: r.age_groups, came: !!r.came });
    }
    const out = [...byEvent.values()].map((ev) => ({
      ...ev,
      total_count: ev.judges.length,
      came_count: ev.judges.filter((j) => j.came).length,
    }));
    res.json(out);
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/event/:eventId/send-otps — OTP all assigned judges ─
router.post('/event/:eventId/send-otps', requireRole(...assignRoles), async (req, res, next) => {
  try {
    const ag = req.body?.age_group_id ? Number(req.body.age_group_id) : null;
    const { rows: judges } = await pool.query(
      `SELECT DISTINCT j.id, j.full_name, j.phone FROM judge_assignments ja
       JOIN judges j ON j.id = ja.judge_id
       WHERE ja.event_id = $1 AND ($2::int IS NULL OR ja.age_group_id = $2)`,
      [req.params.eventId, ag]);
    if (!judges.length) return res.status(400).json({ error: 'No judges assigned to this event/age group yet' });
    // Deferred-judging events get standing codes (no expiry, reusable until reset).
    const { rows: evr } = await pool.query(`SELECT deferred_judging FROM events WHERE id = $1`, [req.params.eventId]);
    const standing = !!evr[0]?.deferred_judging;
    let delivered = 0; const skipped = []; const links = []; const codes = [];
    for (const j of judges) {
      if (!j.phone) { skipped.push(j.full_name); continue; }
      const code = await createOtp(j.phone, { standing });
      const r = await sendWhatsApp(j.phone, `KCA ITS — your judge login OTP is ${code}. Log in with phone ${normalizePhone(j.phone)}.`);
      if (r.delivered) delivered += 1;
      links.push({ name: j.full_name, phone: j.phone, url: r.link, delivered: !!r.delivered });
      codes.push({ id: j.id, name: j.full_name, phone: j.phone, code, standing });
      await pool.query(`UPDATE judges SET otp_sent_at = NOW(), otp_sent_by = $1, active_event_id = $3 WHERE id = $2`, [req.user.id, j.id, req.params.eventId]);
    }
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'SEND_EVENT_OTPS', entity: 'events', entityId: req.params.eventId, details: { delivered, skipped, standing } });
    // codes are always returned (endpoint is Chairman/SuperAdmin only) so they
    // can be read out / shared manually when WhatsApp is down.
    res.json({ total: judges.length, delivered, skipped, links, codes, deferred: standing });
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/:id/otp — the judge's current active login code ─────
// Chairman/SuperAdmin only. Lets you re-view a code to share it manually.
router.get('/:id/otp', requireRole(...assignRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT phone FROM judges WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Judge not found' });
    if (!rows[0].phone) return res.json({ code: null });
    const cur = await currentOtp(rows[0].phone);
    res.json(cur || { code: null });
  } catch (err) { next(err); }
});

// ── POST /api/admin/judges/:id/otp/reset — invalidate the judge's code(s) ─────
router.post('/:id/otp/reset', requireRole(...assignRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT phone FROM judges WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Judge not found' });
    const revoked = rows[0].phone ? await revokeOtps(rows[0].phone) : 0;
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'RESET_JUDGE_OTP', entity: 'judges', entityId: req.params.id });
    res.json({ ok: true, revoked });
  } catch (err) { next(err); }
});

// ── GET /api/admin/judges/export-xlsx — all judges + skills, bios, events ─────
// One workbook: "Judges" sheet (one row per judge with expertise, both bios and
// a concatenated list of events judged) + "Events judged" detail sheet (one row
// per judge-event). Contact fields included (manage roles only).
router.get('/export-xlsx', requireRole(...manageRoles), async (req, res, next) => {
  try {
    const ExcelJS = require('exceljs');
    const { rows: yc } = await pool.query(
      `SELECT id FROM year_config WHERE ($1::int IS NULL AND is_active = TRUE) OR id = $1 LIMIT 1`,
      [req.query.year_id || null]);
    const yearId = yc[0]?.id || null;

    const { rows } = await pool.query(
      `SELECT j.id, j.full_name, j.phone, j.whatsapp, j.email,
              j.bio, j.detailed_bio, j.expertise,
              j.is_blacklisted, j.blacklist_reason,
              COALESCE((SELECT string_agg(DISTINCT c.name, ', ')
                        FROM categories c
                        WHERE c.code = ANY(j.expertise)
                          AND ($1::int IS NULL OR c.year_id = $1)), '') AS expertise_names,
              ev.events_judged, COALESCE(ev.event_count, 0) AS event_count
       FROM judges j
       LEFT JOIN LATERAL (
         SELECT string_agg(DISTINCT e.event_code || ' \u2014 ' || e.event_name, '; ') AS events_judged,
                COUNT(DISTINCT e.id) AS event_count
         FROM judge_assignments ja
         JOIN events e ON e.id = ja.event_id
         WHERE ja.judge_id = j.id AND ($1::int IS NULL OR e.year_id = $1)
       ) ev ON TRUE
       ORDER BY j.full_name`, [yearId]);

    const { rows: detail } = await pool.query(
      `SELECT j.full_name AS judge, e.event_code, e.event_name,
              c.name AS category
       FROM judge_assignments ja
       JOIN judges j ON j.id = ja.judge_id
       JOIN events e ON e.id = ja.event_id
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE ($1::int IS NULL OR e.year_id = $1)
       GROUP BY j.full_name, e.event_code, e.event_name, c.name
       ORDER BY j.full_name, e.event_code`, [yearId]);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'KCA ITS';
    wb.created = new Date();
    const styleHeader = (ws) => {
      const h = ws.getRow(1);
      h.font = { bold: true };
      h.alignment = { vertical: 'middle' };
      ws.views = [{ state: 'frozen', ySplit: 1 }];
    };

    const ws = wb.addWorksheet('Judges');
    ws.columns = [
      { header: 'Judge', key: 'full_name', width: 26 },
      { header: 'Phone', key: 'phone', width: 15 },
      { header: 'WhatsApp', key: 'whatsapp', width: 15 },
      { header: 'Email', key: 'email', width: 26 },
      { header: 'Expertise (skills)', key: 'expertise_names', width: 30 },
      { header: 'Short bio', key: 'bio', width: 50 },
      { header: 'Detailed bio', key: 'detailed_bio', width: 70 },
      { header: 'No. of events judged', key: 'event_count', width: 18 },
      { header: 'Events judged', key: 'events_judged', width: 60 },
      { header: 'Blacklisted', key: 'blacklisted', width: 12 },
      { header: 'Blacklist reason', key: 'blacklist_reason', width: 30 },
    ];
    rows.forEach((r) => ws.addRow({
      ...r,
      blacklisted: r.is_blacklisted ? 'Yes' : 'No',
      events_judged: r.events_judged || '',
    }));
    ws.getColumn('bio').alignment = { wrapText: true, vertical: 'top' };
    ws.getColumn('detailed_bio').alignment = { wrapText: true, vertical: 'top' };
    ws.getColumn('events_judged').alignment = { wrapText: true, vertical: 'top' };
    styleHeader(ws);

    const wsD = wb.addWorksheet('Events judged');
    wsD.columns = [
      { header: 'Judge', key: 'judge', width: 26 },
      { header: 'Event code', key: 'event_code', width: 12 },
      { header: 'Event', key: 'event_name', width: 36 },
      { header: 'Category', key: 'category', width: 22 },
    ];
    detail.forEach((r) => wsD.addRow(r));
    styleHeader(wsD);

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'EXPORT_JUDGES', entity: 'judges' });
    const buf = await wb.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="judges.xlsx"');
    res.send(Buffer.from(buf));
  } catch (err) { next(err); }
});

module.exports = router;
