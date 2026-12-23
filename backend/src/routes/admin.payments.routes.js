// src/routes/admin.payments.routes.js  (mounted at /api/admin)
//
// Payment confirmation and refunds management (Blueprint §4.10, §5.3, §5.4).
//
// DB-verified column names (migration 001_fees_payments_finance.sql):
//   payments: id, year_id, parent_user_id, participant_id, amount,
//             discount_applied, method (enum payment_method), status (enum
//             payment_status: pending|confirmed|rejected), reference,
//             proof_url, notes, confirmed_by, confirmed_at, created_at, updated_at
//   refunds:  id, year_id, participant_id, registration_id, events_withdrawn,
//             reason, original_amount, refund_amount, method,
//             status (pending|confirmed|rejected), refunded_at,
//             requested_by, logged_by, created_at

const express = require('express');
const pool = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { logAudit } = require('../utils/audit');
const { sendWhatsApp, sendWhatsAppMany } = require('../utils/notify');
const { sendEmail } = require('../utils/email');
const multer = require('multer');
const path = require('path');
const { uploadDir } = require('../utils/uploads');

// Disk upload for a payment proof screenshot (image or PDF), when the parent
// switches payment method and sends the proof to the office.
const proofUpload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (req, file, cb) =>
      cb(null, `payproof-${req.params.id || 'x'}-${Date.now()}${path.extname(file.originalname || '.jpg')}`),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    cb(null, /^(image\/(png|jpe?g|webp|heic|heif)|application\/pdf)$/i.test(file.mimetype)),
});

const router = express.Router();
router.use(authenticate);

const staffRoles = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'Accountant'];
const editRoles = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'Accountant'];
// A Registrar may confirm/reject CASH ("KCA office") payments only — they chase
// those in person. Electronic payments (BenefitPay / bank) are the Accountant's.
const paymentActionRoles = [...editRoles, 'Registrar'];

function toCsv(rows, columns) {
  const header = columns.join(',');
  const body = rows.map((r) =>
    columns.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(',')
  );
  return [header, ...body].join('\n');
}

