// src/routes/register.routes.js  (mounted at /api/register, public-facing)
//
// DB-verified column names (do not assume):
//   participants: id, year_id, school_id, cpr_number, full_name, dob, gender,
//                 age_group_id, guardian_name, guardian_phone, photo_url,
//                 cpr_scan_url, membership_status, pwa_username, created_at, updated_at
//   users:        id, full_name, email, phone, password_hash, role, is_active,
//                 last_login_at, created_at, updated_at
//   registrations: id, year_id, participant_id, team_id, event_id, age_group_id,
//                  category_id, status (enum: registered|attended|absent|withdrawn|swapped),
//                  dance_teacher, music_teacher, registered_at, registered_by, updated_at
//   teams:         id, year_id, event_id, school_id, age_group_id, team_name, created_at
//   team_members:  id, team_id, participant_id, is_substitute, attendance_confirmed,
//                  confirmed_by, confirmed_at, created_at
//   age_groups:    id, year_id, code, label, dob_from, dob_to, sort_order
//   year_config:   id (PK), is_active (bool), max_individual_events, reg_deadline,
//                  team_reg_deadline, teacher_name_deadline

const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const pool = require('../db');
const { verifyMembership } = require('../services/membership');
const { sendWhatsApp, sendWhatsAppMany } = require('../utils/notify');
const { sendEmail, registrationConfirmationHtml } = require('../utils/email');
const { logAudit, logAccessDenied } = require('../utils/audit');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Returns the active year_config row or null. Accepts an optional pg client. */
async function getActiveYear(clientOrPool) {
  const db = clientOrPool || pool;
  const { rows } = await db.query(
    `SELECT id, max_individual_events, reg_deadline, team_reg_deadline, teacher_name_deadline
     FROM year_config WHERE is_active = TRUE LIMIT 1`,
  );
  return rows[0] || null;
}

/** BHD uses 3 decimal places. */
const round3 = (x) => Math.round(Number(x) * 1000) / 1000;

// ── Phone validation ──────────────────────────────────────────────────────────
// Contact numbers (parent phone, guardian phone, team captain) are Bahrain
// numbers: exactly 8 digits, ignoring spaces and an optional +973 / 00973
// country code. WhatsApp numbers may be from any country, so they are only
// checked for a sane international length (8–15 digits, optional leading +).
const onlyDigits = (s) => String(s ?? '').replace(/\D/g, '');
/** Strip an optional Bahrain country code and return the local digits. */
function bahrainLocal(raw) {
  let d = onlyDigits(raw);
  if (d.startsWith('00973')) d = d.slice(5);
  else if (d.length === 11 && d.startsWith('973')) d = d.slice(3);
  return d;
}
/** True when `raw` is a valid Bahrain contact number (8 local digits). */
const isBahrainPhone = (raw) => bahrainLocal(raw).length === 8;
/** True when `raw` is a plausible international number (8–15 digits). */
function isIntlPhone(raw) {
  const d = onlyDigits(raw);
  return d.length >= 8 && d.length <= 15;
}

/** Fee for one event: member rate when KCA membership is verified active. */
function eventFee(ev, memberActive) {
  const std = Number(ev.fee_amount || 0);
  if (!memberActive) return round3(std);
  return round3(ev.member_fee_amount != null ? Number(ev.member_fee_amount) : std);
}

/** Gender eligibility (§4.1 event gender split): 'boys' = M, 'girls' = F. */
function genderEligible(genderSplit, participantGender) {
  if (genderSplit === 'boys')  return participantGender === 'M';
  if (genderSplit === 'girls') return participantGender === 'F';
  return true; // 'common' / 'none' / unset
}

/**
 * Bahrain CPR format: YYMM##### (9 digits; a leading 0 may be dropped, so
 * 8 digits is also valid — e.g. year 2008 CPR may start with '8'). Returns
 * an error string when the CPR prefix does not match the DOB, else null.
 */
function cprDobMismatch(cpr, dob) {
  const digits = String(cpr).replace(/\D/g, '');
  if (digits.length !== 8 && digits.length !== 9)
    return 'CPR number must be 8 or 9 digits';
  const full = digits.length === 8 ? '0' + digits : digits;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return 'Invalid date of birth';
  const yy = String(d.getFullYear() % 100).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  if (full.slice(0, 2) !== yy || full.slice(2, 4) !== mm)
    return `CPR starts with ${full.slice(0, 4)} but date of birth ${dob} requires ${yy}${mm} (YYMM)`;
  return null;
}

/**
 * Specific, member-named "which field is missing" message for a typed member,
 * so a parent entering several members is told exactly which child and field
 * is the problem instead of a generic "a member is incomplete". Returns the
 * message, or null when all required fields are present.
 */
function memberFieldError(m, label) {
  if (!m.cpr_number || !String(m.cpr_number).trim()) return `${label}: CPR number is required`;
  if (!m.full_name || !String(m.full_name).trim()) return `${label}: full name is required`;
  if (!m.dob) return `${label}: date of birth is required`;
  if (!['M', 'F'].includes(m.gender)) return `${label}: gender (M/F) is required`;
  if (!m.school_id) return `${label}: school is required`;
  return null;
}

/** The PARENT account's membership drives member rates (collected at signup). */
async function parentMemberActive(db, userId) {
  const { rows } = await db.query(
    `SELECT membership_status FROM users WHERE id = $1`, [userId]);
  return rows[0]?.membership_status === 'active';
}

/**
 * Verifies a user's KCA membership against mem.kcabah.com, checking the
 * subscription is paid up to year_config.member_subscription_upto.
 * Updates the users row and returns { status, name, note }.
 */
async function verifyAndStoreUserMembership(userId, memberNo) {
  const { rows: cfgRows } = await pool.query(
    `SELECT member_subscription_upto FROM year_config WHERE is_active = TRUE LIMIT 1`);
  const upto = cfgRows[0]?.member_subscription_upto || null;
  const result = await verifyMembership(memberNo, upto);
  const status = result.error === 'API_UNAVAILABLE' ? 'pending'
    : result.valid && result.active ? 'active'
    : result.valid ? 'lapsed'
    : 'none';
  await pool.query(
    `UPDATE users SET kca_member_no = $1, membership_status = $2,
            membership_checked_at = NOW(), updated_at = NOW()
     WHERE id = $3`,
    [memberNo, status, userId]);
  const note =
    status === 'active'  ? 'KCA membership verified — member rates apply.' :
    status === 'lapsed'  ? `Your KCA subscription is not paid up${upto ? ` to ${upto}` : ''}. ` +
                           'Full event fees will apply. Please update your subscription to avail the KCA member rates.' :
    status === 'pending' ? 'Membership could not be verified right now — KCA will confirm it manually. Full fees apply until confirmed.' :
    'Member number not recognised — full event fees will apply.';
  return { status, name: result.name || null, note };
}

/**
 * Team member eligibility (competition rule §5.5):
 * A team may include members of its OWN bracket OR YOUNGER — e.g. a Seniors
 * team (Groups 3–5) may field Junior-group children (Groups 1–2). It may NOT
 * include a member OLDER than its bracket (a Juniors team cannot take a Senior).
 * "Older" = born BEFORE the earliest eligible group's start date.
 * Returns { ok, age_group_id?, ranges, younger? } — ranges for error messages.
 */
async function dobEligibleForEvent(db, eventId, dob) {
  const { rows } = await db.query(
    `SELECT ag.id, ag.code, ag.label, ag.dob_from, ag.dob_to
     FROM event_age_groups eag JOIN age_groups ag ON ag.id = eag.age_group_id
     WHERE eag.event_id = $1 ORDER BY ag.sort_order`,
    [eventId]);
  if (!rows.length) return { ok: false, ranges: rows };
  const d = new Date(dob);
  // 1) Exact match: DOB inside one of the event's own eligible groups.
  for (const ag of rows) {
    if (d >= new Date(ag.dob_from) && d <= new Date(ag.dob_to))
      return { ok: true, age_group_id: ag.id, ranges: rows };
  }
  // 2) Younger than the bracket is allowed (a Seniors team may field juniors).
  //    Reject only members OLDER than the oldest eligible group, i.e. born
  //    before the earliest dob_from across the event's eligible groups.
  const earliestFrom = rows.reduce(
    (min, ag) => (new Date(ag.dob_from) < min ? new Date(ag.dob_from) : min),
    new Date(rows[0].dob_from));
  if (d >= earliestFrom) return { ok: true, age_group_id: null, ranges: rows, younger: true };
  return { ok: false, ranges: rows };
}

/** Looks up the age_group_id for a given DOB (ISO string) within a year. */
async function resolveAgeGroup(dob, yearId) {
  const { rows } = await pool.query(
    `SELECT id FROM age_groups
     WHERE year_id = $1 AND dob_from <= $2::date AND dob_to >= $2::date
     LIMIT 1`,
    [yearId, dob],
  );
  return rows[0]?.id || null;
}

// ── Ownership guard ──────────────────────────────────────────────────────────
// A parent may only read/modify a participant they created. Prevents a logged-in
// parent from reaching another family's child by changing the id (or CPR).
const PORTAL_STAFF_ROLES = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman'];
async function assertOwnsParticipant(participantId, user, req) {
  // A parent owns a participant if they CREATED the record, or if they have
  // registered any of that child's INDIVIDUAL events (registrations.registered_by).
  // The second case covers children first created by someone else (e.g. a dance
  // teacher's team entry) whose individual events the parent registered — these
  // are exactly the children shown on the parent's dashboard. Team registrations
  // carry team_id (participant_id IS NULL), so they never match here. Not an
  // IDOR: a registered_by row can only exist where this parent already acted on
  // the child through an ownership-gated endpoint.
  const { rows } = await pool.query(
    `SELECT p.id, p.created_by,
            EXISTS (SELECT 1 FROM registrations r
                     WHERE r.participant_id = p.id AND r.registered_by = $2) AS registered_by_me
       FROM participants p WHERE p.id = $1`,
    [participantId, user.id]);
  if (!rows[0]) return { status: 404, error: 'Participant not found' };
  const owns = rows[0].created_by === user.id || rows[0].registered_by_me === true;
  if (!PORTAL_STAFF_ROLES.includes(user.role) && !owns) {
    if (req) logAccessDenied(req, 'Tried to access a participant belonging to another account',
      { targetType: 'participants', targetId: Number(participantId), alert: true });
    return { status: 403, error: 'This participant belongs to another account' };
  }
  return { ok: true, created_by: rows[0].created_by };
}

