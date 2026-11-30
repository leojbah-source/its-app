// src/pages/judging/Assignment.jsx
// Judging → Event assignment. ONE ROW per (schedule date, event, age group) —
// each age group of an event is judged separately, listed by date (events across
// different dates are not clubbed). Assign 3 judges per age group (expertise must
// match the category); briefing OTPs are sent per (event, age group). MC/Timer
// are assigned per event. Chairman/SuperAdmin only.
import { useEffect, useState, useCallback, useMemo } from 'react';
import { pickDefaultDate } from '../../utils/dates';
import { RefreshCw, UserPlus, KeyRound, Mic, Timer, Award, Search, X } from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { Card, Badge } from '../../components/ui/Card';
import Button from '../../components/ui/Button';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { PageLoader, ErrorBanner } from '../../components/ui/States';
import { useAuth } from '../../context/AuthContext';
import { judgesApi, eventStaffApi } from '../../api/client';

const rowKey = (r) => `${r.event_id}:${r.age_group_id}:${r.event_date}`;

export default function Assignment() {
  const { token } = useAuth();
  const [rows, setRows] = useState([]);
  const [dateFilter, setDateFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');
  const [sendingId, setSendingId] = useState(null);
  const [otpInfo, setOtpInfo] = useState(null);
  const [otpBusy, setOtpBusy] = useState(false);
  const [viewMode, setViewMode] = useState('group'); // 'group' | 'event'
  const [byEventRows, setByEventRows] = useState([]);
  const [eventQuery, setEventQuery] = useState('');
  const [candQuery, setCandQuery] = useState('');

  const [modalRow, setModalRow] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [modalErr, setModalErr] = useState('');
  const [mcEvent, setMcEvent] = useState(null);
  const [mcData, setMcData] = useState({ mc: [], timer: [] });
  const [mcUsers, setMcUsers] = useState([]);
  const [mcPick, setMcPick] = useState('');
  const [newMc, setNewMc] = useState({ full_name: '', email: '', password: '' });
  const [mcBusy, setMcBusy] = useState(false);
  const [mcMsg, setMcMsg] = useState('');
  const [staffRole, setStaffRole] = useState('MC');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [ea, be] = await Promise.all([
        judgesApi.eventAssignments(token),
        judgesApi.judgesByEvent(token).catch(() => []),
      ]);
      setRows(ea); setByEventRows(be);
    }
    catch (err) { setError(err.message || 'Failed to load assignments'); }
    finally { setLoading(false); }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const dates = useMemo(() => [...new Set(rows.map((r) => r.event_date))].sort(), [rows]);
  // Default to the first scheduled date so the page isn't 150+ rows on open.
  useEffect(() => { if (!dateFilter && dates.length) setDateFilter(pickDefaultDate(dates)); }, [dates, dateFilter]);
  const visibleRows = useMemo(() => (dateFilter ? rows.filter((r) => r.event_date === dateFilter) : rows), [rows, dateFilter]);

  async function openAssign(row) {
    if (row.results_published) return; // panel locked once results are published
    setModalRow(row); setModalErr(''); setCandidates([]); setCandQuery('');
    setSelected(new Set(row.judges.map((j) => j.judge_id)));
    try {
      const r = await judgesApi.candidates(token, row.event_id, row.age_group_id);
      const ids = new Set(r.candidates.map((c) => c.id));
      const extra = row.judges.filter((j) => !ids.has(j.judge_id))
        .map((j) => ({ id: j.judge_id, full_name: j.full_name, is_blacklisted: j.is_blacklisted, has_phone: j.has_phone, assigned: true, off_category: true }));
      setCandidates([...r.candidates, ...extra]);
    } catch (err) { setModalErr(err.message); }
  }

  const shownCandidates = useMemo(() => {
    const q = candQuery.trim().toLowerCase();
    return q ? candidates.filter((c) => (c.full_name || '').toLowerCase().includes(q)) : candidates;
  }, [candidates, candQuery]);

  function toggle(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  async function saveAssign() {
    if (!modalRow) return;
    setBusy(true); setModalErr('');
    const ev = modalRow;
    const asgMap = new Map(ev.judges.map((j) => [j.judge_id, j.assignment_id]));
    const currentIds = new Set(asgMap.keys());
    const toAssign = [...selected].filter((id) => !currentIds.has(id));
    const toRemove = [...currentIds].filter((id) => !selected.has(id));
    const base = { event_id: ev.event_id, age_group_id: ev.age_group_id };
    try {
      for (const id of toAssign) {
        try {
          await judgesApi.assign(token, { judge_id: id, ...base });
        } catch (err) {
          if (err.data?.requiresChairmanConfirmation
              && window.confirm(`${err.data.warning}\n\nAssign anyway?`)) {
            await judgesApi.assign(token, { judge_id: id, ...base, chairman_confirmed: true });
          } else throw err;
        }
      }
      for (const id of toRemove) await judgesApi.unassign(token, asgMap.get(id));
      setModalRow(null); setFlash('Judges updated.'); load();
    } catch (err) { setModalErr(err.message); }
    finally { setBusy(false); }
  }

  async function resetOtps() {
    if (!otpInfo?.codes?.length) { setOtpInfo(null); return; }
    if (!window.confirm('Reset (invalidate) the current login codes for these judges? They will need a new code to sign in.')) return;
    setOtpBusy(true);
    try {
      await Promise.all(otpInfo.codes.filter((c) => c.id).map((c) => judgesApi.resetOtp(token, c.id)));
      setFlash('OTPs reset. Send again to issue new codes.');
      setOtpInfo(null);
    } catch (err) { setFlash(err.message); }
    finally { setOtpBusy(false); }
  }

  async function sendOtps(row) {
    setSendingId(rowKey(row)); setFlash('');
    try {
      const r = await judgesApi.sendEventOtps(token, row.event_id, row.age_group_id);
      setOtpInfo({ event: `${row.event_code} · ${row.event_name} · ${row.age_group_code}`, ...r });
    } catch (err) { setFlash(err.message); }
    finally { setSendingId(null); }
  }

  async function openStaff(ev, role) {
    if (ev.results_published) return; // MC/Timer locked once results are published
    setMcEvent(ev); setStaffRole(role); setMcPick(''); setNewMc({ full_name: '', email: '', password: '' }); setMcMsg('');
    try { const [d, u] = await Promise.all([eventStaffApi.forEvent(token, ev.event_id, ev.age_group_id), eventStaffApi.users(token, role)]); setMcData(d); setMcUsers(u); }
    catch (e) { setMcMsg(e.message); }
  }
  async function assignMc() {
    if (!mcPick) return; setMcBusy(true);
    try { await eventStaffApi.assign(token, { role: staffRole, user_id: Number(mcPick), event_id: mcEvent.event_id, age_group_id: mcEvent.age_group_id });
      setMcData(await eventStaffApi.forEvent(token, mcEvent.event_id, mcEvent.age_group_id)); setMcPick(''); setMcMsg(`${staffRole} assigned.`); load(); }
    catch (e) { setMcMsg(e.message); } finally { setMcBusy(false); }
  }
  async function unassignMc(assignmentId) {
    try { await eventStaffApi.unassign(token, staffRole, assignmentId); setMcData(await eventStaffApi.forEvent(token, mcEvent.event_id, mcEvent.age_group_id)); setMcMsg('Removed.'); load(); }
    catch (e) { setMcMsg(e.message); }
  }
  async function createMc() {
    if (!newMc.full_name.trim() || !newMc.password) { setFlash('MC name and password are required.'); return; }
    setMcBusy(true);
    try { const u = await eventStaffApi.createUser(token, { ...newMc, role: staffRole });
      setMcUsers(await eventStaffApi.users(token, staffRole)); setMcPick(String(u.id)); setNewMc({ full_name: '', email: '', password: '' });
      setMcMsg(`${staffRole} "${u.full_name}" created — now click Assign.`); }
    catch (e) { setMcMsg(e.message); } finally { setMcBusy(false); }
  }

  const slot = (judges, i) => judges[i]?.full_name || <span className="text-slate-300">—</span>;

  return (
    <AdminLayout title="Event assignment"
      subtitle="Assign 3 judges per age group (matched to the event's category), then send their briefing OTPs. Each age group is a separate contest, listed by date."
      actions={
        <div className="flex items-center gap-2">
          <div className="flex overflow-hidden rounded-md border border-slate-300 text-sm">
            <button onClick={() => setViewMode('group')}
              className={`px-3 py-2 ${viewMode === 'group' ? 'bg-navy-700 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>By age group</button>
            <button onClick={() => setViewMode('event')}
              className={`px-3 py-2 ${viewMode === 'event' ? 'bg-navy-700 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>By event (who came)</button>
          </div>
          {viewMode === 'group' && (
            <select value={dateFilter} onChange={(e) => setDateFilter(e.target.value)}
              className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300">
              <option value="">All dates</option>
              {dates.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          <Button variant="outline" icon={RefreshCw} onClick={load}>Refresh</Button>
        </div>
      }>

      {flash && <div className="mb-3 rounded-md border border-navy-200 bg-navy-50 px-3 py-2 text-sm text-navy-700">{flash}</div>}

      <Card className="p-0 overflow-hidden">
        {loading ? <div className="p-6"><PageLoader label="Loading assignments…" /></div>
          : error ? <div className="p-6"><ErrorBanner message={error} onRetry={load} /></div>
          : viewMode === 'event' ? <ByEvent rows={byEventRows} query={eventQuery} setQuery={setEventQuery} />
          : rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-400">No scheduled events yet — generate the schedule first.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1080px] text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Date</th>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">Venue</th>
                    <th className="px-3 py-2">Event</th>
                    <th className="px-3 py-2">Age group</th>
                    <th className="px-3 py-2">Entries</th>
                    <th className="px-3 py-2">Judge 1</th>
                    <th className="px-3 py-2">Judge 2</th>
                    <th className="px-3 py-2">Judge 3</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleRows.length === 0 && (
                    <tr><td colSpan={10} className="px-3 py-8 text-center text-sm text-slate-400">No events scheduled on {dateFilter || 'this selection'}.</td></tr>
                  )}
                  {visibleRows.map((ev) => (
                    <tr key={rowKey(ev)} className="hover:bg-slate-50 align-top">
                      <td className="px-3 py-2 whitespace-nowrap text-xs text-slate-600">
                        {ev.event_date}
                        {!ev.published && <span className="ml-1 text-[10px] text-amber-600">(draft)</span>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-mono text-xs text-slate-600">{ev.start_time || '—'}</td>
                      <td className="px-3 py-2 text-xs text-slate-600">{ev.venue || '—'}</td>
                      <td className="px-3 py-2">
                        <div>
                          <span className="font-mono text-xs text-navy-700 mr-1.5">{ev.event_code}</span>
                          <span className="font-medium text-slate-800">{ev.event_name}</span>
                        </div>
                        <div className="text-[11px] text-slate-400">{ev.category_name || '—'}</div>
                      </td>
                      <td className="px-3 py-2">
                        <span className="rounded bg-navy-50 px-1.5 py-0.5 text-xs font-semibold text-navy-700">{ev.age_group_code}</span>
                        <Badge tone={ev.judges.length === 3 ? 'success' : ev.judges.length > 3 ? 'gold' : 'slate'} className="ml-2">{ev.judges.length}/3</Badge>
                        {ev.results_published && <span className="ml-2 inline-flex items-center gap-0.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700" title="Results published — assignments are locked">🔒 Published</span>}
                      </td>
                      <td className="px-3 py-2"><Badge tone="navy">{ev.entries ?? 0}</Badge></td>
                      <td className="px-3 py-2 text-xs">{slot(ev.judges, 0)}</td>
                      <td className="px-3 py-2 text-xs">{slot(ev.judges, 1)}</td>
                      <td className="px-3 py-2 text-xs">
                        {slot(ev.judges, 2)}
                        {ev.judges.length > 3 && <span className="ml-1 text-[10px] text-slate-400">+{ev.judges.length - 3}</span>}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <Button size="sm" variant="outline" icon={UserPlus} disabled={ev.results_published} onClick={() => openAssign(ev)}
                            title={ev.results_published ? 'Results published — assignments locked' : 'Assign judges'}>Assign</Button>
                          <Button size="sm" variant="ghost" icon={KeyRound} loading={sendingId === rowKey(ev)}
                            disabled={ev.judges.length === 0} onClick={() => sendOtps(ev)} title="Send briefing OTPs to this group's judges">OTP</Button>
                          <Button size="sm" variant="ghost" icon={Award} disabled={ev.judges.length === 0}
                            onClick={() => window.open(`/admin/judging/judge-certificates/${ev.event_id}`, '_blank')}
                            title="Print appreciation certificates for this event's judges">Cert</Button>
                          <Button size="sm" variant={ev.mc_name ? 'gold' : 'ghost'} icon={Mic} disabled={ev.results_published} onClick={() => openStaff(ev, 'MC')}
                            title={ev.results_published ? 'Results published — locked' : ev.mc_name ? `MC: ${ev.mc_name}` : 'Assign an MC to this event'}>{ev.mc_name ? 'MC ✓' : 'MC'}</Button>
                          <Button size="sm" variant={ev.timer_name ? 'gold' : 'ghost'} icon={Timer} disabled={ev.results_published} onClick={() => openStaff(ev, 'Timer')}
                            title={ev.results_published ? 'Results published — locked' : ev.timer_name ? `Timer: ${ev.timer_name}` : 'Assign a Timer to this event'}>{ev.timer_name ? 'Timer ✓' : 'Timer'}</Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>

      <ConfirmDialog
        open={!!modalRow}
        title={modalRow ? `Judges — ${modalRow.event_code} ${modalRow.event_name} · ${modalRow.age_group_code}` : ''}
        description={modalRow ? `${modalRow.event_date} · Category: ${modalRow.category_name || '—'}. Showing judges whose expertise matches; pick 3 for this age group.` : ''}
        confirmLabel="Save" variant="primary" loading={busy}
        onCancel={() => setModalRow(null)} onConfirm={saveAssign}>
        <div className="relative mb-2">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={candQuery} onChange={(e) => setCandQuery(e.target.value)} placeholder="Search judge by name…"
            className="w-full rounded-md border border-slate-200 py-1.5 pl-8 pr-2 text-sm outline-none focus:border-navy-400" />
        </div>
        <div className="max-h-72 overflow-y-auto rounded-md border border-slate-200 divide-y divide-slate-100">
          {candidates.length === 0 && (
            <p className="px-3 py-4 text-xs text-slate-400">
              No judges have this category in their expertise. Add it on the Judges page first.
            </p>
          )}
          {candidates.length > 0 && shownCandidates.length === 0 && (
            <p className="px-3 py-4 text-xs text-slate-400">No judge matches “{candQuery}”.</p>
          )}
          {shownCandidates.map((c) => (
            <label key={c.id} className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-slate-50 cursor-pointer">
              <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)}
                className="h-4 w-4 rounded border-slate-300" />
              <span className="flex-1 text-slate-800">{c.full_name}</span>
              {c.off_category && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">off-category</span>}
              {c.is_blacklisted && <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] text-red-600">blacklisted</span>}
              {!c.has_phone && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700">no phone</span>}
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-500">{selected.size} selected · 3 per age group recommended.</p>
        {modalErr && <p className="mt-1 text-xs text-red-600">{modalErr}</p>}
      </ConfirmDialog>

      {otpInfo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOtpInfo(null)}>
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-navy-900">Judge OTPs — {otpInfo.event}</h3>
            <p className="mt-1 text-xs text-slate-500">
              {otpInfo.delivered > 0 ? `${otpInfo.delivered} sent via WhatsApp automatically. ` : 'WhatsApp API not configured. '}
              The code is shown next to each judge so you can read it out or share it manually.
            </p>
            {otpInfo.deferred && (
              <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-700">
                Deferred-judging event — these codes do not expire and stay valid until you resend or reset them.
              </p>
            )}
            <div className="mt-3 divide-y divide-slate-100 rounded-md border border-slate-200">
              {(otpInfo.links || []).map((l) => {
                const code = (otpInfo.codes || []).find((d) => d.name === l.name)?.code;
                return (
                  <div key={l.phone} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <div>
                      <div className="font-medium text-slate-800">{l.name}</div>
                      <div className="text-xs text-slate-500">{l.phone}{l.delivered ? ' · sent ✓' : ''}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      {code && (
                        <span className="rounded-md border border-navy-200 bg-navy-50 px-2 py-1 font-mono text-base font-bold tracking-widest text-navy-800">{code}</span>
                      )}
                      {l.url && (
                        <a href={l.url} target="_blank" rel="noreferrer"
                          className="rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700">Open WhatsApp</a>
                      )}
                    </div>
                  </div>
                );
              })}
              {(!otpInfo.links || otpInfo.links.length === 0) && <p className="px-3 py-3 text-xs text-slate-400">No judges with a phone number.</p>}
            </div>
            {otpInfo.skipped?.length > 0 && (
              <p className="mt-2 text-xs text-amber-600">No phone on file: {otpInfo.skipped.join(', ')}</p>
            )}
            <div className="mt-4 flex items-center justify-between">
              <button onClick={resetOtps} disabled={otpBusy}
                className="rounded-md border border-red-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50">
                {otpBusy ? 'Resetting…' : 'Reset these OTPs'}
              </button>
              <button onClick={() => setOtpInfo(null)} className="rounded-md border border-slate-300 px-4 py-1.5 text-sm">Done</button>
            </div>
          </div>
        </div>
      )}
      {mcEvent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setMcEvent(null)}>
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-navy-900">{staffRole} — {mcEvent.event_code} {mcEvent.event_name} · {mcEvent.age_group_code}</h3>
            <p className="mt-0.5 text-xs text-slate-500">Assigned for this age group. Assign the same person to another group if they cover it too.</p>
            {mcMsg && <p className="mt-2 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-700">{mcMsg}</p>}
            <div className="mt-3">
              <p className="mb-1 text-xs font-medium text-slate-500">Assigned {staffRole}</p>
              {(staffRole === 'MC' ? mcData.mc : mcData.timer).length === 0 ? <p className="text-sm text-slate-400">None yet.</p> : (staffRole === 'MC' ? mcData.mc : mcData.timer).map((m) => (
                <div key={m.assignment_id} className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-1.5 text-sm">
                  <span>{m.full_name}{m.email ? ` · ${m.email}` : ''}</span>
                  <button onClick={() => unassignMc(m.assignment_id)} className="text-xs text-red-600 hover:underline">Remove</button>
                </div>))}
            </div>
            <div className="mt-3 flex items-center gap-2">
              <select value={mcPick} onChange={(e) => setMcPick(e.target.value)} className="flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm">
                <option value="">Pick an existing {staffRole}…</option>
                {mcUsers.map((u) => <option key={u.id} value={u.id}>{u.full_name}{u.email ? ` · ${u.email}` : ''}</option>)}
              </select>
              <button onClick={assignMc} disabled={!mcPick || mcBusy} className="rounded-md bg-navy-600 px-3 py-1.5 text-sm text-white disabled:bg-navy-300">Assign</button>
            </div>
            <div className="mt-4 border-t border-slate-100 pt-3">
              <p className="mb-1 text-xs font-medium text-slate-500">Or create a new {staffRole} account (they log in with email + password)</p>
              <div className="space-y-2">
                <input value={newMc.full_name} onChange={(e) => setNewMc({ ...newMc, full_name: e.target.value })} placeholder="Full name" className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
                <input value={newMc.email} onChange={(e) => setNewMc({ ...newMc, email: e.target.value })} placeholder="Email (used to log in)" className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
                <input value={newMc.password} onChange={(e) => setNewMc({ ...newMc, password: e.target.value })} placeholder="Password" className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
                <button onClick={createMc} disabled={mcBusy} className="rounded-md border border-navy-300 px-3 py-1.5 text-sm text-navy-700 disabled:opacity-50">Create {staffRole}</button>
              </div>
            </div>
            <div className="mt-4 text-right"><button onClick={() => setMcEvent(null)} className="rounded-md border border-slate-300 px-4 py-1.5 text-sm">Done</button></div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}

function ByEvent({ rows, query, setQuery }) {
  const [judgeQ, setJudgeQ] = useState('');
  const q = query.trim().toLowerCase();
  const jq = judgeQ.trim().toLowerCase();

  // All judge names across the assignments, for the filter dropdown.
  const judgeNames = useMemo(() => {
    const set = new Set();
    rows.forEach((ev) => ev.judges.forEach((j) => j.full_name && set.add(j.full_name)));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [rows]);

  let list = q
    ? rows.filter((ev) => `${ev.event_code} ${ev.event_name} ${ev.category_name || ''}`.toLowerCase().includes(q))
    : rows;
  if (jq) list = list.filter((ev) => ev.judges.some((j) => (j.full_name || '').toLowerCase().includes(jq)));

  // Summary for the chosen judge (across ALL events, not just the event-search subset).
  const judgeStats = useMemo(() => {
    if (!jq) return null;
    const evs = rows.filter((ev) => ev.judges.some((j) => (j.full_name || '').toLowerCase().includes(jq)));
    if (evs.length === 0) return null;
    const came = evs.filter((ev) => ev.judges.some((j) => (j.full_name || '').toLowerCase().includes(jq) && j.came)).length;
    const name = (evs[0].judges.find((j) => (j.full_name || '').toLowerCase().includes(jq)) || {}).full_name || judgeQ.trim();
    return { name, total: evs.length, came };
  }, [rows, jq, judgeQ]);

  return (
    <div className="p-4">
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search an event…"
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm outline-none focus:border-navy-400" />
        </div>
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={judgeQ} onChange={(e) => setJudgeQ(e.target.value)} list="byevent-judge-names" placeholder="Filter by judge…"
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-8 text-sm outline-none focus:border-navy-400" />
          {judgeQ && (
            <button type="button" onClick={() => setJudgeQ('')} title="Clear"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"><X size={15} /></button>
          )}
          <datalist id="byevent-judge-names">{judgeNames.map((n) => <option key={n} value={n} />)}</datalist>
        </div>
      </div>

      {judgeStats && (
        <div className="mb-3 rounded-lg border border-navy-100 bg-navy-50/60 px-3 py-2 text-xs text-navy-800">
          <span className="font-semibold">{judgeStats.name}</span> is assigned to {judgeStats.total} event{judgeStats.total === 1 ? '' : 's'} — took part in {judgeStats.came} of them.
        </div>
      )}

      {rows.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">No judges assigned to any event yet.</p>
        : list.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">No event matches your filter.</p>
        : (
          <div className="divide-y divide-slate-100">
            {list.map((ev) => (
              <div key={ev.event_id} className="py-3">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs text-navy-600">{ev.event_code}</span>
                  <span className="font-medium text-slate-800">{ev.event_name}</span>
                  {ev.category_name && <span className="text-xs text-slate-400">{ev.category_name}</span>}
                  <span className="ml-auto text-xs text-slate-500">{ev.came_count} of {ev.total_count} came</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {ev.judges.map((j) => {
                    const match = jq && (j.full_name || '').toLowerCase().includes(jq);
                    return (
                    <span key={j.judge_id}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs ${j.came ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-slate-100 text-slate-500'} ${jq && !match ? 'opacity-40' : ''} ${match ? 'ring-2 ring-navy-300' : ''}`}
                      title={j.came ? `Took part · groups ${j.age_groups || '—'}` : `Assigned, no activity recorded · groups ${j.age_groups || '—'}`}>
                      {j.came ? '✓' : '○'} {j.full_name}
                      {j.age_groups && <span className="text-[10px] opacity-70">({j.age_groups})</span>}
                    </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      <p className="mt-3 text-[11px] text-slate-400">✓ came = agreed the weightages, entered scores, finished scoring, or agreed the result. ○ = assigned but no activity recorded yet.</p>
    </div>
  );
}