// ── GET /api/admin/payments?year_id=&status=&q= ──────────────────────────────
router.get('/payments', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id, status, q } = req.query;
    const { rows } = await pool.query(
      `SELECT pay.*, p.full_name AS participant_name, p.cpr_number,
              p.confirmed_at AS participant_confirmed_at,
              p.guardian_phone, u.full_name AS parent_name,
              u.phone AS parent_phone, cu.full_name AS confirmed_by_name
       FROM payments pay
       LEFT JOIN participants p ON p.id = pay.participant_id
       LEFT JOIN users u ON u.id = pay.parent_user_id
       LEFT JOIN users cu ON cu.id = pay.confirmed_by
       WHERE ($1::int IS NULL OR pay.year_id = $1)
         AND ($2::text IS NULL OR pay.status::text = $2)
         AND ($3::text IS NULL OR p.full_name ILIKE '%' || $3 || '%'
              OR p.cpr_number ILIKE '%' || $3 || '%')
       ORDER BY pay.created_at ASC`,
      [year_id || null, status || null, q || null]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// ── POST /api/admin/payments/:id/confirm ─────────────────────────────────────
router.post('/payments/:id/confirm', requireRole(...paymentActionRoles), async (req, res, next) => {
  try {
    const cashOnly = req.user.role === 'Registrar';   // Registrars: cash payments only

    // Guard: do not confirm a payment for a participant who owes nothing (e.g.
    // the fee was waived to zero). Confirming would record income that was
    // never due. The pending row should be rejected instead.
    const { rows: fd } = await pool.query(
      `SELECT pay.participant_id,
              COALESCE((SELECT SUM(r.fee_amount) FROM registrations r
                        WHERE r.participant_id = pay.participant_id
                          AND r.status NOT IN ('withdrawn','swapped')), 0) AS due
       FROM payments pay WHERE pay.id = $1 AND pay.status = 'pending'`,
      [req.params.id]);
    if (fd[0] && fd[0].participant_id && Number(fd[0].due) === 0) {
      return res.status(400).json({
        error: 'No fee is due for this participant (fee waived) — this payment is not required. Use Reject to clear it.',
      });
    }

    const { rows } = await pool.query(
      `UPDATE payments SET status = 'confirmed', confirmed_by = $1,
              confirmed_at = NOW(), updated_at = NOW()
       WHERE id = $2 AND status = 'pending' AND ($3 = false OR method = 'cash') RETURNING *`,
      [req.user.id, req.params.id, cashOnly]
    );
    if (!rows[0]) return res.status(404).json({
      error: cashOnly
        ? 'Pending cash payment not found — Registrars can only confirm KCA-office (cash) payments.'
        : 'Pending payment not found',
    });

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CONFIRM_PAYMENT', entity: 'payments', entityId: req.params.id,
      details: { amount: rows[0].amount, method: rows[0].method } });

    // Notify the parent (fire and forget)
    const { rows: pRows } = await pool.query(
      `SELECT p.full_name, p.guardian_phone, u.whatsapp_number_2
       FROM participants p LEFT JOIN users u ON u.id = p.created_by
       WHERE p.id = $1`,
      [rows[0].participant_id]
    );
    if (pRows[0]?.guardian_phone || pRows[0]?.whatsapp_number_2) {
      sendWhatsAppMany([pRows[0].guardian_phone, pRows[0].whatsapp_number_2],
        `KCA ITS: Payment of BHD ${Number(rows[0].amount).toFixed(3)} for ` +
        `${pRows[0].full_name} is CONFIRMED. Thank you!`
      ).catch(() => null);
    }
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── PUT /api/admin/payments/:id/amount ───────────────────────────────────────
// Correct the amount of a PENDING payment before confirming — e.g. an event was
// added after the parent submitted, so the office actually collected more than
// the parent first recorded. Only pending payments can be adjusted; confirmed
// ones are immutable (reject + re-enter instead). Fully audited.
router.put('/payments/:id/amount', requireRole(...paymentActionRoles), async (req, res, next) => {
  try {
    const amount = Number(req.body?.amount);
    if (!(amount > 0)) return res.status(400).json({ error: 'A positive amount is required' });
    const reason = (req.body?.reason || '').trim();
    const cashOnly = req.user.role === 'Registrar';

    const { rows: before } = await pool.query(
      `SELECT id, amount, method, status FROM payments WHERE id = $1`, [req.params.id]);
    if (!before[0]) return res.status(404).json({ error: 'Payment not found' });
    if (before[0].status !== 'pending')
      return res.status(400).json({ error: 'Only a pending payment can be adjusted.' });
    if (cashOnly && before[0].method !== 'cash')
      return res.status(403).json({ error: 'Registrars can only adjust KCA-office (cash) payments.' });

    const note = `Amount adjusted ${Number(before[0].amount).toFixed(3)} → ${amount.toFixed(3)} by ${req.user.role}` +
      (reason ? ` (${reason})` : '');
    const { rows } = await pool.query(
      `UPDATE payments SET amount = $1, notes = COALESCE(notes || E'\n', '') || $2, updated_at = NOW()
       WHERE id = $3 AND status = 'pending' RETURNING *`,
      [amount, note, req.params.id]);
    if (!rows[0]) return res.status(409).json({ error: 'Payment is no longer pending.' });

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'ADJUST_PAYMENT_AMOUNT', entity: 'payments', entityId: rows[0].id,
      before: { amount: before[0].amount }, details: { amount }, reason: reason || null });

    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/admin/payments/:id/method ──────────────────────────────────────
// Change a PENDING payment's method / reference and/or attach a proof
// screenshot — e.g. a parent first marked KCA-office (cash) but later paid by
// BenefitPay and sent the screenshot. Pending only; fully audited.
router.post('/payments/:id/method', requireRole(...paymentActionRoles),
  proofUpload.single('file'), async (req, res, next) => {
  try {
    const cashOnly = req.user.role === 'Registrar';
    const { rows: pre } = await pool.query(
      `SELECT id, method, status, reference, proof_url FROM payments WHERE id = $1`, [req.params.id]);
    const pay = pre[0];
    if (!pay) return res.status(404).json({ error: 'Payment not found' });
    if (pay.status !== 'pending') return res.status(400).json({ error: 'Only a pending payment can be changed.' });
    if (cashOnly && pay.method !== 'cash')
      return res.status(403).json({ error: 'Registrars can only change KCA-office (cash) payments.' });

    const method = req.body.method ? String(req.body.method).trim() : null;
    if (method && !['cash', 'benefitpay', 'bank_transfer'].includes(method))
      return res.status(400).json({ error: "method must be 'cash', 'benefitpay' or 'bank_transfer'." });
    const reference = req.body.reference !== undefined ? String(req.body.reference).trim() : null;
    const proofUrl = req.file ? `/uploads/${req.file.filename}` : null;

    if (!method && reference === null && !proofUrl)
      return res.status(400).json({ error: 'Nothing to change — set a method, reference or proof.' });

    const sets = ['updated_at = NOW()'];
    const vals = [];
    if (method)   { vals.push(method);   sets.push(`method = $${vals.length}`); }
    if (reference !== null) { vals.push(reference || null); sets.push(`reference = $${vals.length}`); }
    if (proofUrl) { vals.push(proofUrl); sets.push(`proof_url = $${vals.length}`); }
    const note = `Method/proof updated by ${req.user.role}` +
      (method ? ` → ${method}` : '') + (proofUrl ? ' (proof attached)' : '');
    vals.push(note);
    sets.push(`notes = COALESCE(notes || E'\n','') || $${vals.length}`);
    vals.push(req.params.id);

    const { rows } = await pool.query(
      `UPDATE payments SET ${sets.join(', ')} WHERE id = $${vals.length} AND status = 'pending' RETURNING *`, vals);
    if (!rows[0]) return res.status(409).json({ error: 'Payment is no longer pending.' });

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CHANGE_PAYMENT_METHOD', entity: 'payments', entityId: Number(req.params.id),
      before: { method: pay.method }, details: { method, reference, proof: !!proofUrl } });

    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/admin/payments/participant/:id ─────────────────────────────────
// Record a payment on a participant's behalf (admin/office entry). Used when a
// parent pays at the KCA office or by BenefitPay and forwards the confirmation
// after the portal cut-off, or simply hasn't submitted it themselves. Creates a
// PENDING payment row (optionally with a proof screenshot) which staff then
// Confirm with the normal flow. Does NOT touch the parent's portal access.
router.post('/payments/participant/:id', requireRole(...paymentActionRoles),
  proofUpload.single('file'), async (req, res, next) => {
  try {
    const amount = Number(req.body?.amount);
    if (!(amount > 0)) return res.status(400).json({ error: 'A positive amount is required' });
    const method = req.body?.method ? String(req.body.method).trim() : null;
    if (!['cash', 'benefitpay', 'bank_transfer'].includes(method))
      return res.status(400).json({ error: "method must be 'cash', 'benefitpay' or 'bank_transfer'." });
    if (req.user.role === 'Registrar' && method !== 'cash')
      return res.status(403).json({ error: 'Registrars can only record KCA-office (cash) payments.' });
    const reference = req.body?.reference ? String(req.body.reference).trim() : null;
    const proofUrl = req.file ? `/uploads/${req.file.filename}` : null;

    const { rows: pRows } = await pool.query(
      `SELECT p.id, p.year_id, p.full_name, p.created_by,
              p.guardian_phone, u.whatsapp_number_2
       FROM participants p LEFT JOIN users u ON u.id = p.created_by
       WHERE p.id = $1`, [req.params.id]);
    const p = pRows[0];
    if (!p) return res.status(404).json({ error: 'Participant not found' });

    const note = `Recorded at office by ${req.user.role}` + (proofUrl ? ' (proof attached)' : '');
    const { rows } = await pool.query(
      `INSERT INTO payments
         (year_id, parent_user_id, participant_id, amount, method, status,
          reference, proof_url, notes)
       VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8)
       RETURNING *`,
      [p.year_id, p.created_by, p.id, amount, method, reference, proofUrl, note]);

    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'RECORD_PAYMENT', entity: 'payments', entityId: rows[0].id,
      details: { participant_id: p.id, amount, method, proof: !!proofUrl } });

    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/admin/payments/:id/reject ──────────────────────────────────────
router.post('/payments/:id/reject', requireRole(...paymentActionRoles), async (req, res, next) => {
  try {
    // notify=false → a SILENT void: clear a pending payment that is no longer
    // required (e.g. the parent cancelled all events) without telling the parent
    // to resubmit. Default (true) keeps the normal "rejected, please resubmit".
    const notify = req.body?.notify !== false;
    const reasonRaw = (req.body?.reason || '').trim();
    if (notify && !reasonRaw) return res.status(400).json({ error: 'reason is required' });
    const reason = reasonRaw || 'Voided — not required (e.g. events cancelled)';
    const prefix = notify ? 'REJECTED: ' : 'VOIDED: ';
    const cashOnly = req.user.role === 'Registrar';   // Registrars: cash payments only
    const { rows } = await pool.query(
      `UPDATE payments SET status = 'rejected', confirmed_by = $1,
              confirmed_at = NOW(), notes = COALESCE(notes || E'\n', '') || $2 || $3,
              updated_at = NOW()
       WHERE id = $4 AND status = 'pending' AND ($5 = false OR method = 'cash') RETURNING *`,
      [req.user.id, prefix, reason, req.params.id, cashOnly]
    );
    if (!rows[0]) return res.status(404).json({
      error: cashOnly
        ? 'Pending cash payment not found — Registrars can only action KCA-office (cash) payments.'
        : 'Pending payment not found',
    });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: notify ? 'REJECT_PAYMENT' : 'VOID_PAYMENT', entity: 'payments', entityId: req.params.id,
      details: { amount: rows[0].amount, method: rows[0].method, notify }, reason });

    if (!notify) return res.json(rows[0]);   // silent void — no parent notification

    // Notify the parent so they can resubmit (e.g. wrong transfer amount)
    const { rows: info } = await pool.query(
      `SELECT p.full_name, p.guardian_phone, u.email AS parent_email, u.whatsapp_number_2
       FROM payments pay
       LEFT JOIN participants p ON p.id = pay.participant_id
       LEFT JOIN users u ON u.id = pay.parent_user_id
       WHERE pay.id = $1`, [req.params.id]);
    const i = info[0] || {};
    if (i.guardian_phone || i.whatsapp_number_2) {
      sendWhatsAppMany([i.guardian_phone, i.whatsapp_number_2],
        `KCA ITS: Your payment of BHD ${Number(rows[0].amount).toFixed(3)}` +
        `${i.full_name ? ` for ${i.full_name}` : ''} could NOT be verified: "${reason.trim()}". ` +
        `Please submit the payment again from the registration portal.`).catch(() => null);
    }
    if (i.parent_email) {
      sendEmail({
        to: i.parent_email,
        subject: 'KCA ITS — Payment could not be verified',
        html: `<p>Dear parent,</p><p>Your payment of <b>BHD ${Number(rows[0].amount).toFixed(3)}</b>` +
              `${i.full_name ? ` for <b>${i.full_name}</b>` : ''} could not be verified:</p>` +
              `<blockquote>${reason.trim()}</blockquote>` +
              `<p>Please submit the payment again from the registration portal.</p><p>— KCA Indian Talent Scan</p>`,
      }).catch(() => null);
    }
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── GET /api/admin/refunds?year_id=&status= ──────────────────────────────────
router.get('/refunds', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id, status } = req.query;
    const { rows } = await pool.query(
      `SELECT rf.*, COALESCE(p.full_name, rf.payee_name) AS participant_name, p.cpr_number,
              ag.code AS age_group, ag.label AS age_group_label, ag.sort_order AS ag_sort,
              lu.full_name AS logged_by_name
       FROM refunds rf
       LEFT JOIN participants p ON p.id = rf.participant_id
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       LEFT JOIN users lu ON lu.id = rf.logged_by
       WHERE ($1::int IS NULL OR rf.year_id = $1)
         AND ($2::text IS NULL OR rf.status = $2)
       ORDER BY rf.created_at DESC`,
      [year_id || null, status || null]
    );
    res.json(rows);
  } catch (err) { next(err); }
});

// ── POST /api/admin/refunds/:id/confirm ──────────────────────────────────────
// Admin confirms the removal and logs refund amount + method (§5.3).
router.post('/refunds/:id/confirm', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { refund_amount, method, refunded_at } = req.body;
    if (refund_amount == null || !method)
      return res.status(400).json({ error: 'refund_amount and method are required' });

    const { rows } = await pool.query(
      `UPDATE refunds SET status = 'confirmed', refund_amount = $1, method = $2,
              refunded_at = COALESCE($3::date, CURRENT_DATE), logged_by = $4
       WHERE id = $5 AND status = 'pending' RETURNING *`,
      [refund_amount, method, refunded_at || null, req.user.id, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Pending refund not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CONFIRM_REFUND', entity: 'refunds', entityId: req.params.id,
      details: { refund_amount, method } });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/admin/refunds/:id/reject ───────────────────────────────────────
router.post('/refunds/:id/reject', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE refunds SET status = 'rejected', logged_by = $1
       WHERE id = $2 AND status = 'pending' RETURNING *`,
      [req.user.id, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Pending refund not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'REJECT_REFUND', entity: 'refunds', entityId: req.params.id });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── POST /api/admin/refunds/:id/reopen ───────────────────────────────────────
// Undo a confirmed/rejected refund back to pending (e.g. confirmed by mistake),
// so it can be rejected or re-confirmed. Fully audited.
router.post('/refunds/:id/reopen', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE refunds SET status = 'pending', refunded_at = NULL, logged_by = $1
       WHERE id = $2 AND status IN ('confirmed','rejected') RETURNING *`,
      [req.user.id, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'No confirmed/rejected refund to reopen' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'REOPEN_REFUND', entity: 'refunds', entityId: req.params.id,
      details: { from: 'confirmed/rejected' } });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ── GET /api/admin/refunds/export?year_id= ───────────────────────────────────
// Refunds Report (§4.10): participant, events withdrawn, reason, amounts,
// date, method. CSV opens directly in Excel.
router.get('/refunds/export', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id } = req.query;
    const { rows } = await pool.query(
      `SELECT COALESCE(p.full_name, rf.payee_name) AS participant, p.cpr_number,
              ag.code AS age_group, s.name AS school, p.guardian_name,
              u.full_name AS parent_name, u.phone AS parent_phone,
              u.whatsapp_number AS parent_whatsapp, u.email AS parent_email,
              CASE WHEN rf.is_manual THEN 'Manual refund' ELSE 'From withdrawal' END AS type,
              rf.events_withdrawn, rf.reason,
              rf.original_amount, rf.refund_amount, rf.method,
              CASE rf.status WHEN 'confirmed' THEN 'Refunded (made)'
                             WHEN 'rejected'  THEN 'Rejected'
                             ELSE 'Pending' END AS status,
              to_char(rf.created_at, 'YYYY-MM-DD') AS requested_on,
              to_char(rf.refunded_at, 'YYYY-MM-DD') AS refunded_on,
              lu.full_name AS logged_by
       FROM refunds rf
       LEFT JOIN participants p ON p.id = rf.participant_id
       LEFT JOIN users u ON u.id = p.created_by
       LEFT JOIN users lu ON lu.id = rf.logged_by
       LEFT JOIN age_groups ag ON ag.id = p.age_group_id
       LEFT JOIN schools s ON s.id = p.school_id
       WHERE ($1::int IS NULL OR rf.year_id = $1)
       ORDER BY (rf.status='confirmed') DESC, rf.refunded_at DESC NULLS LAST, rf.created_at`,
      [year_id || null]
    );
    const csv = toCsv(rows, ['participant', 'cpr_number', 'age_group', 'school', 'guardian_name',
      'parent_name', 'parent_phone', 'parent_whatsapp', 'parent_email', 'type',
      'events_withdrawn', 'reason', 'original_amount', 'refund_amount', 'method', 'status',
      'requested_on', 'refunded_on', 'logged_by']);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="refunds-report.csv"');
    res.send(csv);
  } catch (err) { next(err); }
});

// ── POST /api/admin/refunds — manual / ad-hoc refund (recorded as made). ──────
// For refunds not raised by a withdrawal: to any participant (by id) or anyone
// else (free-text payee name), with a reason and amount.
router.post('/refunds', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { year_id, participant_id, payee_name, amount, reason, method, refunded_at } = req.body;
    const amt = Number(amount);
    if (!year_id) return res.status(400).json({ error: 'year_id is required' });
    if (!(amt > 0)) return res.status(400).json({ error: 'A positive amount is required' });
    if (!reason || !String(reason).trim()) return res.status(400).json({ error: 'A reason is required' });
    if (!method) return res.status(400).json({ error: 'A refund method is required' });
    if (!participant_id && !String(payee_name || '').trim())
      return res.status(400).json({ error: 'Choose a participant or enter a payee name' });
    const { rows } = await pool.query(
      `INSERT INTO refunds
         (year_id, participant_id, registration_id, events_withdrawn, reason,
          original_amount, refund_amount, method, status, refunded_at,
          requested_by, logged_by, is_manual, payee_name)
       VALUES ($1,$2,NULL,'(manual refund)',$3,$4,$4,$5,'confirmed',
               COALESCE($6::date, CURRENT_DATE),$7,$7,TRUE,$8)
       RETURNING *`,
      [year_id, participant_id || null, String(reason).trim(), amt, method,
       refunded_at || null, req.user.id, String(payee_name || '').trim() || null]);
    await logAudit({ actorId: req.user.id, actorRole: req.user.role,
      action: 'CREATE_MANUAL_REFUND', entity: 'refunds', entityId: rows[0].id,
      details: { amount: amt, method, participant_id: participant_id || null, payee_name: payee_name || null } });
    res.status(201).json(rows[0]);
  } catch (err) { next(err); }
});

module.exports = router;