// ── Payment proof uploads (images only, 5 MB) ────────────────────────────────
// Written to the persistent upload dir (Render disk in prod) so payment proofs
// and CPR/team document scans survive redeploys. See utils/uploads.js.
const { uploadDir } = require('../utils/uploads');
const proofUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) =>
      cb(null, `proof-${req.user?.id || 'x'}-${Date.now()}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    cb(null, /^image\/(png|jpe?g|webp|heic)$/i.test(file.mimetype)),
});

// POST /api/register/upload — parent uploads a payment proof screenshot.
router.post('/upload', authenticate, proofUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image received (png/jpg/webp, max 5 MB)' });
  res.json({ url: `/uploads/${req.file.filename}` });
});

// Documents (CPR scans etc.): images OR PDFs, up to 10 MB — team bulk scans
// often pack all members into one or two PDFs.
const docUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) =>
      cb(null, `doc-${req.user?.id || 'x'}-${Date.now()}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    cb(null, /^(image\/(png|jpe?g|webp|heic)|application\/pdf)$/i.test(file.mimetype)),
});

// ── GET /api/register/config ─────────────────────────────────────────────────
// Returns active year config for the registration portal (no auth).
router.get('/config', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, max_individual_events, reg_deadline, team_reg_deadline, team_member_deadline,
              teacher_name_deadline, benefit_pay_number, kca_iban, rules_pdf_url, its_logo_url,
              kca_logo_url, sponsor_logo_url, sponsor_name, event_year_label
       FROM year_config WHERE is_active = TRUE LIMIT 1`,
    );
    if (!rows[0]) return res.status(404).json({ error: 'No active year configured' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── GET /api/register/schools ─────────────────────────────────────────────────
// Public list of schools (schools table has no year_id — it is a global lookup).
router.get('/schools', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name FROM schools WHERE is_active = TRUE ORDER BY name`,
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/register/age-groups ─────────────────────────────────────────────
// Public age group list for the active year.
router.get('/age-groups', async (req, res, next) => {
  try {
    const cfg = await getActiveYear();
    if (!cfg) return res.json([]);
    const { rows } = await pool.query(
      `SELECT id, code, label, dob_from, dob_to
       FROM age_groups WHERE year_id = $1 ORDER BY sort_order, code`,
      [cfg.id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/register/events ─────────────────────────────────────────────────
// Public events list. Optional ?age_group_id= to filter to a participant's group.
router.get('/events', async (req, res, next) => {
  try {
    const cfg = await getActiveYear();
    if (!cfg) return res.json([]);
    const { age_group_id, gender, kind } = req.query;
    const args = [cfg.id];
    const ageFilter = age_group_id ? 'AND eag.age_group_id = $2' : '';
    if (age_group_id) args.push(age_group_id);
    let kindFilter = '';
    if (kind === 'individual' || kind === 'team') {
      args.push(kind);
      kindFilter = `AND e.event_kind = $${args.length}`;
    }

    const { rows } = await pool.query(
      `SELECT DISTINCT e.id, e.event_name, e.event_code, e.event_kind, e.fee_amount, e.member_fee_amount,
              e.gender_split, c.name AS category_name
       FROM events e
       JOIN event_age_groups eag ON eag.event_id = e.id
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE e.year_id = $1 ${ageFilter} ${kindFilter} AND e.is_cancelled = FALSE AND e.is_generated = FALSE
       ORDER BY e.event_code`,
      args,
    );
    // Optional gender filter (§4.1 gender split)
    const filtered = gender ? rows.filter((e) => genderEligible(e.gender_split, gender)) : rows;
    res.json(filtered);
  } catch (err) { next(err); }
});

// ── POST /api/register/account ───────────────────────────────────────────────
// Creates a parent user account. Role is 'Viewer' until admin elevates it.
router.post('/account', async (req, res, next) => {
  try {
    const { email, password, full_name, phone, whatsapp_number, whatsapp_number_2, kca_member_no } = req.body;
    // How did they hear about ITS this year (optional, multi-select + free-text 'Other').
    const HEARD_OPTIONS = ['Facebook', 'Instagram', 'WhatsApp group', "Friend's status/story", 'Newspaper ad', 'Newspaper report', 'Flyer from school', 'School notice', 'Other'];
    const heardRaw = Array.isArray(req.body.heard_about_sources) ? req.body.heard_about_sources : [];
    const heardSources = HEARD_OPTIONS.filter((o) => heardRaw.includes(o));
    const heardOther = heardSources.includes('Other') && typeof req.body.heard_about_other === 'string'
      ? req.body.heard_about_other.trim().slice(0, 200) || null : null;
    if (!email || !password || !full_name)
      return res.status(400).json({ error: 'email, password and full_name are required' });
    if (phone && !isBahrainPhone(phone))
      return res.status(400).json({ error: 'Contact number must be a valid Bahrain number (8 digits).' });
    if (whatsapp_number && !isIntlPhone(whatsapp_number))
      return res.status(400).json({ error: 'Enter a valid WhatsApp number including country code.' });
    if (whatsapp_number_2 && !isIntlPhone(whatsapp_number_2))
      return res.status(400).json({ error: 'The second WhatsApp number must include the country code.' });

    const existing = await pool.query(
      `SELECT id FROM users WHERE email = $1`, [email.toLowerCase()],
    );
    if (existing.rows[0])
      return res.status(409).json({ error: 'An account with this email already exists' });

    const passwordHash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (full_name, email, phone, whatsapp_number, whatsapp_number_2, password_hash, role, is_active,
                          heard_about_sources, heard_about_other, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Viewer', TRUE, $7::text[], $8, NOW(), NOW())
       RETURNING id, email, full_name, role`,
      [full_name, email.toLowerCase(), phone || null, whatsapp_number || null, whatsapp_number_2 || null, passwordHash,
       heardSources.length ? heardSources : null, heardOther],
    );

    // Verify KCA membership live against mem.kcabah.com (§4.3), incl. the
    // paid-up-to month set in Year Setup. Never blocks account creation.
    let membership = null;
    if (kca_member_no?.trim()) {
      try { membership = await verifyAndStoreUserMembership(rows[0].id, kca_member_no.trim()); }
      catch (e) { console.error('membership verify at signup failed:', e.message); }
    }
    res.status(201).json({ ...rows[0], membership });
  } catch (err) { next(err); }
});

// ── GET /api/register/account/me — current parent account (for editing) ──────
router.get('/account/me', authenticate, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, full_name, email, phone, whatsapp_number, whatsapp_number_2, kca_member_no, membership_status
       FROM users WHERE id = $1`, [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Account not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── PUT /api/register/account — parent updates their own contact details ─────
router.put('/account', authenticate, async (req, res, next) => {
  try {
    const { full_name, phone, whatsapp_number, whatsapp_number_2, kca_member_no } = req.body;
    if (phone && !isBahrainPhone(phone))
      return res.status(400).json({ error: 'Contact number must be a valid Bahrain number (8 digits).' });
    if (whatsapp_number && !isIntlPhone(whatsapp_number))
      return res.status(400).json({ error: 'WhatsApp number must include the country code (e.g. +973...).' });
    if (whatsapp_number_2 && !isIntlPhone(whatsapp_number_2))
      return res.status(400).json({ error: 'The second WhatsApp number must include the country code (e.g. +973...).' });

    await pool.query(
      `UPDATE users SET
         full_name = COALESCE(NULLIF($1, ''), full_name),
         phone = $2,
         whatsapp_number = $3,
         whatsapp_number_2 = $4,
         updated_at = NOW()
       WHERE id = $5`,
      [full_name ? full_name.trim() : null, phone ? phone.trim() : null,
       whatsapp_number ? whatsapp_number.trim() : null,
       whatsapp_number_2 ? whatsapp_number_2.trim() : null, req.user.id]);

    let membership = null;
    if (kca_member_no !== undefined) {
      if (kca_member_no && kca_member_no.trim()) {
        try { membership = await verifyAndStoreUserMembership(req.user.id, kca_member_no.trim()); }
        catch (e) { console.error('membership verify on account update failed:', e.message); }
      } else {
        await pool.query(`UPDATE users SET kca_member_no = NULL, membership_status = 'none' WHERE id = $1`, [req.user.id]);
      }
    }

    // Fill the guardian contact on this parent's participants that still have none,
    // so reminders and notifications can reach them.
    const contact = (whatsapp_number && whatsapp_number.trim()) || (phone && phone.trim()) || null;
    if (contact) {
      await pool.query(
        `UPDATE participants SET guardian_phone = $1, updated_at = NOW()
         WHERE created_by = $2 AND (guardian_phone IS NULL OR guardian_phone = '')`,
        [contact, req.user.id]);
    }

    const { rows } = await pool.query(
      `SELECT id, full_name, email, phone, whatsapp_number, whatsapp_number_2, kca_member_no, membership_status
       FROM users WHERE id = $1`, [req.user.id]);
    res.json({ ...rows[0], membership });
  } catch (err) { next(err); }
});

// ── Password reset (parent self-service) ─────────────────────────────────────
// Parents sign in with email + password. If they forget it, they request a
// reset link by email; the link carries a single-use token (only its SHA-256
// hash is stored) valid for 1 hour. Responses are intentionally generic so the
// endpoint cannot be used to discover which emails have accounts.
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');

/** Resolve the public site host (no scheme, no trailing slash) for links. */
// Known hosts that serve THIS app (the parent portal). The reset link must land
// on the app — never on the KCA website (year_config.website_domain), which is a
// different site. We take the host from the request the parent actually used,
// but only accept it if it is one of these (prevents host-header injection);
// an APP_URL env var, if set, always wins.
const APP_HOSTS = [
  'talentscan.kcabah.com',
  'its-app-staging.onrender.com',
  'its-app.onrender.com',
  'localhost:5173', 'localhost:4000', '127.0.0.1:5173', '127.0.0.1:4000',
];
function resetSiteBase(req) {
  if (process.env.APP_URL && /^https?:\/\//i.test(process.env.APP_URL))
    return process.env.APP_URL.replace(/\/+$/, '');
  let host = null, proto = 'https';
  const origin = req.headers.origin;
  if (origin && /^https?:\/\//i.test(origin)) {
    try { const u = new URL(origin); host = u.host; proto = u.protocol.replace(':', ''); } catch { /* ignore */ }
  }
  if (!host) {
    host = req.headers['x-forwarded-host'] || req.headers.host || null;
    proto = String(req.headers['x-forwarded-proto'] || proto).split(',')[0].trim() || 'https';
  }
  if (host && APP_HOSTS.includes(String(host).toLowerCase())) return `${proto}://${host}`;
  return 'https://talentscan.kcabah.com';
}

// POST /api/register/forgot-password  { email }
router.post('/forgot-password', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    // Always return the same response, whether or not the email exists.
    const generic = { ok: true };
    if (!email) return res.json(generic);

    const { rows } = await pool.query(
      `SELECT id, full_name, email FROM users WHERE lower(email) = $1 AND is_active = TRUE LIMIT 1`,
      [email]);
    const user = rows[0];
    if (!user) return res.json(generic);

    // Invalidate any earlier unused tokens for this user, then issue a new one.
    await pool.query(
      `UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
      [user.id]);
    const token = crypto.randomBytes(32).toString('hex');
    await pool.query(
      `INSERT INTO password_resets (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
      [user.id, sha256(token)]);

    const base = resetSiteBase(req);
    const link = `${base}/register/reset?token=${token}`;
    const name = (user.full_name || '').split(' ')[0] || 'there';
    const html =
      `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;color:#0f172a;line-height:1.6">` +
      `<p>Dear ${name},</p>` +
      `<p>We received a request to reset the password for your KCA Indian Talent Scan (ITS) 2026 registration account.</p>` +
      `<p><a href="${link}" style="display:inline-block;background:#1e3a8a;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Reset my password</a></p>` +
      `<p style="font-size:13px;color:#475569">Or paste this link into your browser:<br><a href="${link}">${link}</a></p>` +
      `<p style="font-size:13px;color:#475569">This link is valid for 1 hour and can be used once. If you did not request this, you can safely ignore this email — your password will not change.</p>` +
      `<p style="margin-top:18px">Warm regards,<br>KCA Indian Talent Scan Team</p>` +
      `</div>`;
    // Fire-and-forget; never reveal delivery status to the caller.
    sendEmail({ to: user.email, subject: 'Reset your ITS 2026 registration password', html })
      .catch((e) => console.error('reset email failed:', e.message));

    return res.json(generic);
  } catch (err) { next(err); }
});

// POST /api/register/reset-password  { token, password }
router.post('/reset-password', async (req, res, next) => {
  try {
    const token = String(req.body.token || '').trim();
    const password = String(req.body.password || '');
    if (!token) return res.status(400).json({ error: 'Reset link is missing its token. Please request a new one.' });
    if (password.length < 6)
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });

    const { rows } = await pool.query(
      `SELECT id, user_id FROM password_resets
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [sha256(token)]);
    const row = rows[0];
    if (!row)
      return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });

    const passwordHash = await bcrypt.hash(password, 10);
    await pool.query(
      `UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`,
      [passwordHash, row.user_id]);
    // Consume this token and clear any other outstanding ones for the user.
    await pool.query(
      `UPDATE password_resets SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL`,
      [row.user_id]);

    try {
      await logAudit({ actorId: row.user_id, actorRole: 'Viewer', action: 'PASSWORD_RESET', entity: 'users', entityId: row.user_id });
    } catch (e) { /* audit is best-effort */ }

    return res.json({ ok: true });
  } catch (err) { next(err); }
});

// ── POST /api/register/participant ───────────────────────────────────────────
// Registers a participant (child) under the active year. Requires auth token.
router.post('/participant', authenticate, async (req, res, next) => {
  try {
    const { cpr_number, full_name, dob, gender, school_id,
            guardian_name, guardian_phone, cpr_scan_url, cpr_scan_back_url, photo_url,
            cpr_verified_method } = req.body;
    if (!cpr_number || !full_name || !dob || !gender)
      return res.status(400).json({ error: 'cpr_number, full_name, dob and gender are required' });
    if (!['M', 'F'].includes(gender))
      return res.status(400).json({ error: 'gender must be M (male) or F (female)' });
    if (guardian_phone && !isBahrainPhone(guardian_phone))
      return res.status(400).json({ error: 'Guardian contact number must be a valid Bahrain number (8 digits).' });

    // CPR prefix must match the date of birth (YYMM#####, leading 0 may drop)
    const cprErr = cprDobMismatch(cpr_number, dob);
    if (cprErr) return res.status(400).json({ error: cprErr });

    // Original CPR document scan is compulsory (§5.1 manual-entry fallback)
    if (!cpr_scan_url)
      return res.status(400).json({ error: 'Please upload a scan/photo of the CPR card (cpr_scan_url)' });

    const cfg = await getActiveYear();
    if (!cfg) return res.status(400).json({ error: 'No active year configuration' });

    // Contact details default to the parent account — not re-entered (§5.1)
    const { rows: parentRows } = await pool.query(
      `SELECT full_name, phone, whatsapp_number FROM users WHERE id = $1`, [req.user.id]);
    const parent = parentRows[0] || {};
    const gName  = guardian_name  || parent.full_name || null;
    const gPhone = guardian_phone || parent.whatsapp_number || parent.phone || null;

    const age_group_id = await resolveAgeGroup(dob, cfg.id);

    // If this CPR is already registered in the current year, return the existing record
    const { rows: existing } = await pool.query(
      `SELECT p.*, s.name AS school_name, ag.code AS age_group_code, ag.label AS age_group_label
       FROM participants p
       LEFT JOIN schools s ON s.id = p.school_id
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       WHERE p.cpr_number = $1 AND p.year_id = $2`,
      [cpr_number, cfg.id],
    );
    if (existing[0]) {
      // Backfill gender when the stored record has none — e.g. the child was
      // first created via team-sheet entry, which does not capture gender.
      // Without this, gender-specific individual events are silently dropped at
      // save. The parent re-adding the child here supplies a valid M/F.
      if (!existing[0].gender && (gender === 'M' || gender === 'F')) {
        await pool.query(
          `UPDATE participants SET gender = $1, updated_at = NOW() WHERE id = $2`,
          [gender, existing[0].id]);
        existing[0].gender = gender;
      }
      return res.status(200).json({ ...existing[0], already_existed: true });
    }

    const { rows } = await pool.query(
      `INSERT INTO participants
         (year_id, cpr_number, full_name, dob, gender, school_id, age_group_id,
          guardian_name, guardian_phone, cpr_scan_url, cpr_scan_back_url, photo_url,
          cpr_verified_method, created_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW(),NOW())
       RETURNING *`,
      [cfg.id, cpr_number, full_name, dob, gender || null, school_id || null,
       age_group_id, gName, gPhone, cpr_scan_url, cpr_scan_back_url || null,
       photo_url || null, cpr_verified_method === 'ocr' ? 'ocr' : 'manual',
       req.user.id],
    );
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

// ── PATCH /api/register/participant/:id ──────────────────────────────────────
// Parent corrects identity details (e.g. after the Admin flags an issue).
// Resets the admin verification to 'pending' for re-checking. Fully audited.
router.patch('/participant/:id', authenticate, async (req, res, next) => {
  try {
    const { rows: pRows } = await pool.query(
      `SELECT * FROM participants WHERE id = $1`, [req.params.id]);
    const p = pRows[0];
    if (!p) return res.status(404).json({ error: 'Participant not found' });
    const staff = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman'].includes(req.user.role);
    if (!staff && p.created_by !== req.user.id)
      return res.status(403).json({ error: 'This participant belongs to another account' });

    const { full_name, dob, cpr_number, gender, school_id,
            cpr_scan_url, cpr_scan_back_url, photo_url, cpr_verified_method } = req.body;

    // Parents may only re-upload documents (CPR scans + photo). Name / DOB /
    // CPR number / gender / school are office-only, so a parent cannot shift an
    // age group (via DOB) or alter identity after the list is out.
    const canEditIdentity = staff;
    const eff_full_name = canEditIdentity ? full_name : undefined;
    const eff_dob       = canEditIdentity ? dob : undefined;
    const eff_cpr       = canEditIdentity ? cpr_number : undefined;
    const eff_gender    = canEditIdentity ? gender : undefined;
    const eff_school    = canEditIdentity ? school_id : undefined;

    const newCpr = eff_cpr ?? p.cpr_number;
    const newDob = eff_dob ?? (p.dob ? new Date(p.dob).toISOString().slice(0, 10) : null);
    const cprErr = cprDobMismatch(newCpr, newDob);
    if (cprErr) return res.status(400).json({ error: cprErr });

    const cfg = await getActiveYear();
    const ageGroupId = eff_dob ? await resolveAgeGroup(newDob, p.year_id) : p.age_group_id;

    const before = {
      full_name: p.full_name, dob: p.dob, cpr_number: p.cpr_number,
      gender: p.gender, school_id: p.school_id,
      admin_verified_status: p.admin_verified_status,
    };
    const { rows } = await pool.query(
      `UPDATE participants SET
         full_name = COALESCE($1, full_name),
         dob = COALESCE($2, dob),
         cpr_number = COALESCE($3, cpr_number),
         gender = COALESCE($4, gender),
         school_id = COALESCE($5, school_id),
         cpr_scan_url = COALESCE($6, cpr_scan_url),
         cpr_scan_back_url = COALESCE($7, cpr_scan_back_url),
         photo_url = COALESCE($8, photo_url),
         cpr_verified_method = COALESCE($9, cpr_verified_method),
         age_group_id = COALESCE($10, age_group_id),
         admin_verified_status = 'pending',
         admin_verify_note = NULL,
         updated_at = NOW()
       WHERE id = $11 RETURNING *`,
      [eff_full_name || null, eff_dob || null, eff_cpr || null, eff_gender || null,
       eff_school || null, cpr_scan_url || null, cpr_scan_back_url || null,
       photo_url || null,
       cpr_verified_method === 'ocr' ? 'ocr' : (cpr_verified_method === 'manual' ? 'manual' : null),
       ageGroupId, req.params.id]);

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'PARENT_CORRECT_PARTICIPANT', entity: 'participants', entityId: p.id,
      before,
      details: { full_name: rows[0].full_name, dob: rows[0].dob, cpr_number: rows[0].cpr_number,
                 gender: rows[0].gender, school_id: rows[0].school_id,
                 admin_verified_status: 'pending' },
      reason: 'Parent corrected participant details' });

    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── PUT /api/register/participant/:id/photo ──────────────────────────────────
// Replace the participant PHOTO only (parent or staff), at any time — e.g. when
// a poor-quality or group photo was uploaded. Does NOT change CPR / identity
// verification status, unlike the correction route above.
router.put('/participant/:id/photo', authenticate, async (req, res, next) => {
  try {
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) return res.status(_own.status).json({ error: _own.error });
    const { photo_url } = req.body;
    if (!photo_url) return res.status(400).json({ error: 'photo_url is required' });
    const { rows } = await pool.query(
      `UPDATE participants SET photo_url = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [photo_url, req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Participant not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UPDATE_PHOTO', entity: 'participants', entityId: req.params.id,
      details: { photo_url } });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── GET /api/register/participant/lookup ─────────────────────────────────────
// Lookup by CPR in the active year. MUST be defined before /:id.
// Returns { found: true, participant: {...} } or { found: false }.
router.get('/participant/lookup', authenticate, async (req, res, next) => {
  try {
    const { cpr_number } = req.query;
    if (!cpr_number) return res.status(400).json({ error: 'cpr_number is required' });

    const cfg = await getActiveYear();
    if (!cfg) return res.status(400).json({ error: 'No active year' });

    const { rows } = await pool.query(
      `SELECT p.*, s.name AS school_name,
              ag.code AS age_group_code, ag.label AS age_group_label
       FROM participants p
       LEFT JOIN schools s ON s.id = p.school_id
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       WHERE p.cpr_number = $1 AND p.year_id = $2 LIMIT 1`,
      [cpr_number.trim(), cfg.id],
    );
    if (!rows[0]) return res.json({ found: false });

    // Privacy: only reveal a record that belongs to this parent (or staff).
    // A child this parent did not create (e.g. entered into a team by their
    // dance teacher) can still be CLAIMED — but only if it has no individual
    // registrations yet, and only after the parent proves the date of birth
    // (POST /participant/claim). We reveal no details here.
    const isStaff = PORTAL_STAFF_ROLES.includes(req.user.role);
    // Owned if this parent created the record OR registered any of the child's
    // individual events (same rule as assertOwnsParticipant / the dashboard).
    const { rows: mine } = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM registrations r
                       WHERE r.participant_id = $1 AND r.registered_by = $2) AS registered_by_me`,
      [rows[0].id, req.user.id]);
    const ownsIt = rows[0].created_by === req.user.id || mine[0].registered_by_me === true;
    if (!isStaff && !ownsIt) {
      const { rows: cnt } = await pool.query(
        `SELECT COUNT(*)::int AS c FROM registrations
         WHERE participant_id = $1 AND status NOT IN ('withdrawn','swapped')`,
        [rows[0].id]);
      // Claimable when it is not already registered for individual events by
      // someone else (team-only / unclaimed record).
      return res.json({ found: true, owned: false, claimable: cnt[0].c === 0 });
    }

    const { rows: regs } = await pool.query(
      `SELECT r.id, r.event_id, r.status, r.dance_teacher, r.music_teacher,
              e.event_name, e.event_code, e.event_kind, c.name AS category_name
       FROM registrations r
       JOIN events e ON e.id = r.event_id
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE r.participant_id = $1 ORDER BY r.registered_at`,
      [rows[0].id],
    );
    res.json({ found: true, owned: true, participant: { ...rows[0], registrations: regs } });
  } catch (err) { next(err); }
});

// ── POST /api/register/participant/claim ─────────────────────────────────────
// A parent registers a child who was entered by someone else (e.g. a dance
// teacher who added them to a team). Allowed only when the child has no
// individual registrations yet AND the parent proves the date of birth. On
// success the parent takes ownership of the participant record so they can add
// individual events. The team entry is untouched.
router.post('/participant/claim', authenticate, async (req, res, next) => {
  try {
    const { cpr_number, dob } = req.body || {};
    if (!cpr_number || !dob) return res.status(400).json({ error: 'CPR number and date of birth are required.' });
    const cfg = await getActiveYear();
    if (!cfg) return res.status(400).json({ error: 'No active year' });

    const { rows } = await pool.query(
      `SELECT p.*, s.name AS school_name, ag.code AS age_group_code, ag.label AS age_group_label
       FROM participants p
       LEFT JOIN schools s ON s.id = p.school_id
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       WHERE p.cpr_number = $1 AND p.year_id = $2 LIMIT 1`,
      [String(cpr_number).trim(), cfg.id]);
    const p = rows[0];
    if (!p) return res.status(404).json({ error: 'No participant found with this CPR.' });

    if (p.created_by === req.user.id) {
      return res.json({ claimed: true, participant: p });   // already theirs
    }

    const { rows: cnt } = await pool.query(
      `SELECT COUNT(*)::int AS c FROM registrations
       WHERE participant_id = $1 AND status NOT IN ('withdrawn','swapped')`, [p.id]);
    if (cnt[0].c > 0) {
      return res.status(409).json({
        error: 'This child is already registered for individual events under another account. Please contact the KCA office.' });
    }

    const storedDob = p.dob ? new Date(p.dob).toISOString().slice(0, 10) : null;
    const givenDob = String(dob).trim().slice(0, 10);
    if (!storedDob || storedDob !== givenDob) {
      return res.status(403).json({ error: 'The date of birth does not match our records for this CPR.' });
    }

    await pool.query(`UPDATE participants SET created_by = $1, updated_at = NOW() WHERE id = $2`,
      [req.user.id, p.id]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CLAIM_PARTICIPANT', entity: 'participants', entityId: p.id,
      details: { cpr_number: p.cpr_number },
      reason: 'Parent claimed a team-entered child to register individual events' });

    res.json({ claimed: true, participant: { ...p, created_by: req.user.id } });
  } catch (err) { next(err); }
});

// ── GET /api/register/my-participants ─────────────────────────────────────────
// Participants created by this user (via pwa_username) OR registered by them.
router.get('/my-participants', authenticate, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT p.id, p.cpr_number, p.full_name, p.dob, p.gender,
              p.school_id, p.age_group_id, p.guardian_name, p.guardian_phone,
              p.membership_status, p.created_at,
              s.name AS school_name,
              ag.code AS age_group_code, ag.label AS age_group_label,
              (SELECT COUNT(*) FROM registrations r2
               WHERE r2.participant_id = p.id
                 AND r2.status NOT IN ('withdrawn', 'swapped')
              )::int AS active_event_count
       FROM participants p
       LEFT JOIN schools s ON s.id = p.school_id
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       WHERE p.created_by = $1
          OR EXISTS (
            SELECT 1 FROM registrations r
            WHERE r.participant_id = p.id AND r.registered_by = $1
          )
       ORDER BY p.full_name`,
      [req.user.id],
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/register/participant/:id ────────────────────────────────────────
// Returns participant profile + their active registrations.
router.get('/participant/:id', authenticate, async (req, res, next) => {
  try {
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) return res.status(_own.status).json({ error: _own.error });
    const { rows } = await pool.query(
      `SELECT p.*, s.name AS school_name,
              ag.code AS age_group_code, ag.label AS age_group_label
       FROM participants p
       LEFT JOIN schools s ON s.id = p.school_id
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       WHERE p.id = $1`,
      [req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Participant not found' });

    const { rows: regs } = await pool.query(
      `SELECT r.id, r.event_id, r.status, r.dance_teacher, r.music_teacher,
              r.registered_at,
              e.event_name, e.event_code, e.event_kind,
              COALESCE(c.name, cr.name) AS category_name,
              ag.code AS age_group_code
       FROM registrations r
       JOIN events e ON e.id = r.event_id
       LEFT JOIN categories c  ON c.id  = e.category_id
       LEFT JOIN categories cr ON cr.id = r.category_id
       LEFT JOIN age_groups ag ON ag.id = r.age_group_id
       WHERE r.participant_id = $1
       ORDER BY r.registered_at`,
      [req.params.id],
    );

    res.json({ ...rows[0], registrations: regs });
  } catch (err) { next(err); }
});

// ── POST /api/register/participant/:id/scan ──────────────────────────────────
// Stores OCR-extracted CPR fields against a participant record.
router.post('/participant/:id/scan', authenticate, async (req, res, next) => {
  try {
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) return res.status(_own.status).json({ error: _own.error });
    const { cpr_number, full_name, dob, cpr_scan_url } = req.body;
    if (!cpr_number) return res.status(400).json({ error: 'cpr_number (OCR result) is required' });

    const { rows } = await pool.query(
      `UPDATE participants SET
         cpr_number   = COALESCE($1, cpr_number),
         full_name    = COALESCE($2, full_name),
         dob          = COALESCE($3::date, dob),
         cpr_scan_url = COALESCE($4, cpr_scan_url),
         updated_at   = NOW()
       WHERE id = $5 RETURNING *`,
      [cpr_number, full_name || null, dob || null, cpr_scan_url || null, req.params.id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Participant not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/register/membership/refresh ────────────────────────────────────
// Re-verifies the logged-in parent's KCA membership (e.g. after they update
// their subscription). Body may include a new member_no.
router.post('/membership/refresh', authenticate, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT kca_member_no FROM users WHERE id = $1`, [req.user.id]);
    const memberNo = (req.body?.member_no || rows[0]?.kca_member_no || '').trim();
    if (!memberNo) return res.status(400).json({ error: 'No KCA member number on record — provide member_no' });
    const membership = await verifyAndStoreUserMembership(req.user.id, memberNo);
    res.json(membership);
  } catch (err) { next(err); }
});

// ── POST /api/register/membership/verify ─────────────────────────────────────
// Verifies a KCA member number via mem.kcabah.com (§4.3). If participant_id is
// given, the result is stored on the participant and logged for the Admin:
//   active        → membership_status 'active' (member discount applies)
//   invalid       → 'none'
//   API unreachable → 'pending' (Admin verifies manually / via CSV fallback)
router.post('/membership/verify', async (req, res, next) => {
  try {
    const { member_no, member_id, participant_id, cpr_number } = req.body;
    const memberNo = member_no || member_id;
    if (!memberNo) return res.status(400).json({ error: 'member_no is required' });

    const result = await verifyMembership(memberNo, null);
    const status = result.active ? 'active'
      : result.error === 'API_UNAVAILABLE' ? 'pending'
      : 'none';

    if (participant_id) {
      await pool.query(
        `UPDATE participants SET membership_status = $1, updated_at = NOW() WHERE id = $2`,
        [status, participant_id],
      );
      await pool.query(
        `INSERT INTO membership_verifications (participant_id, cpr_number, member_status, raw_response)
         VALUES ($1, $2, $3, $4)`,
        [participant_id, cpr_number || memberNo, status, JSON.stringify(result)],
      );
    }
    res.json({ ...result, membership_status: status });
  } catch (err) { next(err); }
});

// ── POST /api/register/participant/:id/events ────────────────────────────────
// Bulk event selection for a participant. Validates eligibility and cap.
router.post('/participant/:id/events', authenticate, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) { await client.query('ROLLBACK'); return res.status(_own.status).json({ error: _own.error }); }

    const { event_ids } = req.body;
    if (!Array.isArray(event_ids) || event_ids.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'event_ids array is required' });
    }

    // Load participant + year config in one query
    const { rows: pRows } = await client.query(
      `SELECT p.*, yc.id AS year_config_id, yc.max_individual_events, yc.reg_deadline
       FROM participants p
       JOIN year_config yc ON yc.id = p.year_id
       WHERE p.id = $1`,
      [req.params.id],
    );
    const p = pRows[0];
    if (!p) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Participant not found' }); }

    // Deadline check
    if (p.reg_deadline && new Date() > new Date(p.reg_deadline)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Registration deadline has passed' });
    }

    // Current event count (exclude withdrawn/swapped)
    const { rows: cntRows } = await client.query(
      `SELECT COUNT(*) AS cnt FROM registrations
       WHERE participant_id = $1 AND status NOT IN ('withdrawn','swapped')`,
      [req.params.id],
    );
    const currentCount = parseInt(cntRows[0].cnt, 10);
    if (currentCount + event_ids.length > p.max_individual_events) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `Cannot exceed ${p.max_individual_events} individual events. Currently registered: ${currentCount}`,
      });
    }

    // Member rate applies from the PARENT account's verified membership (§4.3)
    const memberActive = await parentMemberActive(client, req.user.id);

    const created = [];
    let grossTotal = 0;
    let netTotal = 0;
    for (const eventId of event_ids) {
      // Validate event is eligible for this participant's age group and not cancelled
      const { rows: evRows } = await client.query(
        `SELECT e.id, e.category_id, e.event_kind, e.fee_amount, e.member_fee_amount, e.gender_split
         FROM events e
         JOIN event_age_groups eag ON eag.event_id = e.id
         WHERE e.id = $1
           AND eag.age_group_id = $2
           AND e.is_cancelled = FALSE
           AND e.event_kind = 'individual'
           AND e.year_id = $3`,
        [eventId, p.age_group_id, p.year_id],
      );
      if (!evRows[0]) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `Event ${eventId} is not available for this participant's age group`,
        });
      }
      if (!genderEligible(evRows[0].gender_split, p.gender)) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: !p.gender
            ? `We don't have ${p.full_name}'s gender on record, which is needed for ` +
              `gender-specific events. Please open "Add participant", enter ${p.full_name}'s ` +
              `CPR and choose Male/Female, then select the events again.`
            : `Event ${eventId} is restricted to ${evRows[0].gender_split} only`,
        });
      }

      // Existing registration for this (participant, event)? A withdrawn row still
      // blocks a fresh INSERT via the partial unique index, so reactivate it
      // instead of inserting a duplicate.
      const { rows: existing } = await client.query(
        `SELECT id, status FROM registrations WHERE participant_id = $1 AND event_id = $2`,
        [req.params.id, eventId],
      );
      if (existing[0] && existing[0].status !== 'withdrawn') continue; // already active

      const netFee = eventFee(evRows[0], memberActive);
      grossTotal = round3(grossTotal + Number(evRows[0].fee_amount || 0));
      netTotal = round3(netTotal + netFee);

      let rows;
      if (existing[0]) {
        ({ rows } = await client.query(
          `UPDATE registrations SET status = 'registered', fee_amount = $1, age_group_id = $2,
             category_id = $3, registered_by = $4, updated_at = NOW()
           WHERE id = $5 RETURNING *`,
          [netFee, p.age_group_id, evRows[0].category_id, req.user.id, existing[0].id]));
      } else {
        ({ rows } = await client.query(
          `INSERT INTO registrations
             (year_id, participant_id, event_id, age_group_id, category_id,
              fee_amount, status, registered_by, registered_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'registered',$7,NOW(),NOW())
           RETURNING *`,
          [p.year_id, req.params.id, eventId, p.age_group_id,
           evRows[0].category_id, netFee, req.user.id]));
      }
      created.push(rows[0]);
    }

    await client.query('COMMIT');
    res.status(201).json({
      created,
      fees: {
        gross: grossTotal,
        member_rate_applied: memberActive,
        discount: round3(grossTotal - netTotal),
        total_due: netTotal,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    next(err);
  } finally { client.release(); }
});

// ── PUT /api/register/participant/:id/events ─────────────────────────────────
// Add or withdraw individual events after initial registration.
router.put('/participant/:id/events', authenticate, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) { await client.query('ROLLBACK'); return res.status(_own.status).json({ error: _own.error }); }
    const { add_event_ids = [], remove_event_ids = [], removal_reason } = req.body;

    // Removals require a mandatory reason (§5.3)
    if (remove_event_ids.length > 0 && !removal_reason?.trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'removal_reason is required when removing events' });
    }

    const { rows: pRows } = await client.query(
      `SELECT p.*, yc.max_individual_events, yc.reg_deadline
       FROM participants p
       JOIN year_config yc ON yc.id = p.year_id
       WHERE p.id = $1`,
      [req.params.id],
    );
    const p = pRows[0];
    if (!p) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Participant not found' }); }

    if (p.reg_deadline && new Date() > new Date(p.reg_deadline)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Registration deadline has passed' });
    }

    const memberActive = await parentMemberActive(client, req.user.id);
    const added = [];
    let additionalDue = 0;

    // Withdraw events FIRST so the max-events check reflects the final
    // selection (removing 2 and adding 1 from a full 12 must succeed).
    // Each withdrawal creates a pending refund request that the Admin
    // confirms (amount/method) for the Refunds Report (§4.10, §5.3).
    const withdrawn = [];
    let refundDue = 0;
    for (const eventId of remove_event_ids) {
      const { rows } = await client.query(
        `UPDATE registrations r SET status = 'withdrawn', updated_at = NOW()
         FROM events e
         WHERE r.participant_id = $1 AND r.event_id = $2 AND r.status = 'registered'
           AND e.id = r.event_id
         RETURNING r.*, e.event_code, e.event_name`,
        [req.params.id, eventId],
      );
      for (const reg of rows) {
        refundDue = round3(refundDue + Number(reg.fee_amount || 0));
        await client.query(
          `INSERT INTO refunds
             (year_id, participant_id, registration_id, events_withdrawn, reason,
              original_amount, refund_amount, status, requested_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8)`,
          [p.year_id, req.params.id, reg.id,
           `${reg.event_code} — ${reg.event_name}`, removal_reason.trim(),
           reg.fee_amount || 0, reg.fee_amount || 0, req.user.id],
        );
      }
      withdrawn.push(...rows);
    }

    // Add events (cap check now runs against the post-withdrawal count)
    if (add_event_ids.length > 0) {
      const { rows: cntRows } = await client.query(
        `SELECT COUNT(*) AS cnt FROM registrations
         WHERE participant_id = $1 AND status NOT IN ('withdrawn','swapped')`,
        [req.params.id],
      );
      const currentCount = parseInt(cntRows[0].cnt, 10);
      if (currentCount + add_event_ids.length > p.max_individual_events) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `${p.full_name} can select at most ${p.max_individual_events} events ` +
                 `(currently ${currentCount} after removals, trying to add ${add_event_ids.length})`,
        });
      }

      for (const eventId of add_event_ids) {
        const { rows: evRows } = await client.query(
          `SELECT e.id, e.category_id, e.fee_amount, e.member_fee_amount, e.gender_split FROM events e
           JOIN event_age_groups eag ON eag.event_id = e.id
           WHERE e.id = $1 AND eag.age_group_id = $2 AND e.is_cancelled = FALSE
             AND e.event_kind = 'individual'`,
          [eventId, p.age_group_id],
        );
        if (!evRows[0]) continue; // silently skip ineligible — caller should validate first
        if (!genderEligible(evRows[0].gender_split, p.gender)) {
          // A child created via team-sheet entry has no gender on record, so a
          // gender-specific event cannot be evaluated and would otherwise be
          // dropped silently (the save appears to do nothing). Surface a clear,
          // actionable message instead of failing quietly.
          if (!p.gender) {
            await client.query('ROLLBACK');
            return res.status(400).json({
              error: `We don't have ${p.full_name}'s gender on record, which is needed ` +
                     `for gender-specific events. Please open "Add participant", enter ` +
                     `${p.full_name}'s CPR and choose Male/Female, then select the events again.`,
            });
          }
          continue; // known gender, event restricted to the other — skip as before
        }

        const { rows: existing } = await client.query(
          `SELECT id, status FROM registrations WHERE participant_id = $1 AND event_id = $2`,
          [req.params.id, eventId],
        );
        if (existing[0] && existing[0].status !== 'withdrawn') continue; // already active

        const netFee = eventFee(evRows[0], memberActive);
        additionalDue = round3(additionalDue + netFee);

        let rows;
        if (existing[0]) {
          // Reactivate a previously-withdrawn registration (avoids a duplicate-key
          // failure against the partial unique index on participant_id, event_id).
          ({ rows } = await client.query(
            `UPDATE registrations SET status = 'registered', fee_amount = $1, age_group_id = $2,
               category_id = $3, registered_by = $4, updated_at = NOW()
             WHERE id = $5 RETURNING *`,
            [netFee, p.age_group_id, evRows[0].category_id, req.user.id, existing[0].id]));
        } else {
          ({ rows } = await client.query(
            `INSERT INTO registrations
               (year_id, participant_id, event_id, age_group_id, category_id,
                fee_amount, status, registered_by, registered_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,'registered',$7,NOW(),NOW())
             RETURNING *`,
            [p.year_id, req.params.id, eventId, p.age_group_id,
             evRows[0].category_id, netFee, req.user.id]));
        }
        added.push(rows[0]);
      }
    }

    await client.query('COMMIT');

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UPDATE_REGISTRATIONS', entity: 'participants', entityId: req.params.id,
      details: { added: added.map(r => r.event_id), withdrawn: withdrawn.map(r => r.event_id),
                 removal_reason: removal_reason || null, additional_due: additionalDue, refund_due: refundDue } });

    res.json({ added, withdrawn, fees: { additional_due: additionalDue, refund_due: refundDue } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    next(err);
  } finally { client.release(); }
});

// ── PUT /api/register/participant/:id/teacher ─────────────────────────────────
// Updates dance_teacher or music_teacher on a registration (until deadline).
// teacher_type: 'dance' | 'music'
// teacher_name: free text, or 'NOT_APPLICABLE' (excluded from teacher awards)
// teacher_type 'dance' applies to Natya (dance) events; 'music' to Sangeet
// (song/music) events. apply_to_all=true copies the name to every one of the
// participant's active events in that category in one call.
router.put('/participant/:id/teacher', authenticate, async (req, res, next) => {
  try {
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) return res.status(_own.status).json({ error: _own.error });
    const { event_id, teacher_type, teacher_name, apply_to_all } = req.body;
    if (!teacher_type || !teacher_name || (!event_id && !apply_to_all))
      return res.status(400).json({ error: 'teacher_type, teacher_name and event_id (or apply_to_all) are required' });
    if (!['dance', 'music'].includes(teacher_type))
      return res.status(400).json({ error: "teacher_type must be 'dance' or 'music'" });

    // Teacher names are editable at any time: they only feed the Best Dance/Music
    // Teacher awards, and organisers want parents to add/correct them even after the
    // registration deadlines. (No deadline block here.)

    const column = teacher_type === 'dance' ? 'dance_teacher' : 'music_teacher';
    const catPattern = teacher_type === 'dance' ? '(natya|dance)' : '(sangeet|music|song)';

    if (apply_to_all) {
      const { rows } = await pool.query(
        `UPDATE registrations r
         SET ${column} = $1, updated_at = NOW()
         FROM events e LEFT JOIN categories c ON c.id = e.category_id
         WHERE r.event_id = e.id
           AND r.participant_id = $2
           AND r.status != 'withdrawn'
           AND (c.name ~* $3 OR c.code ~* $3)
         RETURNING r.event_id`,
        [teacher_name, req.params.id, catPattern],
      );
      return res.json({ updated: rows.length, event_ids: rows.map((r) => r.event_id) });
    }

    const { rows } = await pool.query(
      `UPDATE registrations
       SET ${column} = $1, updated_at = NOW()
       WHERE participant_id = $2 AND event_id = $3 AND status != 'withdrawn'
       RETURNING *`,
      [teacher_name, req.params.id, event_id],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Registration not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── GET /api/register/participant/:id/fees ───────────────────────────────────
// Live fee summary (§5.2): per-event fees, discount, payments, balance due.
router.get('/participant/:id/fees', authenticate, async (req, res, next) => {
  try {
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) return res.status(_own.status).json({ error: _own.error });
    const { rows: items } = await pool.query(
      `SELECT r.id AS registration_id, r.event_id, r.fee_amount, r.status,
              e.event_code, e.event_name
       FROM registrations r
       JOIN events e ON e.id = r.event_id
       WHERE r.participant_id = $1 AND r.status NOT IN ('withdrawn','swapped')
       ORDER BY e.event_code`,
      [req.params.id],
    );
    const { rows: pays } = await pool.query(
      `SELECT id, amount, method, status, reference, created_at, confirmed_at
       FROM payments WHERE participant_id = $1 ORDER BY created_at`,
      [req.params.id],
    );
    const { rows: refs } = await pool.query(
      `SELECT id, refund_amount, status, reason, created_at
       FROM refunds WHERE participant_id = $1 ORDER BY created_at`,
      [req.params.id],
    );

    const feesTotal = round3(items.reduce((s, r) => s + Number(r.fee_amount || 0), 0));
    const paidConfirmed = round3(pays.filter(x => x.status === 'confirmed')
      .reduce((s, x) => s + Number(x.amount), 0));
    const paidPending = round3(pays.filter(x => x.status === 'pending')
      .reduce((s, x) => s + Number(x.amount), 0));

    // Membership alert (§4.3): parent has a member number but rates don't apply
    const { rows: uRows } = await pool.query(
      `SELECT kca_member_no, membership_status FROM users WHERE id = $1`, [req.user.id]);
    const u = uRows[0] || {};
    const { rows: cfgR } = await pool.query(
      `SELECT member_subscription_upto FROM year_config WHERE is_active = TRUE LIMIT 1`);
    const upto = cfgR[0]?.member_subscription_upto;
    let membership_note = null;
    if (u.kca_member_no && u.membership_status !== 'active') {
      membership_note =
        u.membership_status === 'lapsed'
          ? `Your KCA subscription is not paid up${upto ? ` to ${upto}` : ''} — full event fees apply. ` +
            'Update your subscription and tap "Re-check membership" to avail KCA member rates.'
          : u.membership_status === 'pending'
            ? 'Your KCA membership is awaiting verification — full fees apply until confirmed.'
            : 'Your KCA member number was not recognised — full event fees apply.';
    }

    res.json({
      items,
      payments: pays,
      refunds: refs,
      membership: { status: u.membership_status || 'none', member_no: u.kca_member_no || null, note: membership_note },
      summary: {
        fees_total: feesTotal,
        paid_confirmed: paidConfirmed,
        paid_pending: paidPending,
        balance_due: round3(feesTotal - paidConfirmed),
      },
    });
  } catch (err) { next(err); }
});

// ── POST /api/register/participant/:id/payment ───────────────────────────────
// Parent submits a payment (§5.4): cash (provisional, confirmed at KCA office),
// benefitpay or bank_transfer (with proof screenshot + reference).
router.post('/participant/:id/payment', authenticate, async (req, res, next) => {
  try {
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) return res.status(_own.status).json({ error: _own.error });
    const { amount, method, reference, proof_url, notes } = req.body;
    if (!amount || Number(amount) <= 0)
      return res.status(400).json({ error: 'A positive amount is required' });
    if (!['cash', 'benefitpay', 'bank_transfer'].includes(method))
      return res.status(400).json({ error: "method must be 'cash', 'benefitpay' or 'bank_transfer'" });
    if (method !== 'cash' && !proof_url)
      return res.status(400).json({ error: 'proof_url (payment screenshot) is required for BenefitPay / bank transfer' });

    const { rows: pRows } = await pool.query(
      `SELECT p.id, p.year_id, p.full_name, p.guardian_phone, u.whatsapp_number_2
       FROM participants p LEFT JOIN users u ON u.id = p.created_by WHERE p.id = $1`,
      [req.params.id],
    );
    const p = pRows[0];
    if (!p) return res.status(404).json({ error: 'Participant not found' });

    const { rows } = await pool.query(
      `INSERT INTO payments
         (year_id, parent_user_id, participant_id, amount, method, status,
          reference, proof_url, notes)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8)
       RETURNING *`,
      [p.year_id, req.user.id, p.id, amount, method,
       reference || null, proof_url || null, notes || null],
    );

    // Confirmation WhatsApp on submission (§5.4) — fire and forget
    if (p.guardian_phone || p.whatsapp_number_2) {
      sendWhatsAppMany([p.guardian_phone, p.whatsapp_number_2],
        `KCA ITS: Your payment of BHD ${Number(amount).toFixed(3)} for ${p.full_name} ` +
        `(${method.replace('_', ' ')}) has been received and is pending confirmation.`,
      ).catch(() => null);
    }

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'SUBMIT_PAYMENT', entity: 'payments', entityId: rows[0].id,
      details: { participant_id: p.id, amount, method } });

    // No email here — the single confirmation email is sent only when the parent
    // completes the registration (POST /participant/:id/confirm).
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

// ── Team helpers ──────────────────────────────────────────────────────────────

/**
 * Finds or creates a participant from team-sheet details (name, DOB, CPR,
 * school). CPR-DOB prefix is validated; the CPR scan is not required here
 * (team sheet entry), the Admin verifies documents at attendance (§6.9).
 */
async function findOrCreateMember(client, yearId, m, createdByUserId) {
  const cprErr = cprDobMismatch(m.cpr_number, m.dob);
  if (cprErr) throw Object.assign(new Error(`${m.full_name || m.cpr_number}: ${cprErr}`), { status: 400 });
  const { rows: found } = await client.query(
    `SELECT id, dob FROM participants WHERE cpr_number = $1 AND year_id = $2`,
    [String(m.cpr_number).trim(), yearId]);
  if (found[0]) {
    // Backfill gender/school on an existing record that lacks them (e.g. a child
    // first created via an older team entry), so later individual registration
    // isn't blocked by a missing gender.
    await client.query(
      `UPDATE participants
         SET gender = COALESCE(gender, $1), school_id = COALESCE(school_id, $2), updated_at = NOW()
       WHERE id = $3`,
      [(m.gender === 'M' || m.gender === 'F') ? m.gender : null, m.school_id || null, found[0].id]);
    return found[0].id;
  }
  const ageGroupId = await resolveAgeGroup(m.dob, yearId);
  const { rows } = await client.query(
    `INSERT INTO participants
       (year_id, cpr_number, full_name, dob, gender, school_id, age_group_id, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW()) RETURNING id`,
    [yearId, String(m.cpr_number).trim(), m.full_name, m.dob, m.gender || null,
     m.school_id || null, ageGroupId, createdByUserId]);
  return rows[0].id;
}

/** Validates and adds one member to a team. Throws {status,message} on error. */
async function addMemberToTeam(client, team, member, userId) {
  // DOB must fall in the event's eligible age-group ranges (Junior/Senior/Common)
  const elig = await dobEligibleForEvent(client, team.event_id, member.dob);
  if (!elig.ok) {
    const iso = (d) => new Date(d).toISOString().slice(0, 10);
    const ranges = elig.ranges.map((r) =>
      `${r.label || r.code}: born ${iso(r.dob_from)} to ${iso(r.dob_to)}`).join(' · ');
    throw Object.assign(new Error(
      `${member.full_name || member.cpr_number}: date of birth ${member.dob} is outside ` +
      `the eligible range for this event (${ranges})`), { status: 400 });
  }
  const pid = await findOrCreateMember(client, team.year_id, member, userId);
  const { rows: dup } = await client.query(
    `SELECT 1 FROM team_members WHERE team_id = $1 AND participant_id = $2`, [team.id, pid]);
  if (dup[0]) return { participant_id: pid, duplicate: true };
  await client.query(
    `INSERT INTO team_members (team_id, participant_id) VALUES ($1, $2)`, [team.id, pid]);
  return { participant_id: pid, duplicate: false };
}

/** Loads a team with its member list; checks the caller owns it (or is staff). */
async function loadOwnTeam(db, teamId, user) {
  const { rows } = await db.query(
    `SELECT t.*, e.event_name, e.event_code, e.min_participants_per_team,
            e.max_participants_per_team, yc.team_size_min, yc.team_size_max,
            yc.team_reg_deadline, yc.team_member_deadline
     FROM teams t
     JOIN events e ON e.id = t.event_id
     JOIN year_config yc ON yc.id = t.year_id
     WHERE t.id = $1`, [teamId]);
  const team = rows[0];
  if (!team) throw Object.assign(new Error('Team not found'), { status: 404 });
  const staff = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman'].includes(user.role);
  if (!staff && team.created_by !== user.id)
    throw Object.assign(new Error('This team belongs to another account'), { status: 403 });
  return team;
}

// ── POST /api/register/team ───────────────────────────────────────────────────
// Registers a team: event + team name + at least ONE member (the leader).
// Members are given as details {full_name, dob, cpr_number, school_id, gender}
// and validated against the event's age-group DOB ranges. Remaining members
// can be added later via POST /team/:id/members, until team_reg_deadline.
router.post('/team', authenticate, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { event_id, team_name, school_id, members = [], participant_ids = [],
            captain_phone, teacher_name } = req.body;
    if (!event_id || !team_name?.trim() || (members.length === 0 && participant_ids.length === 0)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'event_id, team_name and at least one member (the Team Captain) are required' });
    }
    if (captain_phone && !isBahrainPhone(captain_phone)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: "Captain's contact number must be a valid Bahrain number (8 digits)." });
    }

    const cfg = await getActiveYear(client);
    if (!cfg) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'No active year' }); }
    if (cfg.team_reg_deadline && new Date() > new Date(cfg.team_reg_deadline)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Team registration deadline has passed' });
    }

    const { rows: evRows } = await client.query(
      `SELECT e.id, e.event_name, e.category_id, e.event_kind, e.fee_amount, e.member_fee_amount,
              e.min_participants_per_team, e.max_participants_per_team,
              yc.team_size_min, yc.team_size_max, c.name AS category_name
       FROM events e JOIN year_config yc ON yc.id = e.year_id
       LEFT JOIN categories c ON c.id = e.category_id
       WHERE e.id = $1 AND e.event_kind = 'team' AND e.is_cancelled = FALSE`,
      [event_id],
    );
    if (!evRows[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Event not found or is not a team event' });
    }
    const ev = evRows[0];
    const sizeMax = ev.max_participants_per_team ?? ev.team_size_max ?? 10;
    const totalMembers = members.length + participant_ids.length;
    if (totalMembers > sizeMax) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `A team may have at most ${sizeMax} members` });
    }

    // Per-team fee: member rate only if the registering parent is an active member
    const memberActive = await parentMemberActive(client, req.user.id);
    const teamFee = eventFee(ev, memberActive);

    const { rows: teamRows } = await client.query(
      `INSERT INTO teams (year_id, event_id, team_name, school_id, fee_amount, captain_phone, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NOW()) RETURNING *`,
      [cfg.id, event_id, team_name.trim(), school_id || null, teamFee, captain_phone || null, req.user.id],
    );
    const team = { ...teamRows[0] };

    // Add members (details) with DOB-vs-event validation; member 1 = captain
    const memberResults = [];
    let firstAgeGroupId = null;
    for (const [idx, m] of members.entries()) {
      const label = `Member ${idx + 1}${m.full_name ? ` (${String(m.full_name).trim()})` : ''}`;
      const fieldErr = memberFieldError(m, label);
      if (fieldErr) { await client.query('ROLLBACK'); return res.status(400).json({ error: fieldErr }); }
      const cprErr = cprDobMismatch(m.cpr_number, m.dob);
      if (cprErr) { await client.query('ROLLBACK'); return res.status(400).json({ error: `${label}: ${cprErr}` }); }
      const elig = await dobEligibleForEvent(client, event_id, m.dob);
      if (!firstAgeGroupId && elig.ok) firstAgeGroupId = elig.age_group_id;
      const r = await addMemberToTeam(client, { ...team, year_id: cfg.id, event_id }, m, req.user.id);
      if (idx === 0 && !r.duplicate) {
        await client.query(
          `UPDATE team_members SET is_captain = TRUE WHERE team_id = $1 AND participant_id = $2`,
          [team.id, r.participant_id]);
      }
      memberResults.push(r);
    }
    for (const pid of participant_ids) {
      const { rows: pr } = await client.query(`SELECT id, full_name, dob, cpr_number FROM participants WHERE id = $1`, [pid]);
      if (!pr[0]) { await client.query('ROLLBACK'); return res.status(400).json({ error: `Participant ${pid} not found` }); }
      const r = await addMemberToTeam(client, { ...team, year_id: cfg.id, event_id }, pr[0], req.user.id);
      memberResults.push(r);
    }

    // ONE team-level registration row (schema CHECK: participant XOR team).
    // Team events are a single contest per event (all Juniors judged together,
    // all Seniors together), so every team is bucketed under the event's BASE
    // age group regardless of individual members' groups. This keeps judging
    // pooled per team event. (Members keep their own real age groups.)
    void firstAgeGroupId; // (kept above for member validation; not used for bucketing)
    const regAgeGroupId = (await client.query(
      `SELECT ag.id FROM event_age_groups eag JOIN age_groups ag ON ag.id = eag.age_group_id
       WHERE eag.event_id = $1 ORDER BY ag.sort_order LIMIT 1`, [event_id])).rows[0]?.id;
    if (!regAgeGroupId) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This team event has no eligible age groups configured' });
    }
    // Teacher name (dance/song team events): stored on the team's registration row,
    // collected solely for the Best Teacher awards. Team events sit in a generic
    // 'Team Event' category, so classify by the event name (…Song / Nadanpattu ->
    // music; dance / Tableau / Mime -> dance); individual categories still match by
    // category name.
    const catName = ev.category_name || '';
    const evName = ev.event_name || '';
    const isMusicEvt = /sangeet|music|song/i.test(catName) || /song|pattu/i.test(evName);
    const isDanceEvt = /natya|dance/i.test(catName) || /dance|tableau|mime/i.test(evName);
    const teacherKind = isMusicEvt ? 'music' : isDanceEvt ? 'dance' : null;
    const tName = teacher_name?.trim() ? teacher_name.trim() : null;
    const danceTeacher = teacherKind === 'dance' ? tName : null;
    const musicTeacher = teacherKind === 'music' ? tName : null;
    await client.query(
      `INSERT INTO registrations
         (year_id, team_id, event_id, age_group_id, category_id,
          dance_teacher, music_teacher, status, registered_by, registered_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'registered',$8,NOW(),NOW())`,
      [cfg.id, team.id, event_id, regAgeGroupId, ev.category_id,
       danceTeacher, musicTeacher, req.user.id],
    );

    await client.query('COMMIT');

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CREATE_TEAM', entity: 'teams', entityId: team.id,
      details: { team_name, event_id, members: memberResults.length, fee: teamFee } });

    const sizeMin = ev.min_participants_per_team ?? ev.team_size_min ?? 5;
    res.status(201).json({
      ...team,
      members_count: memberResults.length,
      size_min: sizeMin,
      size_max: sizeMax,
      note: memberResults.length < sizeMin
        ? `Team registered with ${memberResults.length} member(s). Add the remaining members ` +
          `(minimum ${sizeMin}) before the team registration deadline.`
        : 'Team registered.',
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  } finally { client.release(); }
});

