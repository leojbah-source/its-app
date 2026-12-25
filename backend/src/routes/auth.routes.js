// src/routes/auth.routes.js  (mounted at /api/auth)
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const pool = require('../db');
const { createOtp, verifyOtp } = require('../utils/otp');
const { normalizePhone, phoneKey } = require('../utils/phone');
const { sendWhatsApp } = require('../utils/notify');
const { logAudit } = require('../utils/audit');
const { authenticate, requireType } = require('../middleware/auth');
const { portalGate, portalStatus } = require('../middleware/portalGate');

const router = express.Router();

function signToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '12h',
  });
}

// How long a judge's single session holds the login lock before a stale one
// (tablet closed without sign-out) frees itself for a fresh login. Defaults to
// 12h to match the JWT lifetime.
const JUDGE_SESSION_LOCK_HOURS = Number(process.env.JUDGE_SESSION_HOURS) || 12;

// POST /api/auth/login  (email + password -> JWT, for SuperAdmin/Admin/Coordinator/Chairman/Viewer)
router.post('/login', async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'email and password are required' });

    const { rows } = await pool.query(
      `SELECT id, email, password_hash, full_name, role FROM users WHERE email = $1`,
      [email.toLowerCase()]
    );
    const user = rows[0];
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

    // Parent accounts (role 'Viewer') are the external parent portal — lock them
    // out once ITS is closed for the year. Admin/staff roles are never gated.
    if (user.role === 'Viewer') {
      const st = await portalStatus();
      if (st.closed) return res.status(403).json({ error: st.message, closed: true, closed_at: st.closed_at });
    }

    const token = signToken({ id: user.id, role: user.role, type: 'staff', email: user.email });
    await logAudit({ actorId: user.id, actorRole: user.role, action: 'LOGIN', entity: 'users', entityId: user.id });
    res.json({ token, user: { id: user.id, name: user.full_name, email: user.email, role: user.role } });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/change-password  — any signed-in staff user changes their OWN password
