// src/routes/admin.finance.routes.js  (mounted at /api/admin/finance)
const express = require('express');
const pool = require('../db');
const { authenticate, requireRole } = require('../middleware/auth');
const { logAudit } = require('../utils/audit');

const router = express.Router();
router.use(authenticate);
const staffRoles = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'Accountant'];
const editRoles = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'Accountant'];

function toCsv(rows, columns) {
  const header = columns.join(',');
  const body = rows.map((r) =>
    columns.map((c) => `"${String(r[c] ?? '').replace(/"/g, '""')}"`).join(',')
  );
  return [header, ...body].join('\n');
}

// ---------------------------------------------------------------- INCOME --
// GET /api/admin/finance/income?year_id=
router.get('/income', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id } = req.query;
    const { rows } = await pool.query(
      `SELECT * FROM finance_income WHERE ($1::int IS NULL OR year_id = $1) ORDER BY date DESC, id DESC`,
      [year_id || null]
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/finance/income
router.post('/income', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { year_id, source, amount, date, notes, item } = req.body;
    const kind = req.body.kind === 'in_kind' ? 'in_kind' : 'cash';
    if (!year_id || !source || amount == null || !date) {
      return res.status(400).json({ error: 'year_id, source, amount and date are required' });
    }
    const { rows } = await pool.query(
      `INSERT INTO finance_income (year_id, source, amount, date, notes, created_by, kind, item)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [year_id, source, amount, date, notes || null, req.user.id, kind, item || null]
    );
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'CREATE_INCOME', entity: 'finance_income', entityId: rows[0].id, details: { source, amount } });
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// PUT /api/admin/finance/income/:id
router.put('/income/:id', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { source, amount, date, notes } = req.body;
    const { rows } = await pool.query(
      `UPDATE finance_income SET
         source = COALESCE($1, source),
         amount = COALESCE($2, amount),
         date = COALESCE($3, date),
         notes = COALESCE($4, notes)
       WHERE id = $5 RETURNING *`,
      [source, amount, date, notes, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Income record not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'UPDATE_INCOME', entity: 'finance_income', entityId: req.params.id });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/admin/finance/income/:id
router.delete('/income/:id', requireRole('SuperAdmin', 'Admin'), async (req, res, next) => {
  try {
    const { rows } = await pool.query(`DELETE FROM finance_income WHERE id = $1 RETURNING id`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Income record not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'DELETE_INCOME', entity: 'finance_income', entityId: req.params.id });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// -------------------------------------------------------------- EXPENSES --
// GET /api/admin/finance/expenses?year_id=&expense_head_id=
router.get('/expenses', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id, expense_head_id } = req.query;
    const { rows } = await pool.query(
      `SELECT e.*, h.name AS expense_head_name
       FROM finance_expenses e
       LEFT JOIN finance_expense_heads h ON h.id = e.expense_head_id
       WHERE ($1::int IS NULL OR e.year_id = $1)
         AND ($2::int IS NULL OR e.expense_head_id = $2)
       ORDER BY e.date DESC, e.id DESC`,
      [year_id || null, expense_head_id || null]
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/finance/expenses
router.post('/expenses', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { year_id, expense_head_id, amount, date, vendor, notes } = req.body;
    if (!year_id || !expense_head_id || amount == null || !date) {
      return res.status(400).json({ error: 'year_id, expense_head_id, amount and date are required' });
    }
    const { rows } = await pool.query(
      `INSERT INTO finance_expenses (year_id, expense_head_id, amount, date, vendor, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [year_id, expense_head_id, amount, date, vendor || null, notes || null, req.user.id]
    );
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'CREATE_EXPENSE', entity: 'finance_expenses', entityId: rows[0].id, details: { expense_head_id, amount } });
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// PUT /api/admin/finance/expenses/:id
router.put('/expenses/:id', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { expense_head_id, amount, date, vendor, notes } = req.body;
    const { rows } = await pool.query(
      `UPDATE finance_expenses SET
         expense_head_id = COALESCE($1, expense_head_id),
         amount = COALESCE($2, amount),
         date = COALESCE($3, date),
         vendor = COALESCE($4, vendor),
         notes = COALESCE($5, notes)
       WHERE id = $6 RETURNING *`,
      [expense_head_id, amount, date, vendor, notes, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Expense record not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'UPDATE_EXPENSE', entity: 'finance_expenses', entityId: req.params.id });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/admin/finance/expenses/:id
router.delete('/expenses/:id', requireRole('SuperAdmin', 'Admin'), async (req, res, next) => {
  try {
    const { rows } = await pool.query(`DELETE FROM finance_expenses WHERE id = $1 RETURNING id`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Expense record not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'DELETE_EXPENSE', entity: 'finance_expenses', entityId: req.params.id });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// --------------------------------------------------------- EXPENSE HEADS --
// GET /api/admin/finance/expense-heads?year_id=
router.get('/expense-heads', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id } = req.query;
    const { rows } = await pool.query(
      `SELECT * FROM finance_expense_heads WHERE ($1::int IS NULL OR year_id = $1) ORDER BY name`,
      [year_id || null]
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// POST /api/admin/finance/expense-heads
router.post('/expense-heads', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { year_id, name } = req.body;
    if (!year_id || !name) return res.status(400).json({ error: 'year_id and name are required' });
    const { rows } = await pool.query(
      `INSERT INTO finance_expense_heads (year_id, name) VALUES ($1,$2) RETURNING *`,
      [year_id, name]
    );
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'CREATE_EXPENSE_HEAD', entity: 'finance_expense_heads', entityId: rows[0].id });
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// PUT /api/admin/finance/expense-heads/:id
router.put('/expense-heads/:id', requireRole(...editRoles), async (req, res, next) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'name is required' });
    const { rows } = await pool.query(
      `UPDATE finance_expense_heads SET name = $1 WHERE id = $2 RETURNING *`,
      [name, req.params.id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Expense head not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'UPDATE_EXPENSE_HEAD', entity: 'finance_expense_heads', entityId: req.params.id });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// DELETE /api/admin/finance/expense-heads/:id
router.delete('/expense-heads/:id', requireRole('SuperAdmin', 'Admin'), async (req, res, next) => {
  try {
    const { rows: inUse } = await pool.query(`SELECT id FROM finance_expenses WHERE expense_head_id = $1 LIMIT 1`, [req.params.id]);
    if (inUse[0]) {
      return res.status(409).json({ error: 'Cannot delete: expense head is referenced by existing expense records' });
    }
    const { rows } = await pool.query(`DELETE FROM finance_expense_heads WHERE id = $1 RETURNING id`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Expense head not found' });
    await logAudit({ actorId: req.user.id, actorRole: req.user.role, action: 'DELETE_EXPENSE_HEAD', entity: 'finance_expense_heads', entityId: req.params.id });
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// ----------------------------------------------------------------------- //
// GET /api/admin/finance/summary?year_id=
router.get('/summary', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id } = req.query;
    if (!year_id) return res.status(400).json({ error: 'year_id query parameter is required' });

    const { rows: incomeRows } = await pool.query(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE kind = 'cash'), 0)    AS total_cash_income,
              COALESCE(SUM(amount) FILTER (WHERE kind = 'in_kind'), 0) AS total_in_kind,
              COALESCE(SUM(amount), 0) AS total_income
       FROM finance_income WHERE year_id = $1`,
      [year_id]
    );
    const { rows: expenseByHead } = await pool.query(
      `SELECT h.id AS expense_head_id, h.name AS expense_head_name, COALESCE(SUM(e.amount), 0) AS total
       FROM finance_expense_heads h
       LEFT JOIN finance_expenses e ON e.expense_head_id = h.id AND e.year_id = $1
       WHERE h.year_id = $1
       GROUP BY h.id, h.name
       ORDER BY h.name`,
      [year_id]
    );
    const totalExpenses = expenseByHead.reduce((sum, r) => sum + Number(r.total), 0);
    const otherCashIncome = Number(incomeRows[0].total_cash_income); // sponsor/other cash typed into Finance
    const totalInKind = Number(incomeRows[0].total_in_kind);

    // Confirmed registration fees (from the payments table) are real cash income too.
    // Broken down by how the parent paid: cash (KCA office), BenefitPay, bank transfer.
    const { rows: feeRows } = await pool.query(
      `SELECT method::text AS method, COALESCE(SUM(amount), 0) AS amount
       FROM payments
       WHERE year_id = $1 AND status = 'confirmed'
       GROUP BY method`, [year_id]);
    const registrationFeesByMethod = { cash: 0, benefitpay: 0, bank_transfer: 0 };
    let registrationFees = 0;
    for (const r of feeRows) {
      const amt = Number(r.amount);
      registrationFees += amt;
      registrationFeesByMethod[r.method] = (registrationFeesByMethod[r.method] || 0) + amt;
    }

    // Performance-video collections (Event Day opt-ins) are real cash income too.
    const { rows: videoRows } = await pool.query(
      `SELECT COALESCE(SUM(amount), 0) AS total,
              COALESCE(SUM(amount) FILTER (WHERE payment_method = 'cash'), 0) AS cash,
              COALESCE(SUM(amount) FILTER (WHERE payment_method = 'benefitpay'), 0) AS benefitpay,
              COUNT(*)::int AS count
       FROM video_requests WHERE year_id = $1`, [year_id]);
    const videoIncome = Number(videoRows[0].total);
    const videoByMethod = { cash: Number(videoRows[0].cash), benefitpay: Number(videoRows[0].benefitpay) };
    const videoCount = videoRows[0].count;

    const totalCashIncome = registrationFees + otherCashIncome + videoIncome;

    res.json({
      yearId: Number(year_id),
      registrationFees,
      registrationFeesByMethod,
      otherCashIncome,
      videoIncome,              // performance-video collections
      videoByMethod,            // { cash, benefitpay }
      videoCount,
      totalCashIncome,          // registration fees + other cash income + video
      totalInKind,
      totalIncome: totalCashIncome, // kept for existing callers
      totalExpenses,
      net: totalCashIncome - totalExpenses, // cash balance; in-kind doesn't move cash
      expenseByHead,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/finance/export?year_id=&type=income|expenses  (default: combined ledger)
router.get('/export', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const { year_id, type } = req.query;
    if (!year_id) return res.status(400).json({ error: 'year_id query parameter is required' });

    if (type === 'income') {
      const { rows } = await pool.query(`SELECT * FROM finance_income WHERE year_id = $1 ORDER BY date`, [year_id]);
      const csv = toCsv(rows, ['id', 'source', 'amount', 'date', 'notes', 'created_by']);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="income_${year_id}.csv"`);
      return res.send(csv);
    }

    if (type === 'expenses') {
      const { rows } = await pool.query(
        `SELECT e.*, h.name AS expense_head_name FROM finance_expenses e
         LEFT JOIN finance_expense_heads h ON h.id = e.expense_head_id
         WHERE e.year_id = $1 ORDER BY e.date`,
        [year_id]
      );
      const csv = toCsv(rows, ['id', 'expense_head_name', 'amount', 'date', 'vendor', 'notes', 'created_by']);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="expenses_${year_id}.csv"`);
      return res.send(csv);
    }

    // Combined ledger: income as positive entries, expenses as negative entries
    const { rows: income } = await pool.query(
      `SELECT date, 'income' AS kind, source AS description, amount FROM finance_income WHERE year_id = $1`,
      [year_id]
    );
    const { rows: expenses } = await pool.query(
      `SELECT e.date, 'expense' AS kind, COALESCE(h.name, 'Uncategorised') AS description, -e.amount AS amount
       FROM finance_expenses e LEFT JOIN finance_expense_heads h ON h.id = e.expense_head_id
       WHERE e.year_id = $1`,
      [year_id]
    );
    const ledger = [...income, ...expenses].sort((a, b) => new Date(a.date) - new Date(b.date));
    const csv = toCsv(ledger, ['date', 'kind', 'description', 'amount']);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="finance_ledger_${year_id}.csv"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

// GET /api/admin/finance/statement-xlsx?year_id= — comprehensive Financial
// Statement: a summary sheet that nets every money stream (registration fees,
// videography, sponsors/other cash, in-kind, refunds, expenses) plus a detail
// sheet for each. Totals reconcile with the Finance summary; refunds are netted.
router.get('/statement-xlsx', requireRole(...staffRoles), async (req, res, next) => {
  try {
    const yearId = req.query.year_id;
    if (!yearId) return res.status(400).json({ error: 'year_id query parameter is required' });
    const { rows: yc } = await pool.query(`SELECT event_year_label FROM year_config WHERE id = $1`, [yearId]);
    const yearLabel = (yc[0] && yc[0].event_year_label) || 'ITS';

    const [pays, vids, inc, refs, exps] = await Promise.all([
      pool.query(`SELECT pm.created_at::date AS date, pm.method::text AS method, pm.amount, pm.reference,
                         COALESCE(p.full_name,'') AS participant
                    FROM payments pm LEFT JOIN participants p ON p.id = pm.participant_id
                   WHERE pm.year_id = $1 AND pm.status = 'confirmed' ORDER BY pm.created_at`, [yearId]),
      pool.query(`SELECT vr.collected_at::date AS date, vr.amount, vr.payment_method AS method,
                         COALESCE(p.full_name,'') AS participant, COALESCE(e.event_name,'') AS event
                    FROM video_requests vr
                    JOIN registrations r ON r.id = vr.registration_id
                    LEFT JOIN participants p ON p.id = r.participant_id
                    LEFT JOIN events e ON e.id = vr.event_id
                   WHERE vr.year_id = $1 ORDER BY vr.collected_at`, [yearId]),
      pool.query(`SELECT date, COALESCE(source,'') AS source, COALESCE(item,'') AS item,
                         COALESCE(notes,'') AS notes, kind, amount
                    FROM finance_income WHERE year_id = $1 ORDER BY date`, [yearId]),
      pool.query(`SELECT rf.refunded_at AS date, COALESCE(p.full_name, rf.payee_name, '') AS participant,
                         COALESCE(rf.events_withdrawn,'') AS events, COALESCE(rf.method,'') AS method,
                         rf.refund_amount AS amount
                    FROM refunds rf LEFT JOIN participants p ON p.id = rf.participant_id
                   WHERE rf.year_id = $1 AND rf.status = 'confirmed' ORDER BY rf.refunded_at`, [yearId]),
      pool.query(`SELECT e.date, COALESCE(h.name,'Uncategorised') AS head, COALESCE(e.vendor,'') AS vendor,
                         COALESCE(e.notes,'') AS notes, e.amount
                    FROM finance_expenses e LEFT JOIN finance_expense_heads h ON h.id = e.expense_head_id
                   WHERE e.year_id = $1 ORDER BY h.name, e.date`, [yearId]),
    ]);

    const num = (v) => Number(v) || 0;
    const sumBy = (rows, pred) => rows.filter(pred).reduce((s, r) => s + num(r.amount), 0);
    const reg = {
      cash: sumBy(pays.rows, (r) => r.method === 'cash'),
      benefitpay: sumBy(pays.rows, (r) => r.method === 'benefitpay'),
      bank: sumBy(pays.rows, (r) => r.method === 'bank_transfer'),
    };
    reg.total = reg.cash + reg.benefitpay + reg.bank;
    const video = {
      cash: sumBy(vids.rows, (r) => r.method === 'cash'),
      benefitpay: sumBy(vids.rows, (r) => r.method === 'benefitpay'),
    };
    video.total = video.cash + video.benefitpay;
    const otherCash = sumBy(inc.rows, (r) => r.kind === 'cash');
    const inKind = sumBy(inc.rows, (r) => r.kind === 'in_kind');
    const refundsTotal = refs.rows.reduce((s, r) => s + num(r.amount), 0);
    // expenses by head
    const headMap = new Map();
    for (const e of exps.rows) headMap.set(e.head, (headMap.get(e.head) || 0) + num(e.amount));
    const totalExpenses = [...headMap.values()].reduce((a, b) => a + b, 0);

    const totalCashIncome = reg.total + video.total + otherCash;
    const netAfterRefunds = totalCashIncome - refundsTotal;
    const netBalance = netAfterRefunds - totalExpenses;

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook(); wb.creator = 'KCA ITS'; wb.created = new Date();
    const MONEY = '#,##0.000';
    const ws = wb.addWorksheet('Statement');
    ws.columns = [{ width: 46 }, { width: 18 }, { width: 18 }];
    const title = ws.addRow([`Financial Statement — ${yearLabel}`]);
    title.font = { bold: true, size: 15 }; ws.mergeCells(`A${title.number}:C${title.number}`);
    ws.addRow([`Generated ${new Date().toISOString().slice(0, 10)} · all amounts in BHD`]).font = { italic: true, color: { argb: 'FF666666' } };
    ws.addRow([]);
    const section = (t) => { const r = ws.addRow([t]); r.font = { bold: true, size: 12 }; r.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }; ws.mergeCells(`A${r.number}:C${r.number}`); };
    const line = (label, amount, opts = {}) => {
      const r = ws.addRow([label, '', amount]);
      r.getCell(3).numFmt = MONEY;
      if (opts.bold) { r.getCell(1).font = { bold: true }; r.getCell(3).font = { bold: true }; }
      if (opts.indent) r.getCell(1).alignment = { indent: 1 };
      if (opts.top) r.getCell(3).border = { top: { style: 'thin' } };
      return r;
    };

    section('INCOME (cash received)');
    line('Registration fees — Cash', reg.cash, { indent: 1 });
    line('Registration fees — BenefitPay', reg.benefitpay, { indent: 1 });
    line('Registration fees — Bank transfer', reg.bank, { indent: 1 });
    line('Registration fees — subtotal', reg.total, { bold: true, top: true });
    line('Videography collections — Cash', video.cash, { indent: 1 });
    line('Videography collections — BenefitPay', video.benefitpay, { indent: 1 });
    line('Videography collections — subtotal', video.total, { bold: true, top: true });
    line('Sponsors / other cash income', otherCash, { indent: 1 });
    line('TOTAL CASH INCOME (A)', totalCashIncome, { bold: true, top: true });
    ws.addRow([]);
    section('LESS: REFUNDS PAID');
    line('Refunds (confirmed) (B)', refundsTotal, { bold: true });
    line('NET CASH RECEIVED (A − B)', netAfterRefunds, { bold: true, top: true });
    ws.addRow([]);
    section('EXPENSES');
    for (const [head, amt] of [...headMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) line(head, amt, { indent: 1 });
    line('TOTAL EXPENSES (C)', totalExpenses, { bold: true, top: true });
    ws.addRow([]);
    section('NET BALANCE');
    line('NET BALANCE (A − B − C)', netBalance, { bold: true });
    ws.addRow([]);
    section('MEMO (non-cash)');
    line('In-kind contributions (sponsored goods/services)', inKind, { indent: 1 });

    // Detail sheets
    const detail = (name, cols, rows, mapper, totalKey = 'amount') => {
      const d = wb.addWorksheet(name);
      d.columns = cols;
      const hr = d.getRow(1); hr.font = { bold: true };
      hr.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFEFEF' } }; });
      let tot = 0;
      rows.forEach((r) => { const o = mapper(r); d.addRow(o); tot += num(o[totalKey]); });
      const tr = d.addRow(mapper.totalRow ? mapper.totalRow(tot) : {});
      tr.font = { bold: true };
      const amtCol = cols.find((c) => c.key === totalKey);
      if (amtCol) d.getColumn(totalKey).numFmt = MONEY;
      d.views = [{ state: 'frozen', ySplit: 1 }];
      return d;
    };

    const payCols = [
      { header: 'Date', key: 'date', width: 12 }, { header: 'Participant', key: 'participant', width: 28 },
      { header: 'Method', key: 'method', width: 14 }, { header: 'Reference', key: 'reference', width: 18 },
      { header: 'Amount (BHD)', key: 'amount', width: 14 }];
    const payMap = (r) => ({ date: r.date, participant: r.participant, method: r.method, reference: r.reference || '', amount: num(r.amount) });
    payMap.totalRow = (t) => ({ participant: 'TOTAL', amount: t });
    detail('Registration payments', payCols, pays.rows, payMap);

    const vidCols = [
      { header: 'Date', key: 'date', width: 12 }, { header: 'Participant', key: 'participant', width: 28 },
      { header: 'Event', key: 'event', width: 28 }, { header: 'Method', key: 'method', width: 12 },
      { header: 'Amount (BHD)', key: 'amount', width: 14 }];
    const vidMap = (r) => ({ date: r.date, participant: r.participant, event: r.event, method: r.method, amount: num(r.amount) });
    vidMap.totalRow = (t) => ({ participant: 'TOTAL', amount: t });
    detail('Video collections', vidCols, vids.rows, vidMap);

    const cashInc = inc.rows.filter((r) => r.kind === 'cash');
    const incCols = [
      { header: 'Date', key: 'date', width: 12 }, { header: 'Source', key: 'source', width: 30 },
      { header: 'Notes', key: 'notes', width: 30 }, { header: 'Amount (BHD)', key: 'amount', width: 14 }];
    const incMap = (r) => ({ date: r.date, source: r.source, notes: r.notes, amount: num(r.amount) });
    incMap.totalRow = (t) => ({ source: 'TOTAL', amount: t });
    detail('Other income (sponsors)', incCols, cashInc, incMap);

    const kindInc = inc.rows.filter((r) => r.kind === 'in_kind');
    const kindCols = [
      { header: 'Date', key: 'date', width: 12 }, { header: 'Source', key: 'source', width: 26 },
      { header: 'Item', key: 'item', width: 26 }, { header: 'Notes', key: 'notes', width: 24 },
      { header: 'Value (BHD)', key: 'amount', width: 14 }];
    const kindMap = (r) => ({ date: r.date, source: r.source, item: r.item, notes: r.notes, amount: num(r.amount) });
    kindMap.totalRow = (t) => ({ source: 'TOTAL', amount: t });
    detail('In-kind', kindCols, kindInc, kindMap);

    const refCols = [
      { header: 'Date', key: 'date', width: 12 }, { header: 'Participant', key: 'participant', width: 28 },
      { header: 'Events withdrawn', key: 'events', width: 30 }, { header: 'Method', key: 'method', width: 12 },
      { header: 'Refund (BHD)', key: 'amount', width: 14 }];
    const refMap = (r) => ({ date: r.date, participant: r.participant, events: r.events, method: r.method, amount: num(r.amount) });
    refMap.totalRow = (t) => ({ participant: 'TOTAL', amount: t });
    detail('Refunds', refCols, refs.rows, refMap);

    const expCols = [
      { header: 'Date', key: 'date', width: 12 }, { header: 'Head', key: 'head', width: 24 },
      { header: 'Vendor', key: 'vendor', width: 24 }, { header: 'Notes', key: 'notes', width: 28 },
      { header: 'Amount (BHD)', key: 'amount', width: 14 }];
    const expMap = (r) => ({ date: r.date, head: r.head, vendor: r.vendor, notes: r.notes, amount: num(r.amount) });
    expMap.totalRow = (t) => ({ head: 'TOTAL', amount: t });
    detail('Expenses', expCols, exps.rows, expMap);

    const buf = await wb.xlsx.writeBuffer();
    const label = String(yearLabel).replace(/[^A-Za-z0-9]+/g, '-');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="financial-statement-${label}.xlsx"`);
    res.send(Buffer.from(buf));
  } catch (err) { next(err); }
});

module.exports = router;