// ── GET /api/register/my-teams ────────────────────────────────────────────────
router.get('/my-teams', authenticate, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT t.*, e.event_name, e.event_code,
              COALESCE(e.min_participants_per_team, yc.team_size_min) AS size_min,
              COALESCE(e.max_participants_per_team, yc.team_size_max) AS size_max,
              (SELECT COUNT(*)::int FROM team_members tm WHERE tm.team_id = t.id) AS members_count,
              COALESCE((SELECT SUM(amount) FROM payments pay
                        WHERE pay.team_id = t.id AND pay.status = 'confirmed'), 0) AS paid_confirmed,
              COALESCE((SELECT SUM(amount) FROM payments pay
                        WHERE pay.team_id = t.id AND pay.status = 'pending'), 0) AS paid_pending
       FROM teams t
       JOIN events e ON e.id = t.event_id
       JOIN year_config yc ON yc.id = t.year_id
       WHERE t.created_by = $1
       ORDER BY t.created_at DESC`,
      [req.user.id]);
    res.json(rows);
  } catch (err) { next(err); }
});

// ── GET /api/register/team/:id ────────────────────────────────────────────────
router.get('/team/:id', authenticate, async (req, res, next) => {
  try {
    const team = await loadOwnTeam(pool, req.params.id, req.user);
    const { rows: members } = await pool.query(
      `SELECT tm.id AS member_id, tm.is_captain, p.id AS participant_id, p.full_name, p.dob,
              p.cpr_number, p.gender, p.school_id, s.name AS school_name
       FROM team_members tm
       JOIN participants p ON p.id = tm.participant_id
       LEFT JOIN schools s ON s.id = p.school_id
       WHERE tm.team_id = $1 ORDER BY tm.created_at`,
      [req.params.id]);
    const { rows: documents } = await pool.query(
      `SELECT id, url, original_name, uploaded_at FROM team_documents
       WHERE team_id = $1 ORDER BY uploaded_at`, [req.params.id]);
    res.json({ ...team, members, documents });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ── POST /api/register/team/:id/members ──────────────────────────────────────
// Adds members to an existing team (until team_reg_deadline, up to the max).
router.post('/team/:id/members', authenticate, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const team = await loadOwnTeam(client, req.params.id, req.user);

    // Members can be added until the (later) team member deadline, falling back
    // to the team registration deadline when a separate one isn't configured.
    const memberDeadline = team.team_member_deadline || team.team_reg_deadline;
    if (memberDeadline && new Date() > new Date(memberDeadline)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'The deadline to add team members has passed' });
    }

    const { members = [] } = req.body;
    if (!members.length) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'members array is required' }); }

    const { rows: cnt } = await client.query(
      `SELECT COUNT(*)::int AS n FROM team_members WHERE team_id = $1`, [team.id]);
    const sizeMax = team.max_participants_per_team ?? team.team_size_max ?? 10;
    if (cnt[0].n + members.length > sizeMax) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `A team may have at most ${sizeMax} members (currently ${cnt[0].n})` });
    }

    const added = [];
    for (const [i, m] of members.entries()) {
      const label = `Member ${cnt[0].n + i + 1}${m.full_name ? ` (${String(m.full_name).trim()})` : ''}`;
      const fieldErr = memberFieldError(m, label);
      if (fieldErr) { await client.query('ROLLBACK'); return res.status(400).json({ error: fieldErr }); }
      const cprErr = cprDobMismatch(m.cpr_number, m.dob);
      if (cprErr) { await client.query('ROLLBACK'); return res.status(400).json({ error: `${label}: ${cprErr}` }); }
      added.push(await addMemberToTeam(client, team, m, req.user.id));
    }
    await client.query('COMMIT');

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'ADD_TEAM_MEMBERS', entity: 'teams', entityId: team.id,
      details: { added: added.length } });

    const sizeMin = team.min_participants_per_team ?? team.team_size_min ?? 5;
    const total = cnt[0].n + added.filter((a) => !a.duplicate).length;
    res.json({
      added: added.length,
      members_count: total,
      note: total < sizeMin
        ? `${total} member(s) so far — minimum ${sizeMin} required before the event.`
        : null,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  } finally { client.release(); }
});

// ── PATCH /api/register/team/:id/members/:memberId ───────────────────────────
// Edit one team member's details (the owner fixes a mistake), until the member
// deadline. Updates the underlying participant record. Does NOT touch any event
// registration or result.
router.patch('/team/:id/members/:memberId', authenticate, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const team = await loadOwnTeam(client, req.params.id, req.user);
    const memberDeadline = team.team_member_deadline || team.team_reg_deadline;
    if (memberDeadline && new Date() > new Date(memberDeadline)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'The deadline to edit team members has passed' });
    }
    const { rows: mem } = await client.query(
      `SELECT tm.id, tm.participant_id FROM team_members tm WHERE tm.id = $1 AND tm.team_id = $2`,
      [req.params.memberId, team.id]);
    if (!mem[0]) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Team member not found' }); }

    const m = req.body || {};
    if (!m.full_name || !m.dob || !m.cpr_number || !m.school_id || !['M', 'F'].includes(m.gender)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Each member needs full name, CPR, date of birth, gender (M/F) and school.' });
    }
    const cprErr = cprDobMismatch(m.cpr_number, m.dob);
    if (cprErr) { await client.query('ROLLBACK'); return res.status(400).json({ error: cprErr }); }
    // DOB must stay eligible for this team event's age groups.
    const elig = await dobEligibleForEvent(client, team.event_id, m.dob);
    if (!elig.ok) {
      const iso = (d) => new Date(d).toISOString().slice(0, 10);
      const ranges = elig.ranges.map((r) => `${r.label || r.code}: born ${iso(r.dob_from)} to ${iso(r.dob_to)}`).join(' · ');
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Date of birth ${m.dob} is outside the eligible range for this event (${ranges})` });
    }
    const ageGroupId = await resolveAgeGroup(m.dob, team.year_id);
    try {
      await client.query(
        `UPDATE participants SET full_name = $1, dob = $2, cpr_number = $3, gender = $4,
           school_id = $5, age_group_id = $6, updated_at = NOW() WHERE id = $7`,
        [m.full_name.trim(), m.dob, String(m.cpr_number).trim(), m.gender, m.school_id, ageGroupId, mem[0].participant_id]);
    } catch (e) {
      await client.query('ROLLBACK');
      if (e && e.code === '23505') return res.status(409).json({ error: 'Another participant this year already has that CPR number.' });
      throw e;
    }
    // Details changed → the CPR tick must be re-checked by the office.
    await client.query(`UPDATE team_members SET cpr_verified = FALSE, cpr_verified_at = NULL, cpr_verified_by = NULL WHERE id = $1`, [mem[0].id]);
    await client.query('COMMIT');
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'EDIT_TEAM_MEMBER', entity: 'team_members', entityId: mem[0].id,
      details: { team_id: team.id, participant_id: mem[0].participant_id } });
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  } finally { client.release(); }
});

