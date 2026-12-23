// src/pages/Payments.jsx
// Accountant / Chairman / Admin: verify parent payments (confirm or reject) and
// process refunds from withdrawn events. Confirming a payment is what finally
// clears a participant's balance; rejecting frees a bad/duplicate submission.
import { useEffect, useState, useCallback, useMemo } from 'react';
import { RefreshCw, Check, X, Wallet, Undo2, ExternalLink, Download, Plus, ChevronRight } from 'lucide-react';
import AdminLayout from '../components/layout/AdminLayout';
import { Card, Badge } from '../components/ui/Card';
import Button from '../components/ui/Button';
import { PageLoader } from '../components/ui/States';
import { useAuth } from '../context/AuthContext';
import { paymentsApi, yearConfigApi, API_BASE } from '../api/client';

const money = (v) => `BD ${Number(v || 0).toFixed(3)}`;
const asset = (u) => (!u ? null : /^https?:\/\//.test(u) ? u : `${API_BASE}${u}`);
const METHOD = { cash: 'Cash', benefitpay: 'BenefitPay', bank_transfer: 'Bank transfer' };
const tone = (s) => (s === 'confirmed' ? 'success' : s === 'rejected' ? 'danger' : 'gold');
// Compact local date+time (Bahrain browser time), e.g. "22 Sep, 14:14".
const dt = (v) => {
  if (!v) return '—';
  const d = new Date(v);
  return isNaN(d) ? '—' : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export default function Payments() {
  const { token } = useAuth();
  const [yearId, setYearId] = useState(null);
  const [tab, setTab] = useState('payments');
  const [status, setStatus] = useState('pending');
  const [q, setQ] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [nr, setNr] = useState({ payee_name: '', amount: '', method: 'cash', reason: '', refunded_at: '' });
  const [refSearch, setRefSearch] = useState('');
  const [refGroup, setRefGroup] = useState('');
  const [expanded, setExpanded] = useState({});
  const [cm, setCm] = useState(null); // confirm-refund modal: { mode:'single'|'all', ... }
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [flash, setFlash] = useState('');

  const load = useCallback(async (yId, t, st, query) => {
    setLoading(true); setFlash('');
    try {
      if (t === 'payments') setRows(await paymentsApi.list(token, { yearId: yId, status: st || undefined, q: query || undefined }));
      else setRows(await paymentsApi.refunds(token, { yearId: yId, status: st || undefined }));
    } catch (e) { setFlash(e.message); }
    finally { setLoading(false); }
  }, [token]);

  useEffect(() => {
    yearConfigApi.get(token).then((cfg) => { setYearId(cfg.id); load(cfg.id, tab, status, q); })
      .catch((e) => { setFlash(e.message); setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  useEffect(() => { if (yearId) load(yearId, tab, status, q); /* eslint-disable-next-line */ }, [tab, status]);

  async function confirmPayment(r) {
    try { await paymentsApi.confirm(token, r.id); setFlash(`Confirmed ${money(r.amount)} for ${r.participant_name || 'participant'}.`); load(yearId, tab, status, q); }
    catch (e) { setFlash(e.message); }
  }
  async function rejectPayment(r) {
    const reason = window.prompt(`Reject ${money(r.amount)} for ${r.participant_name || 'participant'} — reason (the parent is notified to resubmit):`, '');
    if (reason == null || !reason.trim()) return;
    try { await paymentsApi.reject(token, r.id, reason.trim()); setFlash('Payment rejected.'); load(yearId, tab, status, q); }
    catch (e) { setFlash(e.message); }
  }
  // Patch a refund row in place so the view does not jump to the top on reload.
  const patchRefund = (id, changes) => setRows((rs) => rs.map((x) => (x.id === id ? { ...x, ...changes } : x)));

  function confirmRefund(r) {
    setCm({ mode: 'single', refund: r, amount: String(r.original_amount ?? r.refund_amount ?? ''), method: r.method || 'cash', refunded_at: '' });
  }
  async function addRefund(e) {
    e.preventDefault();
    if (!nr.payee_name.trim() || !(Number(nr.amount) > 0) || !nr.reason.trim()) { setFlash('Enter a name, a positive amount and a reason.'); return; }
    try {
      await paymentsApi.refundCreate(token, { year_id: yearId, payee_name: nr.payee_name.trim(), amount: Number(nr.amount), method: nr.method, reason: nr.reason.trim(), refunded_at: nr.refunded_at || undefined });
      setFlash(`Refund of ${money(nr.amount)} recorded for ${nr.payee_name.trim()}.`);
      setNr({ payee_name: '', amount: '', method: 'cash', reason: '', refunded_at: '' });
      setShowAdd(false); setStatus(''); load(yearId, 'refunds', '', q);
    } catch (err) { setFlash(err.message || 'Could not record the refund.'); }
  }
  async function rejectRefund(r) {
    if (!window.confirm(`Reject the refund request for ${r.participant_name}?`)) return;
    try { await paymentsApi.refundReject(token, r.id); patchRefund(r.id, { status: 'rejected' }); setFlash('Refund rejected.'); }
    catch (e) { setFlash(e.message); }
  }
  async function reopenRefund(r) {
    if (!window.confirm(`Undo this ${r.status} refund for ${r.participant_name} and set it back to pending? You can then reject or re-confirm it.`)) return;
    try { await paymentsApi.refundReopen(token, r.id); patchRefund(r.id, { status: 'pending', refunded_at: null }); setFlash('Refund reopened \u2014 now pending.'); }
    catch (e) { setFlash(e.message || 'Could not reopen the refund.'); }
  }

  function confirmAllFor(g) {
    const pend = g.items.filter((r) => r.status === 'pending');
    if (!pend.length) return;
    setCm({ mode: 'all', group: g, items: pend, method: 'cash', refunded_at: '' });
  }

  async function submitConfirm(e) {
    e.preventDefault();
    if (!cm) return;
    try {
      const when = cm.refunded_at || new Date().toISOString().slice(0, 10);
      if (cm.mode === 'single') {
        if (!(Number(cm.amount) > 0)) { setFlash('Enter a positive amount.'); return; }
        await paymentsApi.refundConfirm(token, cm.refund.id, { refund_amount: Number(cm.amount), method: cm.method, refunded_at: cm.refunded_at || undefined });
        patchRefund(cm.refund.id, { status: 'confirmed', refund_amount: Number(cm.amount), method: cm.method, refunded_at: when });
        setFlash(`Refund of ${money(cm.amount)} confirmed for ${cm.refund.participant_name}.`);
      } else {
        for (const r of cm.items) {
          // eslint-disable-next-line no-await-in-loop
          await paymentsApi.refundConfirm(token, r.id, { refund_amount: Number(r.refund_amount ?? r.original_amount), method: cm.method, refunded_at: cm.refunded_at || undefined });
          patchRefund(r.id, { status: 'confirmed', method: cm.method, refunded_at: when });
        }
        setFlash(`Confirmed ${cm.items.length} refund(s) for ${cm.group.name}.`);
      }
      setCm(null);
    } catch (err) { setFlash(err.message || 'Could not confirm the refund.'); }
  }
  async function downloadRefunds() {
    try {
      const blob = await paymentsApi.refundsExport(token, yearId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'refunds-report.csv';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) { setFlash(e.message || 'Could not download the refunds report.'); }
  }

  const sel = 'rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300';
  const TabBtn = ({ id, icon: Icon, label }) => (
    <button onClick={() => { setTab(id); setStatus('pending'); }}
      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium ${tab === id ? 'bg-navy-600 text-white' : 'border border-slate-200 bg-white text-slate-600'}`}>
      <Icon size={15} /> {label}
    </button>
  );

  const refundGroupOptions = useMemo(() => [...new Set(rows.map((r) => r.age_group_label).filter(Boolean))].sort(), [rows]);
  const refundGroups = useMemo(() => {
    const term = refSearch.trim().toLowerCase();
    const filtered = rows.filter((r) => {
      if (refGroup && (r.age_group_label || '') !== refGroup) return false;
      if (!term) return true;
      return [r.participant_name, r.age_group_label, r.events_withdrawn, r.reason]
        .some((x) => String(x || '').toLowerCase().includes(term));
    });
    const map = new Map();
    for (const r of filtered) {
      const key = r.participant_id != null ? `p${r.participant_id}` : `n:${String(r.participant_name || '').toLowerCase()}`;
      if (!map.has(key)) map.set(key, { key, name: r.participant_name, cpr: r.cpr_number, age_group_label: r.age_group_label, ag_sort: r.ag_sort, items: [], total: 0, pending: 0 });
      const g = map.get(key);
      g.items.push(r);
      g.total += Number(r.refund_amount ?? r.original_amount ?? 0);
      if (r.status === 'pending') g.pending += 1;
    }
    return [...map.values()].sort((a, b) => (a.ag_sort ?? 99) - (b.ag_sort ?? 99) || String(a.name).localeCompare(String(b.name)));
  }, [rows, refSearch, refGroup]);

  return (
    <AdminLayout title="Payments & Refunds" subtitle="Verify parent payments and process refunds. Confirming a payment clears the balance.">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <TabBtn id="payments" icon={Wallet} label="Payments" />
        <TabBtn id="refunds" icon={Undo2} label="Refunds" />
        <div className="flex-1" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} className={sel}>
          <option value="pending">Pending</option>
          <option value="confirmed">Confirmed</option>
          <option value="rejected">Rejected</option>
          <option value="">All</option>
        </select>
        {tab === 'payments' && (
          <form onSubmit={(e) => { e.preventDefault(); load(yearId, tab, status, q); }}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name / CPR" className={sel} />
          </form>
        )}
        {tab === 'refunds' && (
          <>
            <Button variant="primary" icon={Plus} onClick={() => setShowAdd((v) => !v)}>Add refund</Button>
            <Button variant="outline" icon={Download} onClick={downloadRefunds}>Download report</Button>
          </>
        )}
        <Button variant="outline" icon={RefreshCw} onClick={() => load(yearId, tab, status, q)}>Refresh</Button>
      </div>

      {tab === 'refunds' && showAdd && (
        <Card className="mb-3">
          <form onSubmit={addRefund} className="flex flex-wrap items-end gap-3">
            <div className="min-w-[180px] flex-1"><label className="mb-1 block text-xs text-slate-500">Name (who is being refunded)</label>
              <input className={sel} value={nr.payee_name} onChange={(e) => setNr({ ...nr, payee_name: e.target.value })} placeholder="Participant / person name" /></div>
            <div><label className="mb-1 block text-xs text-slate-500">Amount (BD)</label>
              <input className={sel} type="number" step="0.001" min="0" value={nr.amount} onChange={(e) => setNr({ ...nr, amount: e.target.value })} /></div>
            <div><label className="mb-1 block text-xs text-slate-500">Method</label>
              <select className={sel} value={nr.method} onChange={(e) => setNr({ ...nr, method: e.target.value })}>
                <option value="cash">Cash</option><option value="benefitpay">BenefitPay</option><option value="bank_transfer">Bank transfer</option>
              </select></div>
            <div><label className="mb-1 block text-xs text-slate-500">Date</label>
              <input className={sel} type="date" value={nr.refunded_at} onChange={(e) => setNr({ ...nr, refunded_at: e.target.value })} /></div>
            <div className="min-w-[220px] flex-1"><label className="mb-1 block text-xs text-slate-500">Reason / note</label>
              <input className={sel} value={nr.reason} onChange={(e) => setNr({ ...nr, reason: e.target.value })} placeholder="Why this refund" /></div>
            <Button type="submit" variant="primary" icon={Plus}>Record</Button>
          </form>
          <p className="mt-2 text-[11px] text-slate-400">Records an additional refund (to anyone) as made. For refunds raised by a cancelled/withdrawn event, use Confirm in the list below — it pre-fills the default amount.</p>
        </Card>
      )}
      {cm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onClick={() => setCm(null)}>
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-semibold text-navy-800">
                {cm.mode === 'single' ? 'Confirm refund' : `Confirm all — ${cm.group.name}`}
              </h3>
              <button type="button" className="text-slate-400 hover:text-slate-600" onClick={() => setCm(null)}><X size={18} /></button>
            </div>
            <form onSubmit={submitConfirm} className="space-y-3">
              {cm.mode === 'single' ? (
                <>
                  <p className="text-sm text-slate-600">{cm.refund.participant_name}{cm.refund.age_group_label ? ` — ${cm.refund.age_group_label}` : ''}</p>
                  <div><label className="mb-1 block text-xs text-slate-500">Amount (BD)</label>
                    <input className={sel + ' w-full'} type="number" step="0.001" min="0" value={cm.amount} onChange={(e) => setCm({ ...cm, amount: e.target.value })} autoFocus /></div>
                </>
              ) : (
                <p className="text-sm text-slate-600">{cm.items.length} pending refund(s), total {money(cm.items.reduce((t, r) => t + Number(r.refund_amount ?? r.original_amount ?? 0), 0))}. Each keeps its own amount.</p>
              )}
              <div><label className="mb-1 block text-xs text-slate-500">Refund method</label>
                <select className={sel + ' w-full'} value={cm.method} onChange={(e) => setCm({ ...cm, method: e.target.value })}>
                  <option value="cash">Cash</option>
                  <option value="benefitpay">BenefitPay</option>
                  <option value="bank_transfer">Bank transfer</option>
                </select></div>
              <div><label className="mb-1 block text-xs text-slate-500">Date refunded <span className="text-slate-400">(optional — defaults to today)</span></label>
                <input className={sel + ' w-full'} type="date" value={cm.refunded_at} onChange={(e) => setCm({ ...cm, refunded_at: e.target.value })} /></div>
              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" onClick={() => setCm(null)}>Cancel</Button>
                <Button type="submit" variant="primary" icon={Check}>{cm.mode === 'single' ? 'Confirm refund' : `Confirm ${cm.items.length}`}</Button>
              </div>
            </form>
          </div>
        </div>
      )}
      {flash && <div className="mb-3 rounded-md border border-navy-200 bg-navy-50 px-3 py-2 text-sm text-navy-700">{flash}</div>}

      {loading ? <PageLoader label="Loading…" />
        : rows.length === 0 ? <Card><p className="py-8 text-center text-sm text-slate-400">Nothing here.</p></Card>
        : tab === 'payments' ? (
          <Card className="p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2 text-left">Registered</th>
                    <th className="px-3 py-2 text-left">Participant</th>
                    <th className="px-3 py-2 text-left">Parent</th>
                    <th className="px-3 py-2 text-left">Mobile</th>
                    <th className="px-2 py-2 text-right">Amount</th>
                    <th className="px-2 py-2 text-left">Method</th>
                    <th className="px-2 py-2 text-left">Reference / proof</th>
                    <th className="px-2 py-2 text-center">Status</th>
                    <th className="px-2 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 text-slate-500 text-xs whitespace-nowrap">{dt(r.created_at)}</td>
                      <td className="px-3 py-2">
                        <div className="font-medium text-slate-800">{r.participant_name || '—'}</div>
                        <div className="text-[11px] text-slate-400">{r.cpr_number}</div>
                        {!r.participant_id ? (
                          <span className="mt-0.5 inline-block rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700">No participant linked</span>
                        ) : !r.participant_confirmed_at ? (
                          <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700">Registration not completed</span>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-slate-600">{r.parent_name || '—'}</td>
                      <td className="px-3 py-2 text-slate-600 whitespace-nowrap font-mono text-xs">{r.guardian_phone || r.parent_phone || '—'}</td>
                      <td className="px-2 py-2 text-right font-semibold text-navy-800">{money(r.amount)}</td>
                      <td className="px-2 py-2 text-slate-600">{METHOD[r.method] || r.method}</td>
                      <td className="px-2 py-2 text-slate-500">
                        {r.reference || ''}
                        {asset(r.proof_url) && <a href={asset(r.proof_url)} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center gap-0.5 text-navy-600 hover:underline">proof <ExternalLink size={11} /></a>}
                      </td>
                      <td className="px-2 py-2 text-center"><Badge tone={tone(r.status)}>{r.status}</Badge></td>
                      <td className="px-2 py-2 text-right">
                        {r.status === 'pending' ? (
                          <div className="flex justify-end gap-1">
                            <Button variant="primary" icon={Check} onClick={() => confirmPayment(r)}>Confirm</Button>
                            <Button variant="outline" icon={X} onClick={() => rejectPayment(r)}>Reject</Button>
                          </div>
                        ) : <span className="text-[11px] text-slate-400">{r.confirmed_by_name ? `by ${r.confirmed_by_name}` : ''}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <input className={sel} value={refSearch} onChange={(e) => setRefSearch(e.target.value)} placeholder="Search name / reason / event" />
              <select className={sel} value={refGroup} onChange={(e) => setRefGroup(e.target.value)}>
                <option value="">All groups</option>
                {refundGroupOptions.map((gp) => <option key={gp} value={gp}>{gp}</option>)}
              </select>
              <span className="text-xs text-slate-400">{refundGroups.length} participant(s)</span>
            </div>
            {refundGroups.length === 0 ? (
              <Card><p className="py-8 text-center text-sm text-slate-400">No refunds match.</p></Card>
            ) : refundGroups.map((g) => (
              <Card key={g.key} className="mb-2 p-0 overflow-hidden">
                <div className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <button onClick={() => setExpanded((x) => ({ ...x, [g.key]: !x[g.key] }))} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                    <ChevronRight size={15} className={`shrink-0 text-slate-400 transition-transform ${expanded[g.key] ? 'rotate-90' : ''}`} />
                    <span className="truncate font-semibold text-slate-800">{g.name}</span>
                    {g.age_group_label && <Badge tone="navy">{g.age_group_label}</Badge>}
                    <span className="text-xs text-slate-400">{g.items.length} event(s)</span>
                  </button>
                  <div className="text-right">
                    <div className="text-base font-bold text-navy-800">{money(g.total)}</div>
                    <div className="text-[11px] text-slate-400">{g.pending} pending</div>
                  </div>
                  {g.pending > 0 && <Button variant="primary" icon={Check} onClick={() => confirmAllFor(g)}>Confirm all</Button>}
                </div>
                {expanded[g.key] && (
                  <div className="overflow-x-auto border-t border-slate-100">
                    <table className="min-w-full text-sm">
                      <thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr>
                        <th className="px-3 py-2 text-left">Event withdrawn</th>
                        <th className="px-2 py-2 text-left">Reason</th>
                        <th className="px-2 py-2 text-right">Refund</th>
                        <th className="px-2 py-2 text-center">Status</th>
                        <th className="px-2 py-2 text-right">Action</th>
                      </tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        {g.items.map((r) => (
                          <tr key={r.id}>
                            <td className="px-3 py-2 text-slate-600">{r.events_withdrawn}</td>
                            <td className="px-2 py-2 text-slate-500">{r.reason}</td>
                            <td className="px-2 py-2 text-right font-semibold text-navy-800">{r.refund_amount != null ? money(r.refund_amount) : '\u2014'}</td>
                            <td className="px-2 py-2 text-center"><Badge tone={tone(r.status)}>{r.status}</Badge></td>
                            <td className="px-2 py-2 text-right">{r.status === 'pending' ? (
                              <div className="flex justify-end gap-1">
                                <Button variant="primary" icon={Check} onClick={() => confirmRefund(r)}>Confirm</Button>
                                <Button variant="outline" icon={X} onClick={() => rejectRefund(r)}>Reject</Button>
                              </div>
                            ) : (
                              <Button variant="outline" icon={Undo2} onClick={() => reopenRefund(r)}>Undo</Button>
                            )}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            ))}
          </>
        )}
    </AdminLayout>
  );
}