router.post('/change-password', authenticate, requireType('staff'), async (req, res, next) => {
  try {
    const { current_password, new_password } = req.body;
    if (!current_password || !new_password)
      return res.status(400).json({ error: 'Current and new password are required.' });
    if (String(new_password).length < 8)
      return res.status(400).json({ error: 'New password must be at least 8 characters.' });

    const { rows } = await pool.query(`SELECT password_hash FROM users WHERE id = $1`, [req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Account not found.' });

    const ok = await bcrypt.compare(current_password, rows[0].password_hash);
    if (!ok) return res.status(401).json({ error: 'Current password is incorrect.' });

    const hash = await bcrypt.hash(new_password, 10);
    await pool.query(`UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [hash, req.user.id]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CHANGE_OWN_PASSWORD', entity: 'users', entityId: req.user.id });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// POST /api/auth/send-otp  (phone -> OTP; Convener/Admin initiates manually for judges - rule #12)
router.post('/send-otp', portalGate(), async (req, res, next) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'phone is required' });
    const key = phoneKey(phone);

    const { rows } = await pool.query(
      `SELECT id, is_blacklisted, phone FROM judges
        WHERE right(regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g'), 8) = $1
           OR right(regexp_replace(COALESCE(whatsapp,''), '[^0-9]', '', 'g'), 8) = $1
        LIMIT 1`, [key]);
    if (!rows[0]) return res.status(404).json({ error: 'No judge profile has this phone number. Check the number saved in the Judges screen matches what the judge types.' });

    const dest = normalizePhone(rows[0].phone) || normalizePhone(phone);
    const code = await createOtp(dest);
    await sendWhatsApp(dest, `Your KCA ITS judge login OTP is ${code}. Valid for ${process.env.OTP_EXPIRY_MINUTES || 10} minutes.`);
    res.json({ message: 'OTP sent', judgeId: rows[0].id, isBlacklisted: rows[0].is_blacklisted });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/verify-otp  (phone + OTP -> JWT for the judge)
router.post('/verify-otp', portalGate(), async (req, res, next) => {
  try {
    const { phone, otp } = req.body;
    if (!phone) return res.status(400).json({ error: 'phone is required' });
    const key = phoneKey(phone);
    const np = normalizePhone(phone);

    // A shared judge login PIN (year_config.judge_login_pin), when set, lets a
    // judge sign in with phone + that PIN instead of a one-time OTP — simpler to
    // run on the day. OTPs still work as a fallback.
    const { rows: cfgp } = await pool.query(
      `SELECT judge_login_pin FROM year_config WHERE is_active = TRUE LIMIT 1`);
    const loginPin = String(cfgp[0]?.judge_login_pin || '').trim();
    const codeGiven = String(otp || '').trim();
    const pinOk = loginPin.length > 0 && codeGiven === loginPin;

    // TESTING: set JUDGE_OTP_BYPASS=true to let judges log in with phone only.
    const bypass = process.env.JUDGE_OTP_BYPASS === 'true';
    if (!bypass && !pinOk) {
      if (!codeGiven) return res.status(400).json({ error: 'Enter the access PIN (or your OTP).' });
      const valid = await verifyOtp(np, codeGiven);
      if (!valid) return res.status(401).json({ error: 'Wrong PIN or expired OTP.' });
    }

    // Match on the last 8 digits of the stored phone OR whatsapp, so formatting
    // differences (+973, spaces, a leading 0, stray characters) never cause a
    // "not found".
    const { rows } = await pool.query(
      `SELECT id, full_name, is_blacklisted, active_session, active_session_at FROM judges
        WHERE right(regexp_replace(COALESCE(phone,''), '[^0-9]', '', 'g'), 8) = $1
           OR right(regexp_replace(COALESCE(whatsapp,''), '[^0-9]', '', 'g'), 8) = $1
        LIMIT 1`, [key]);
    const judge = rows[0];
    if (!judge) return res.status(404).json({ error: 'No judge profile has this phone number. Check the number saved in the Judges screen matches what the judge types (the 8-digit number).' });

    // SINGLE ACTIVE SESSION with auto take-over: a judge may be signed in on ONE
    // screen at a time. Because this login already proved identity (OTP), a fresh
    // login simply TAKES OVER — the previous session id stops matching, so the
    // old screen is signed out on its next request (see judge.routes). This means
    // a judge who hit Back or whose tablet died can just sign in again, with no
    // "already signed in" lockout and no admin reset needed.
    const sid = crypto.randomUUID();
    await pool.query(`UPDATE judges SET active_session = $1, active_session_at = NOW() WHERE id = $2`, [sid, judge.id]);
    const token = signToken({ id: judge.id, judgeId: judge.id, role: 'Judge', type: 'judge', phone: np, sid });
    res.json({ token, judge: { id: judge.id, name: judge.full_name, isBlacklisted: judge.is_blacklisted } });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/pwa-login  ({name_prefix, cpr_suffix} -> JWT) - rule #21
router.post('/pwa-login', portalGate(), async (req, res, next) => {
  try {
    const { name_prefix, cpr_suffix } = req.body;
    if (!name_prefix || !cpr_suffix) {
      return res.status(400).json({ error: 'name_prefix and cpr_suffix are required' });
    }
    const np = String(name_prefix).replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    const cs = String(cpr_suffix).replace(/\D/g, '');
    if (np.length !== 4 || cs.length !== 4) {
      return res.status(400).json({ error: 'Enter the first 4 letters of the name and the last 4 digits of the CPR' });
    }

    // Rule #21: match within the ACTIVE year only. name_prefix = first 4 chars of
    // full_name, cpr_suffix = last 4 digits of cpr_number.
    const { rows } = await pool.query(
      `SELECT p.id, p.full_name, ag.label AS age_group
       FROM participants p
       JOIN year_config y ON y.id = p.year_id AND y.is_active = TRUE
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       WHERE LOWER(LEFT(regexp_replace(p.full_name, '[^A-Za-z0-9]', '', 'g'), 4)) = $1
         AND RIGHT(regexp_replace(p.cpr_number, '[^0-9]', '', 'g'), 4) = $2`,
      [np, cs]
    );
    if (!rows[0]) return res.status(401).json({ error: 'No matching participant found' });
    if (rows.length > 1) {
      // Ambiguous match - require contacting admin rather than guessing identity
      return res.status(409).json({ error: 'Multiple matches found, please contact the KCA ITS desk' });
    }

    const p = rows[0];
    const token = signToken({ participantId: p.id, id: p.id, role: 'PWA', type: 'pwa' });
    res.json({ token, participant: { id: p.id, name: p.full_name, ageGroup: p.age_group } });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