// ── DELETE /api/register/team/:id/members/:memberId ──────────────────────────
// Remove a member from the team (the owner fixes a mistake), until the member
// deadline. Unlinks from the team only — the participant record is kept (it may
// be used by individual events). Keeps at least one member.
router.delete('/team/:id/members/:memberId', authenticate, async (req, res, next) => {
  try {
    const team = await loadOwnTeam(pool, req.params.id, req.user);
    const memberDeadline = team.team_member_deadline || team.team_reg_deadline;
    if (memberDeadline && new Date() > new Date(memberDeadline))
      return res.status(403).json({ error: 'The deadline to change team members has passed' });

    const { rows: cnt } = await pool.query(`SELECT COUNT(*)::int AS n FROM team_members WHERE team_id = $1`, [team.id]);
    if (cnt[0].n <= 1) return res.status(400).json({ error: 'A team must have at least one member. Edit this member instead of removing the last one.' });

    const { rows } = await pool.query(
      `DELETE FROM team_members WHERE id = $1 AND team_id = $2 RETURNING participant_id, is_captain`,
      [req.params.memberId, team.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Team member not found' });

    // If the captain was removed, promote the earliest remaining member.
    if (rows[0].is_captain) {
      await pool.query(
        `UPDATE team_members SET is_captain = TRUE
          WHERE id = (SELECT id FROM team_members WHERE team_id = $1 ORDER BY created_at LIMIT 1)`,
        [team.id]);
    }
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'REMOVE_TEAM_MEMBER', entity: 'team_members', entityId: req.params.memberId,
      details: { team_id: team.id, participant_id: rows[0].participant_id } });
    res.json({ ok: true });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ── POST /api/register/team/:id/payment ──────────────────────────────────────
// Per-team fee payment (§4.1). Same methods as individual payments.
router.post('/team/:id/payment', authenticate, async (req, res, next) => {
  try {
    const team = await loadOwnTeam(pool, req.params.id, req.user);
    const { amount, method, reference, proof_url, notes } = req.body;
    if (!amount || Number(amount) <= 0)
      return res.status(400).json({ error: 'A positive amount is required' });
    if (!['cash', 'benefitpay', 'bank_transfer'].includes(method))
      return res.status(400).json({ error: "method must be 'cash', 'benefitpay' or 'bank_transfer'" });
    if (method !== 'cash' && !proof_url)
      return res.status(400).json({ error: 'proof_url (payment screenshot) is required for BenefitPay / bank transfer' });

    const { rows } = await pool.query(
      `INSERT INTO payments
         (year_id, parent_user_id, team_id, amount, method, status, reference, proof_url, notes)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8) RETURNING *`,
      [team.year_id, req.user.id, team.id, amount, method,
       reference || null, proof_url || null, notes || null]);

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'SUBMIT_TEAM_PAYMENT', entity: 'payments', entityId: rows[0].id,
      details: { team_id: team.id, amount, method } });
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ── Team CPR documents ────────────────────────────────────────────────────────
// POST /api/register/team/:id/documents — upload a CPR scan (image or PDF;
// one file may contain several members). GET lists them; both owner-only.
router.post('/team/:id/documents', authenticate, docUpload.single('file'), async (req, res, next) => {
  try {
    const team = await loadOwnTeam(pool, req.params.id, req.user);
    if (!req.file)
      return res.status(400).json({ error: 'No file received (image or PDF, max 10 MB)' });
    const url = `/uploads/${req.file.filename}`;
    const { rows } = await pool.query(
      `INSERT INTO team_documents (team_id, url, original_name, uploaded_by)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [team.id, url, req.file.originalname || null, req.user.id]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'UPLOAD_TEAM_DOCUMENT', entity: 'teams', entityId: team.id,
      details: { document_id: rows[0].id, name: req.file.originalname } });
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.get('/team/:id/documents', authenticate, async (req, res, next) => {
  try {
    const team = await loadOwnTeam(pool, req.params.id, req.user);
    const { rows } = await pool.query(
      `SELECT id, url, original_name, uploaded_at FROM team_documents
       WHERE team_id = $1 ORDER BY uploaded_at`, [team.id]);
    res.json(rows);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// ── POST /api/register/participant/:id/confirm ───────────────────────────────
// Final step: parent confirms the registration is complete. Sends the full
// summary email + WhatsApp acknowledgement; returns email_sent for the UI.
router.post('/participant/:id/confirm', authenticate, async (req, res, next) => {
  try {
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) return res.status(_own.status).json({ error: _own.error });
    const { rows: pRows } = await pool.query(
      `SELECT p.id, p.year_id, p.full_name, p.cpr_number, p.dob, p.gender,
              p.guardian_name, p.guardian_phone, p.confirmed_at,
              ag.label AS age_group_label, s.name AS school_name
       FROM participants p
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       LEFT JOIN schools s ON s.id = p.school_id
       WHERE p.id = $1`, [req.params.id]);
    const p = pRows[0];
    if (!p) return res.status(404).json({ error: 'Participant not found' });

    const { rows: items } = await pool.query(
      `SELECT e.event_code, e.event_name, r.fee_amount
       FROM registrations r JOIN events e ON e.id = r.event_id
       WHERE r.participant_id = $1 AND r.status NOT IN ('withdrawn','swapped')
       ORDER BY e.event_code`, [p.id]);
    if (!items.length)
      return res.status(400).json({ error: 'No events selected yet — choose events before confirming' });

    // Already completed earlier: this is a no-op re-confirm (e.g. the parent
    // revisited the flow, updated a photo, or the client re-posted). Do NOT
    // resend the acknowledgement or re-log — otherwise a duplicate
    // "registration received" message goes out long after the real registration.
    if (p.confirmed_at) {
      return res.json({ confirmed: true, events: items.length, email_sent: false, already_confirmed: true });
    }

    const { rows: pays } = await pool.query(
      `SELECT amount, method, status FROM payments WHERE participant_id = $1 ORDER BY created_at`, [p.id]);
    const { rows: yl } = await pool.query(
      `SELECT event_year_label, rules_pdf_url, its_logo_url, website_domain FROM year_config WHERE id = $1`, [p.year_id]);
    const { rows: uRows } = await pool.query(
      `SELECT full_name, email, phone, whatsapp_number, kca_member_no FROM users WHERE id = $1`, [req.user.id]);
    const parent = uRows[0] || {};

    const feesTotal = items.reduce((t, r) => t + Number(r.fee_amount || 0), 0);
    const paidConfirmed = pays.filter((x) => x.status === 'confirmed')
      .reduce((t, x) => t + Number(x.amount), 0);
    // A payment must have been made (submitted or confirmed) before the parent can
    // confirm and receive the acknowledgement. Pending counts (KCA verifies later).
    const paidSubmitted = pays.filter((x) => x.status === 'pending' || x.status === 'confirmed')
      .reduce((t, x) => t + Number(x.amount), 0);
    if (feesTotal > 0 && paidSubmitted + 0.0001 < feesTotal) {
      return res.status(400).json({
        error: `Please make a payment before confirming. Balance due: BD ${(feesTotal - paidSubmitted).toFixed(3)}.`,
      });
    }

    // Mark the registration complete — this is what makes it appear in the
    // admin Registrations list (started-but-unpaid entries stay hidden).
    await pool.query(
      `UPDATE participants SET confirmed_at = COALESCE(confirmed_at, NOW()), updated_at = NOW() WHERE id = $1`,
      [p.id]);

    let email_sent = false;
    if (parent.email) {
      const result = await sendEmail({
        to: parent.email,
        subject: `${yl[0]?.event_year_label || 'KCA ITS'} — Registration confirmed for ${p.full_name}`,
        html: registrationConfirmationHtml({
          yearLabel: yl[0]?.event_year_label,
          rulesUrl: yl[0]?.rules_pdf_url,
          logoUrl: yl[0]?.its_logo_url,
          parent,
          participant: p,
          items, payments: pays,
          summary: { fees_total: feesTotal, paid_confirmed: paidConfirmed, balance_due: feesTotal - paidConfirmed },
        }),
      });
      email_sent = result.sent;
    }
    if (p.guardian_phone) {
      sendWhatsApp(p.guardian_phone,
        `KCA ITS: Registration for ${p.full_name} has been received and saved — ` +
        `${items.length} event(s). Thank you!`).catch(() => null);
    }
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CONFIRM_REGISTRATION', entity: 'participants', entityId: p.id,
      details: { events: items.length, email_sent } });
    res.json({ confirmed: true, events: items.length, email_sent });
  } catch (err) { next(err); }
});

// ── POST /api/register/participant/:id/swap ───────────────────────────────────
// One-time swap: participant whose registration was withdrawn due to event
// cancellation can swap into another eligible event.
// Marks old registration 'swapped', creates a new 'registered' entry.
router.post('/participant/:id/swap', authenticate, async (req, res, next) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const _own = await assertOwnsParticipant(req.params.id, req.user, req);
    if (!_own.ok) { await client.query('ROLLBACK'); return res.status(_own.status).json({ error: _own.error }); }

    const { old_registration_id, new_event_id } = req.body;
    if (!old_registration_id || !new_event_id) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'old_registration_id and new_event_id are required' });
    }

    // Load original registration
    const { rows: regRows } = await client.query(
      `SELECT r.*, p.age_group_id, p.year_id AS p_year_id, e.is_cancelled
       FROM registrations r
       JOIN participants p ON p.id = r.participant_id
       JOIN events e ON e.id = r.event_id
       WHERE r.id = $1 AND r.participant_id = $2`,
      [old_registration_id, req.params.id],
    );
    const reg = regRows[0];
    if (!reg) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Registration not found' }); }

    if (reg.status !== 'withdrawn') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Swap is only available for withdrawn registrations' });
    }
    if (!reg.is_cancelled) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Swap is only available when the original event was cancelled' });
    }

    // Validate new event eligibility
    const { rows: evRows } = await client.query(
      `SELECT e.id, e.category_id FROM events e
       JOIN event_age_groups eag ON eag.event_id = e.id
       WHERE e.id = $1
         AND eag.age_group_id = $2
         AND e.is_cancelled = FALSE`,
      [new_event_id, reg.age_group_id],
    );
    if (!evRows[0]) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'New event is not available for this participant' });
    }

    // Mark old as swapped
    await client.query(
      `UPDATE registrations SET status = 'swapped', updated_at = NOW() WHERE id = $1`,
      [old_registration_id],
    );

    // Create new registration
    const { rows: newReg } = await client.query(
      `INSERT INTO registrations
         (year_id, participant_id, event_id, age_group_id, category_id,
          status, registered_by, registered_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,'registered',$6,NOW(),NOW())
       RETURNING *`,
      [reg.year_id, req.params.id, new_event_id, reg.age_group_id,
       evRows[0].category_id, req.user.id],
    );

    await client.query('COMMIT');

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'SWAP_REGISTRATION', entity: 'registrations',
      entityId: old_registration_id,
      details: { new_registration_id: newReg[0].id, new_event_id } });
    res.json(newReg[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => null);
    next(err);
  } finally { client.release(); }
});

module.exports = router;
