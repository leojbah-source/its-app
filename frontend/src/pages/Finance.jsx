// src/pages/Finance.jsx
// Income & expenses tracking for the active year. Summary (income / expenses /
// net), income entries, expense entries by head, and expense-head management.
import { useEffect, useState, useCallback } from 'react';
import { RefreshCw, Plus, Trash2, Wallet, TrendingUp, TrendingDown, Download, Gift } from 'lucide-react';
import AdminLayout from '../components/layout/AdminLayout';
import { Card, Badge } from '../components/ui/Card';
import Button from '../components/ui/Button';
import { PageLoader } from '../components/ui/States';
import { useAuth } from '../context/AuthContext';
import { financeApi, yearConfigApi, videoApi } from '../api/client';

const money = (v) => `BHD ${Number(v || 0).toFixed(3)}`;
const today = () => new Date().toISOString().slice(0, 10);

export default function Finance() {
  const { token } = useAuth();
  const [yearId, setYearId] = useState(null);
  const [summary, setSummary] = useState(null);
  const [income, setIncome] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [heads, setHeads] = useState([]);
  const [videoFin, setVideoFin] = useState(null);
  const [dlVideo, setDlVideo] = useState(false);
  const [dlStmt, setDlStmt] = useState(false);
  const [loading, setLoading] = useState(true);
  const [flash, setFlash] = useState('');

  const [inc, setInc] = useState({ source: '', amount: '', date: today(), notes: '', kind: 'cash', item: '' });
  const [exp, setExp] = useState({ expense_head_id: '', amount: '', date: today(), vendor: '', notes: '' });
  const [headName, setHeadName] = useState('');

  const loadAll = useCallback(async (yId) => {
    setLoading(true); setFlash('');
    try {
      const [s, i, e, h, v] = await Promise.all([
        financeApi.summary(token, yId), financeApi.income(token, yId),
        financeApi.expenses(token, yId), financeApi.heads(token, yId),
        videoApi.financeSummary(token, yId).catch(() => null),
      ]);
      setSummary(s); setIncome(i); setExpenses(e); setHeads(h); setVideoFin(v);
    } catch (err) { setFlash(err.message); }
    finally { setLoading(false); }
  }, [token]);

  useEffect(() => {
    yearConfigApi.get(token).then((cfg) => { setYearId(cfg.id); loadAll(cfg.id); })
      .catch((e) => { setFlash(e.message); setLoading(false); });
  }, [token, loadAll]);

  async function addIncome(e) {
    e.preventDefault();
    if (!inc.source.trim() || !inc.amount || !inc.date) return;
    try {
      await financeApi.addIncome(token, { year_id: yearId, ...inc, amount: Number(inc.amount) });
      setInc({ source: '', amount: '', date: today(), notes: '', kind: 'cash', item: '' }); loadAll(yearId);
    } catch (err) { setFlash(err.message); }
  }
  async function addExpense(e) {
    e.preventDefault();
    if (!exp.expense_head_id || !exp.amount || !exp.date) return;
    try {
      await financeApi.addExpense(token, { year_id: yearId, ...exp, expense_head_id: Number(exp.expense_head_id), amount: Number(exp.amount) });
      setExp({ expense_head_id: '', amount: '', date: today(), vendor: '', notes: '' }); loadAll(yearId);
    } catch (err) { setFlash(err.message); }
  }
  async function addHead(e) {
    e.preventDefault();
    if (!headName.trim()) return;
    try { await financeApi.addHead(token, { year_id: yearId, name: headName.trim() }); setHeadName(''); loadAll(yearId); }
    catch (err) { setFlash(err.message); }
  }
  async function exportCsv(type) {
    try {
      const csv = await financeApi.exportCsv(token, yearId, type);
      const blob = new Blob([csv], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `finance-${type || 'ledger'}.csv`; a.click();
      URL.revokeObjectURL(url);
    } catch (e) { setFlash(e.message); }
  }
  async function downloadStatement() {
    setDlStmt(true); setFlash('');
    try {
      const blob = await financeApi.statementXlsx(token, yearId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'financial-statement.xlsx';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) { setFlash(e.message || 'Could not generate the statement.'); }
    finally { setDlStmt(false); }
  }
  async function downloadVideoXlsx() {
    setDlVideo(true);
    try {
      const blob = await videoApi.collectionsXlsx(token, yearId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'video-collections.xlsx';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) { setFlash(e.message || 'Could not generate the Excel.'); }
    finally { setDlVideo(false); }
  }
  async function delIncome(id) { try { await financeApi.deleteIncome(token, id); loadAll(yearId); } catch (e) { setFlash(e.message); } }
  async function delExpense(id) { try { await financeApi.deleteExpense(token, id); loadAll(yearId); } catch (e) { setFlash(e.message); } }

  const input = 'rounded-md border border-slate-300 px-2.5 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300';

  if (loading) return <AdminLayout title="Finance"><PageLoader label="Loading finance…" /></AdminLayout>;

  return (
    <AdminLayout title="Finance" subtitle="Income and expenses for the active year.">
      {flash && <div className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{flash}</div>}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card><div className="flex items-center gap-3"><TrendingUp className="text-green-600" size={22} /><div><div className="text-lg font-bold text-navy-800">{money(summary?.totalCashIncome)}</div><div className="text-xs text-slate-500">Cash income</div></div></div></Card>
        <Card><div className="flex items-center gap-3"><Gift className="text-gold-600" size={22} /><div><div className="text-lg font-bold text-navy-800">{money(summary?.totalInKind)}</div><div className="text-xs text-slate-500">In-kind value</div></div></div></Card>
        <Card><div className="flex items-center gap-3"><TrendingDown className="text-red-600" size={22} /><div><div className="text-lg font-bold text-navy-800">{money(summary?.totalExpenses)}</div><div className="text-xs text-slate-500">Total expenses</div></div></div></Card>
        <Card><div className="flex items-center gap-3"><Wallet className="text-navy-600" size={22} /><div><div className={`text-lg font-bold ${Number(summary?.net) < 0 ? 'text-red-600' : 'text-navy-800'}`}>{money(summary?.net)}</div><div className="text-xs text-slate-500">Cash balance</div></div></div></Card>
      </div>
      {summary && (
        <p className="mb-3 text-xs text-slate-500">
          Cash income = {money(summary.registrationFees)} confirmed registration fees (from Payments) + {money(summary.videoIncome)} video-recording collections + {money(summary.otherCashIncome)} other cash entered below. In-kind is tracked at value only and does not affect the cash balance.
        </p>
      )}

      {summary && (
        <Card className="mb-4">
          <h2 className="mb-2 text-sm font-semibold text-navy-800">Registrations received (confirmed payments)</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-xs text-slate-500">KCA office (cash)</div>
              <div className="text-base font-bold text-navy-800">{money(summary.registrationFeesByMethod?.cash)}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-xs text-slate-500">BenefitPay</div>
              <div className="text-base font-bold text-navy-800">{money(summary.registrationFeesByMethod?.benefitpay)}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-xs text-slate-500">Bank transfer</div>
              <div className="text-base font-bold text-navy-800">{money(summary.registrationFeesByMethod?.bank_transfer)}</div>
            </div>
            <div className="rounded-lg border border-navy-200 bg-navy-50 px-3 py-2">
              <div className="text-xs text-navy-600">Total registrations</div>
              <div className="text-base font-bold text-navy-800">{money(summary.registrationFees)}</div>
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-400">Confirmed payments only — this total is the registration-fee portion of cash income above.</p>
        </Card>
      )}

      {videoFin && videoFin.count > 0 && (
        <Card className="mb-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-navy-800">Video recording collections</h2>
            <Button variant="outline" size="sm" icon={Download} loading={dlVideo} onClick={downloadVideoXlsx}>Excel (with amounts)</Button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-xs text-slate-500">Cash</div>
              <div className="text-base font-bold text-navy-800">{money(videoFin.byMethod?.cash)}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-xs text-slate-500">BenefitPay</div>
              <div className="text-base font-bold text-navy-800">{money(videoFin.byMethod?.benefitpay)}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-xs text-slate-500">Videos</div>
              <div className="text-base font-bold text-navy-800">{videoFin.count}</div>
            </div>
            <div className="rounded-lg border border-navy-200 bg-navy-50 px-3 py-2">
              <div className="text-xs text-navy-600">Total video</div>
              <div className="text-base font-bold text-navy-800">{money(videoFin.total)}</div>
            </div>
          </div>
          {videoFin.byCollector?.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-2 py-1">Collected by</th>
                    <th className="px-2 py-1 text-right">Cash</th>
                    <th className="px-2 py-1 text-right">BenefitPay</th>
                    <th className="px-2 py-1 text-right">Videos</th>
                    <th className="px-2 py-1 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {videoFin.byCollector.map((c, idx) => (
                    <tr key={idx}>
                      <td className="px-2 py-1 font-medium text-slate-700">{c.collector}</td>
                      <td className="px-2 py-1 text-right">{money(c.cash)}</td>
                      <td className="px-2 py-1 text-right">{money(c.benefitpay)}</td>
                      <td className="px-2 py-1 text-right">{c.count}</td>
                      <td className="px-2 py-1 text-right font-semibold text-navy-800">{money(c.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-2 text-xs text-slate-400">Computed from Event Day video opt-ins — included in cash income above. Cash collections are shown by the coordinator who took the money.</p>
        </Card>
      )}

      <div className="mb-2 flex flex-wrap justify-end gap-2">
        <Button variant="gold" icon={Download} loading={dlStmt} onClick={downloadStatement}>Financial Statement (Excel)</Button>
        <Button variant="outline" icon={Download} onClick={() => exportCsv('income')}>Income CSV</Button>
        <Button variant="outline" icon={Download} onClick={() => exportCsv('expenses')}>Expenses CSV</Button>
        <Button variant="outline" icon={Download} onClick={() => exportCsv()}>Ledger CSV</Button>
        <Button variant="outline" icon={RefreshCw} onClick={() => loadAll(yearId)}>Refresh</Button>
      </div>

      {/* INCOME */}
      <Card className="mb-4">
        <h2 className="mb-2 text-sm font-semibold text-navy-800">Income</h2>
        <form onSubmit={addIncome} className="mb-3 flex flex-wrap items-end gap-2">
          <select value={inc.kind} onChange={(e) => setInc({ ...inc, kind: e.target.value })} className={input} title="Cash or in-kind sponsorship">
            <option value="cash">Cash</option>
            <option value="in_kind">In-kind</option>
          </select>
          <input value={inc.source} onChange={(e) => setInc({ ...inc, source: e.target.value })} placeholder={inc.kind === 'in_kind' ? 'Sponsor name' : 'Source (e.g. Entry fees)'} className={`${input} flex-1 min-w-[9rem]`} />
          {inc.kind === 'in_kind' && (
            <input value={inc.item} onChange={(e) => setInc({ ...inc, item: e.target.value })} placeholder="Item (e.g. Drinking water)" className={`${input} flex-1 min-w-[9rem]`} />
          )}
          <input value={inc.amount} onChange={(e) => setInc({ ...inc, amount: e.target.value })} type="number" step="0.001" min="0" placeholder={inc.kind === 'in_kind' ? 'Value' : 'Amount'} className={`${input} w-28`} />
          <input value={inc.date} onChange={(e) => setInc({ ...inc, date: e.target.value })} type="date" className={input} />
          <input value={inc.notes} onChange={(e) => setInc({ ...inc, notes: e.target.value })} placeholder="Notes" className={`${input} flex-1 min-w-[7rem]`} />
          <Button type="submit" variant="primary" icon={Plus}>Add</Button>
        </form>
        {inc.kind === 'in_kind' && <p className="mb-2 -mt-1 text-xs text-gold-700">In-kind: enter the equivalent dinar value of the goods/services (no cash changes hands).</p>}
        {income.length === 0 ? <p className="text-sm text-slate-400">No income entries yet.</p>
          : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1 text-left">Date</th><th className="px-2 py-1 text-left">Source</th><th className="px-2 py-1 text-right">Amount</th><th className="px-2 py-1 text-left">Notes</th><th></th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {income.map((r) => (
                    <tr key={r.id}>
                      <td className="px-2 py-1 text-slate-500">{String(r.date).slice(0, 10)}</td>
                      <td className="px-2 py-1 font-medium">
                        {r.source}
                        {r.kind === 'in_kind' && <span className="ml-2 rounded bg-gold-100 px-1.5 py-0.5 text-[10px] font-medium text-gold-700">in-kind{r.item ? `: ${r.item}` : ''}</span>}
                      </td>
                      <td className={`px-2 py-1 text-right ${r.kind === 'in_kind' ? 'text-gold-700' : 'text-green-700'}`}>{money(r.amount)}</td>
                      <td className="px-2 py-1 text-slate-500">{r.notes || ''}</td>
                      <td className="px-2 py-1 text-right"><button onClick={() => delIncome(r.id)} className="text-slate-400 hover:text-red-600" title="Delete"><Trash2 size={15} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>

      {/* EXPENSES */}
      <Card className="mb-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-navy-800">Expenses</h2>
        </div>
        <form onSubmit={addHead} className="mb-3 flex items-end gap-2">
          <input value={headName} onChange={(e) => setHeadName(e.target.value)} placeholder="New expense head (e.g. Trophies)" className={`${input} w-64`} />
          <Button type="submit" variant="outline" icon={Plus}>Add head</Button>
          {heads.length > 0 && <span className="text-xs text-slate-400">Heads: {heads.map((h) => h.name).join(', ')}</span>}
        </form>
        <form onSubmit={addExpense} className="mb-3 flex flex-wrap items-end gap-2">
          <select value={exp.expense_head_id} onChange={(e) => setExp({ ...exp, expense_head_id: e.target.value })} className={input}>
            <option value="">Category…</option>
            {heads.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
          <input value={exp.amount} onChange={(e) => setExp({ ...exp, amount: e.target.value })} type="number" step="0.001" min="0" placeholder="Amount" className={`${input} w-28`} />
          <input value={exp.date} onChange={(e) => setExp({ ...exp, date: e.target.value })} type="date" className={input} />
          <input value={exp.vendor} onChange={(e) => setExp({ ...exp, vendor: e.target.value })} placeholder="Vendor" className={`${input} min-w-[8rem]`} />
          <input value={exp.notes} onChange={(e) => setExp({ ...exp, notes: e.target.value })} placeholder="Notes" className={`${input} flex-1 min-w-[8rem]`} />
          <Button type="submit" variant="primary" icon={Plus} disabled={!heads.length}>Add</Button>
        </form>
        {!heads.length && <p className="mb-2 text-xs text-amber-600">Add an expense head first before recording an expense.</p>}
        {expenses.length === 0 ? <p className="text-sm text-slate-400">No expense entries yet.</p>
          : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="text-xs uppercase text-slate-500"><tr><th className="px-2 py-1 text-left">Date</th><th className="px-2 py-1 text-left">Category</th><th className="px-2 py-1 text-left">Vendor</th><th className="px-2 py-1 text-right">Amount</th><th className="px-2 py-1 text-left">Notes</th><th></th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.map((r) => (
                    <tr key={r.id}>
                      <td className="px-2 py-1 text-slate-500">{String(r.date).slice(0, 10)}</td>
                      <td className="px-2 py-1 font-medium">{r.expense_head_name || '—'}</td>
                      <td className="px-2 py-1 text-slate-500">{r.vendor || ''}</td>
                      <td className="px-2 py-1 text-right text-red-700">{money(r.amount)}</td>
                      <td className="px-2 py-1 text-slate-500">{r.notes || ''}</td>
                      <td className="px-2 py-1 text-right"><button onClick={() => delExpense(r.id)} className="text-slate-400 hover:text-red-600" title="Delete"><Trash2 size={15} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>
    </AdminLayout>
  );
}
