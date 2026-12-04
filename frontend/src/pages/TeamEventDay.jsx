// src/pages/TeamEventDay.jsx
// Team Event-Day — the team equivalent of the individual Event Day screen.
// Teams are NOT subdivided by age group: every team in the event appears in one
// list, alphabetical by name, with a single combined chest sequence. Teams are
// marked present/absent as a whole AND each member is marked individually, so
// the minimum squad is met, absentees are excluded from certificates/trophies,
// and a replacement can be recorded as an approved substitute. Judging is
// identical to individual events — the chest number represents the team.
import { useEffect, useState, useCallback, useMemo, Fragment } from 'react';
import { Users, ChevronDown, ChevronRight, RefreshCw, Hash, UserPlus, Sparkles, Clock, Shuffle, Trash2, Download, Lock, Video, X } from 'lucide-react';
import AdminLayout from '../components/layout/AdminLayout';
import { Card, Badge } from '../components/ui/Card';
import Button from '../components/ui/Button';
import { PageLoader } from '../components/ui/States';
import { useAuth } from '../context/AuthContext';
import { scheduleApi, chestApi, videoApi } from '../api/client';

const MARK_ROLES = ['SuperAdmin', 'Admin', 'Coordinator', 'Chairman', 'EventStaff'];
const MANUAL_ROLES = ['SuperAdmin', 'Chairman'];
const today = () => new Date().toISOString().slice(0, 10);

// Dramatized chest-number draw (projector-friendly) — mirrors the individual
// Event Day reveal.
function BigReveal({ item }) {
  const [on, setOn] = useState(false);
  useEffect(() => { setOn(false); const t = setTimeout(() => setOn(true), 30); return () => clearTimeout(t); }, [item.chest]);
  return (
    <div className={`flex flex-col items-center transition-all duration-500 ${on ? 'scale-100 opacity-100' : 'scale-50 opacity-0'}`}>
      <div className="mb-2 text-sm uppercase tracking-[0.3em] text-gold-400">Chest Number</div>
      <div className="font-mono font-black leading-none text-white" style={{ fontSize: 'clamp(4rem, 16vw, 12rem)' }}>{item.chest}</div>
      <div className="mt-4 text-center text-2xl font-semibold text-white md:text-4xl">{item.name}</div>
    </div>
  );
}
function DrawOverlay({ items, onClose }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (i >= items.length) return;
    const t = setTimeout(() => setI(i + 1), 1200);
    return () => clearTimeout(t);
  }, [i, items.length]);
  const current = i > 0 ? items[i - 1] : null;
  const done = i >= items.length;
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-navy-900/95 p-6 backdrop-blur">
      <div className="flex items-center gap-2 text-gold-300"><Sparkles size={18} /><span className="text-sm uppercase tracking-[0.3em]">Team Chest Draw</span></div>
      <div className="flex w-full flex-1 items-center justify-center">
        {current ? <BigReveal item={current} /> : <div className="text-xl text-white/70">Drawing…</div>}
      </div>
      <div className="flex max-h-40 flex-wrap justify-center gap-2 overflow-y-auto">
        {items.slice(0, i).map((it) => (
          <span key={it.chest} className="rounded-full bg-white/10 px-3 py-1 text-sm text-white">
            <span className="font-mono font-bold text-gold-300">{it.chest}</span> · {it.name}
          </span>
        ))}
      </div>
      <button onClick={onClose} className="mt-6 rounded-md bg-white/15 px-5 py-2 text-sm font-medium text-white hover:bg-white/25">
        {done ? 'Done' : 'Skip'}
      </button>
    </div>
  );
}

export default function TeamEventDay() {
  const { token, user } = useAuth();
  const canMark = MARK_ROLES.includes(user?.role);
  const canManual = MANUAL_ROLES.includes(user?.role);
  const isChairSuper = ['SuperAdmin', 'Chairman'].includes(user?.role);

  const [schedule, setSchedule] = useState([]);
  const [date, setDate] = useState(today());
  const [eventId, setEventId] = useState('');
  const [teams, setTeams] = useState([]);
  const [sizeMin, setSizeMin] = useState(5);
  const [locked, setLocked] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  const [loading, setLoading] = useState(false);
  const [flash, setFlash] = useState('');
  const [busy, setBusy] = useState(false);
  const [sub, setSub] = useState(null);
  const [draw, setDraw] = useState(null);
  const [plan, setPlan] = useState(null);
  const [groupId, setGroupId] = useState('');

  useEffect(() => { scheduleApi.list(token).then(setSchedule).catch(() => {}); }, [token]);

  const scheduleDates = useMemo(
    () => [...new Set(schedule.map((r) => String(r.event_date).slice(0, 10)))].sort(), [schedule]);
  useEffect(() => {
    if (scheduleDates.length && !scheduleDates.includes(date)) setDate(scheduleDates[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleDates]);

  const teamEventsOnDate = useMemo(() => {
    const map = new Map();
    for (const r of schedule) {
      if (String(r.event_date).slice(0, 10) !== date) continue;
      if (r.event_kind !== 'team') continue;
      if (!map.has(r.event_id)) map.set(r.event_id, { event_id: r.event_id, code: r.event_code, name: r.event_name });
    }
    return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
  }, [schedule, date]);

  const loadTeams = useCallback(async () => {
    if (!eventId) { setTeams([]); setPlan(null); setGroupId(''); return; }
    setLoading(true); setFlash('');
    try {
      const r = await chestApi.teamRoster(token, eventId);
      const tms = r.teams || [];
      setTeams(tms); setSizeMin(r.size_min || 5); setLocked(!!r.locked);
      // Team events sit in one base age group; use it to drive the time-slot plan.
      const ag = tms[0]?.age_group_id || '';
      setGroupId(ag);
      if (ag) { try { setPlan(await chestApi.slotPlan(token, eventId, ag)); } catch { setPlan(null); } }
      else setPlan(null);
    } catch (err) { setFlash(err.message || 'Could not load teams'); }
    finally { setLoading(false); }
  }, [token, eventId]);
  useEffect(() => { setEventId(''); setTeams([]); }, [date]);
  useEffect(() => { setOpen(new Set()); loadTeams(); }, [loadTeams]);

  const toggleOpen = (id) => setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const presentCount = (t) => (t.members || []).filter((m) => m.attendance_status === 'present').length;

  async function markTeam(t, present) {
    if (!canMark || !t) return;
    const status = present ? 'attended' : 'absent';
    setTeams((ts) => ts.map((x) => (x.team_id === t.team_id ? { ...x, status } : x)));
    try {
      await chestApi.markAttendance(token, eventId, t.registration_id, present);
      if (groupId) chestApi.slotPlan(token, eventId, groupId).then(setPlan).catch(() => {});
    }
    catch (err) { setFlash(err.message || 'Could not update attendance'); loadTeams(); }
  }
  async function markMember(t, m, present) {
    if (!canMark) return;
    const status = present ? 'present' : 'absent';
    setTeams((ts) => ts.map((x) => (x.team_id !== t.team_id ? x : {
      ...x, members: (x.members || []).map((mm) => (mm.participant_id === m.participant_id ? { ...mm, attendance_status: status } : mm)),
    })));
    try { await chestApi.memberAttendance(token, eventId, t.team_id, m.participant_id, present); }
    catch (err) { setFlash(err.message || 'Could not update member'); loadTeams(); }
  }
  async function assignChests() {
    if (!canMark) return;
    const anyUnmarkedMembers = teams.filter((t) => t.status === 'attended')
      .some((t) => (t.members || []).some((m) => !m.attendance_status));
    if (anyUnmarkedMembers &&
        !window.confirm('Some present teams still have members not marked present or absent. Assign chest numbers anyway?')) return;
    setBusy(true); setFlash('');
    try {
      const r = await chestApi.assignTeams(token, eventId);
      const list = Array.isArray(r) ? r : [];
      const nameByReg = new Map(teams.map((x) => [x.registration_id, x.team_name]));
      const byReg = new Map(list.map((a) => [a.registration_id, a.chest_number]));
      setTeams((ts) => ts.map((x) => (byReg.has(x.registration_id) ? { ...x, chest_number: byReg.get(x.registration_id) } : x)));
      const items = list.map((a) => ({ chest: a.chest_number, name: nameByReg.get(a.registration_id) || `#${a.registration_id}` }))
        .sort((a, b) => a.chest - b.chest);
      if (items.length) setDraw(items); else setFlash('No new chest numbers to assign.');
    } catch (err) { setFlash(err.message || 'Could not assign chest numbers'); }
    finally { setBusy(false); }
  }
  async function clearChests() {
    if (!canManual) return;
    const reason = window.prompt('Clear all team chest numbers for this event? Chairman action — enter a reason:', '');
    if (reason == null || !reason.trim()) return;
    setBusy(true); setFlash('');
    try { const r = await chestApi.clear(token, eventId, null, reason.trim()); setFlash(`Cleared ${r.removed} chest number(s).`); await loadTeams(); }
    catch (err) { setFlash(err.message || 'Could not clear'); }
    finally { setBusy(false); }
  }
  async function editChest(t) {
    if (!canManual) return;
    const val = window.prompt(`Set chest number for ${t.team_name}:`, t.chest_number || '');
    if (val == null || !String(val).trim()) return;
    const number = Number(val);
    if (!Number.isInteger(number) || number <= 0) { setFlash('Enter a whole number greater than 0.'); return; }
    const reason = window.prompt('Reason for setting/changing this chest number (required):', '');
    if (reason == null || !reason.trim()) { setFlash('A reason is required to change a chest number.'); return; }
    setBusy(true); setFlash('');
    try { await chestApi.manual(token, t.registration_id, Number(eventId), number, 'set', reason.trim()); await loadTeams(); }
    catch (err) { setFlash(err.message || 'Could not set chest number'); }
    finally { setBusy(false); }
  }
  async function submitSub(e) {
    e.preventDefault();
    if (!sub.full_name || !sub.cpr_number || !sub.dob || !sub.gender) { setFlash('Fill name, CPR, DOB and gender.'); return; }
    setBusy(true); setFlash('');
    try {
      await chestApi.substitute(token, eventId, sub.teamId, {
        absent_participant_id: sub.absentPid || null,
        full_name: sub.full_name, cpr_number: sub.cpr_number, dob: sub.dob, gender: sub.gender, reason: sub.reason || null,
      });
      setSub(null); await loadTeams(); setFlash('Replacement recorded.');
    } catch (err) { setFlash(err.message || 'Could not record replacement'); }
    finally { setBusy(false); }
  }

  // ── Team video opt-in (one paid video per team) ───────────────────────────
  async function setVideo(t, method) {
    if (!canMark || !t) return;
    setTeams((ts) => ts.map((x) => (x.registration_id === t.registration_id ? { ...x, video_wants: true, video_method: method } : x)));
    try {
      const r = await videoApi.setRequest(token, eventId, t.registration_id, method);
      setTeams((ts) => ts.map((x) => (x.registration_id === t.registration_id ? { ...x, video_wants: true, video_method: r.payment_method, video_amount: r.amount } : x)));
    } catch (err) { setFlash(err.message); loadTeams(); }
  }
  async function removeVideo(t) {
    if (!canMark || !t) return;
    setTeams((ts) => ts.map((x) => (x.registration_id === t.registration_id ? { ...x, video_wants: false, video_method: null, video_amount: null, video_recorded: false } : x)));
    try { await videoApi.remove(token, t.registration_id); }
    catch (err) { setFlash(err.message); loadTeams(); }
  }
  async function saveVideoAmount(t, raw) {
    const amt = Number(raw);
    if (!Number.isFinite(amt) || amt < 0) { loadTeams(); return; }
    try {
      const r = await videoApi.setAmount(token, t.registration_id, Number(amt.toFixed(3)));
      setTeams((ts) => ts.map((x) => (x.registration_id === t.registration_id ? { ...x, video_amount: r.amount } : x)));
    } catch (err) { setFlash(err.message); loadTeams(); }
  }
  function videoAmountInput(t, val) {
    setTeams((ts) => ts.map((x) => (x.registration_id === t.registration_id ? { ...x, video_amount: val } : x)));
  }

  const stats = useMemo(() => ({
    total: teams.length,
    attended: teams.filter((t) => t.status === 'attended').length,
    absent: teams.filter((t) => t.status === 'absent').length,
    withChest: teams.filter((t) => t.chest_number != null).length,
  }), [teams]);

  const teamByReg = useMemo(() => new Map(teams.map((t) => [t.registration_id, t])), [teams]);
  const slotMode = !!(plan && plan.time_slot_mode && (plan.slots || []).length > 0);
  const planHasPlaced = slotMode && (plan.slots || []).some((sl) => (sl.participants || []).length);

  const allMarked = teams.length > 0 && teams.every((t) => t.status === 'attended' || t.status === 'absent');

  // Alphabetical until chests are drawn; once drawn, show in chest-number order.
  const sortedTeams = useMemo(() => [...teams].sort((a, b) => {
    const ca = a.chest_number, cb = b.chest_number;
    if (ca != null && cb != null) return ca - cb;
    if (ca != null) return -1;
    if (cb != null) return 1;
    return (a.team_name || '').localeCompare(b.team_name || '');
  }), [teams]);

  const inp = 'w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300';

  return (
    <AdminLayout title="Team Event Day" subtitle="All teams for the event in one list (alphabetical, combined chest numbering). Mark team and member attendance; record replacements. Judging is identical to individual events.">
      {flash && <div className="mb-3 rounded-md border border-navy-200 bg-navy-50 px-3 py-2 text-sm text-navy-700">{flash}</div>}

      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-4 p-4">
          <label className="text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-500">Date</span>
            <select value={date} onChange={(e) => setDate(e.target.value)} className="rounded-md border border-slate-300 px-3 py-2 text-sm">
              {(scheduleDates.length ? scheduleDates : [date]).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-xs font-medium text-slate-500">Team event</span>
            <select value={eventId} onChange={(e) => setEventId(e.target.value)} className="min-w-[18rem] rounded-md border border-slate-300 px-3 py-2 text-sm">
              <option value="">Select a team event…</option>
              {teamEventsOnDate.map((e) => <option key={e.event_id} value={e.event_id}>{e.code} · {e.name}</option>)}
            </select>
          </label>
        </div>
      </Card>

      {teamEventsOnDate.length === 0 && <p className="text-sm text-slate-400">No team events scheduled on {date}.</p>}

      {eventId && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <Badge tone="navy">{stats.total} teams</Badge>
            <Badge tone="success">{stats.attended} attended</Badge>
            <Badge tone="danger">{stats.absent} absent</Badge>
            <Badge tone="gold">{stats.withChest} with chest</Badge>
            <span className="text-xs text-slate-400">Min squad: {sizeMin}</span>
            <div className="ml-auto flex items-center gap-2">
              <Button variant="ghost" size="sm" icon={RefreshCw} onClick={loadTeams}>Refresh</Button>
              {canMark && !locked && !planHasPlaced && <Button size="sm" icon={Hash} disabled={busy || !allMarked || stats.attended === 0} onClick={assignChests}>Assign chest numbers</Button>}
              {canManual && !locked && !slotMode && stats.withChest > 0 && <Button variant="outline" size="sm" onClick={clearChests} disabled={busy}>Clear</Button>}
            </div>
          </div>
          {locked && <p className="mb-3 text-xs text-amber-600">Chest numbers are locked — judging has started.{isChairSuper ? ' A Chairman or SuperAdmin can still correct attendance (e.g. mark a team present).' : ''}</p>}
          {!locked && !allMarked && teams.length > 0 && <p className="mb-3 text-xs text-amber-600">Mark every team Present or Absent (and ideally check each team's members) before drawing chest numbers.</p>}

          {slotMode && !loading && teams.length > 0 && (
            <TeamSlotPanel
              plan={plan} token={token} eventId={eventId} groupId={groupId} locked={locked}
              canMark={canMark} canManual={canManual} isChairSuper={isChairSuper}
              teamByReg={teamByReg} open={open} toggleOpen={toggleOpen}
              markTeam={markTeam} markMember={markMember} setSub={setSub}
              editChest={editChest} clearChests={clearChests}
              setVideo={setVideo} removeVideo={removeVideo} saveVideoAmount={saveVideoAmount} videoAmountInput={videoAmountInput}
              busy={busy} onChanged={loadTeams} onAssigned={(items) => setDraw(items)} />
          )}

          {loading ? <PageLoader /> : teams.length === 0 ? (
            <p className="text-sm text-slate-400">No teams registered for this event.</p>
          ) : slotMode ? null : (
            <div className="overflow-hidden rounded-lg border border-slate-200">
              <table className="w-full min-w-[880px] text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Chest</th>
                    <th className="px-3 py-2 font-medium">Team</th>
                    <th className="px-3 py-2 font-medium">Present</th>
                    <th className="px-3 py-2 font-medium">Attendance</th>
                    <th className="px-3 py-2 font-medium">Video</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedTeams.map((t) => {
                    const isOpen = open.has(t.team_id);
                    const pc = presentCount(t);
                    const short = t.status === 'attended' && pc < sizeMin;
                    return (
                      <Fragment key={t.team_id}>
                        <tr className="hover:bg-slate-50">
                          <td className="px-3 py-2">
                            <button onClick={() => canManual && editChest(t)} title={canManual ? 'Set chest number' : ''}
                              className={`inline-flex min-w-[2.5rem] items-center justify-center rounded-md border px-2 py-1 font-mono text-base font-bold ${t.chest_number != null ? 'border-gold-300 bg-gold-50 text-gold-700' : 'border-slate-200 bg-slate-50 text-slate-300'} ${canManual ? 'cursor-pointer hover:border-navy-300' : ''}`}>
                              {t.chest_number != null ? t.chest_number : '—'}
                            </button>
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-slate-800">{t.team_name}</div>
                            {t.captain_phone && <a href={`tel:${t.captain_phone}`} className="text-xs text-navy-600 hover:underline">☎ {t.captain_phone}</a>}
                          </td>
                          <td className="px-3 py-2">
                            <button onClick={() => toggleOpen(t.team_id)} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-navy-700 hover:bg-navy-50">
                              {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                              <Users size={13} /> {pc}/{(t.members || []).length}
                            </button>
                            {short && <span className="ml-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">below {sizeMin}</span>}
                          </td>
                          <td className="px-3 py-2">
                            {t.status === 'attended' ? <Badge tone="success">Present</Badge> : t.status === 'absent' ? <Badge tone="danger">Absent</Badge> : <Badge tone="slate">Not marked</Badge>}
                          </td>
                          <td className="px-3 py-2">
                            <VideoControl t={t} canMark={canMark} setVideo={setVideo} removeVideo={removeVideo} saveVideoAmount={saveVideoAmount} videoAmountInput={videoAmountInput} />
                          </td>
                          <td className="px-3 py-2 text-right">
                            {canMark && (!locked || isChairSuper) && (
                              <div className="inline-flex gap-1">
                                <button onClick={() => markTeam(t, true)} disabled={busy} className="rounded-md border border-green-300 px-2 py-1 text-xs text-green-700 hover:bg-green-50 disabled:opacity-50">Present</button>
                                <button onClick={() => markTeam(t, false)} disabled={busy} className="rounded-md border border-red-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50">Absent</button>
                              </div>
                            )}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-slate-50/60">
                            <td />
                            <td colSpan={5} className="px-3 py-2">
                              <TeamMembers t={t} canEdit={canMark && (!locked || isChairSuper)} busy={busy} markMember={markMember} setSub={setSub} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {draw && <DrawOverlay items={draw} onClose={() => setDraw(null)} />}

      {sub && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setSub(null)}>
          <form onClick={(e) => e.stopPropagation()} onSubmit={submitSub} className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-navy-900">Replacement member</h3>
            <p className="mt-1 text-xs text-slate-500">{sub.absentName ? `Replacing ${sub.absentName} (marked absent). ` : 'Add a replacement to this team. '}The new person is recorded as an approved substitute.</p>
            <div className="mt-3 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600">Full name</label>
                <input className={inp} value={sub.full_name} onChange={(e) => setSub({ ...sub, full_name: e.target.value })} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">CPR number</label>
                  <input className={inp} inputMode="numeric" value={sub.cpr_number} onChange={(e) => setSub({ ...sub, cpr_number: e.target.value })} />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Date of birth</label>
                  <input type="date" className={inp} value={sub.dob} onChange={(e) => setSub({ ...sub, dob: e.target.value })} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Gender</label>
                  <select className={inp} value={sub.gender} onChange={(e) => setSub({ ...sub, gender: e.target.value })}>
                    <option value="">Select…</option>
                    <option value="M">Male</option>
                    <option value="F">Female</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Reason (optional)</label>
                  <input className={inp} value={sub.reason} onChange={(e) => setSub({ ...sub, reason: e.target.value })} />
                </div>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setSub(null)} className="rounded-md border border-slate-300 px-4 py-1.5 text-sm">Cancel</button>
              <button type="submit" disabled={busy} className="rounded-md bg-navy-700 px-4 py-1.5 text-sm font-medium text-white hover:bg-navy-800 disabled:opacity-50">{busy ? 'Saving…' : 'Save replacement'}</button>
            </div>
          </form>
        </div>
      )}
    </AdminLayout>
  );
}


// ── Team member sub-list (present/absent + substitute), used inside the slot panel.
function TeamMembers({ t, canEdit, busy, markMember, setSub }) {
  return (
    <>
      <ul className="divide-y divide-slate-100 rounded-md border border-slate-200 bg-white">
        {(t.members || []).length === 0 && <li className="px-3 py-2 text-xs text-slate-400">No members recorded.</li>}
        {(t.members || []).map((m) => (
          <li key={m.participant_id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-sm">
            <span className="font-medium text-slate-800">{m.full_name}</span>
            {m.is_captain && <Badge tone="gold">Captain</Badge>}
            {m.is_substitute && <Badge tone="navy">Sub</Badge>}
            <span className="font-mono text-xs text-slate-400">{m.cpr_number}</span>
            {m.school_name && <span className="text-[11px] text-slate-500">{m.school_name}</span>}
            {m.attendance_status === 'present' && <Badge tone="success">Present</Badge>}
            {m.attendance_status === 'absent' && <Badge tone="danger">Absent</Badge>}
            <div className="ml-auto flex items-center gap-1">
              {canEdit && (
                <>
                  <button onClick={() => markMember(t, m, true)} disabled={busy} className="rounded border border-green-300 px-1.5 py-0.5 text-[11px] text-green-700 hover:bg-green-50 disabled:opacity-50">P</button>
                  <button onClick={() => markMember(t, m, false)} disabled={busy} className="rounded border border-red-300 px-1.5 py-0.5 text-[11px] text-red-600 hover:bg-red-50 disabled:opacity-50">A</button>
                  {m.attendance_status === 'absent' && (
                    <button onClick={() => setSub({ teamId: t.team_id, absentPid: m.participant_id, absentName: m.full_name, full_name: '', cpr_number: '', dob: '', gender: '', reason: '' })}
                      className="ml-1 inline-flex items-center gap-1 rounded border border-navy-300 px-1.5 py-0.5 text-[11px] text-navy-700 hover:bg-navy-50">
                      <UserPlus size={12} /> Replace
                    </button>
                  )}
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
      {canEdit && (
        <button onClick={() => setSub({ teamId: t.team_id, absentPid: '', absentName: '', full_name: '', cpr_number: '', dob: '', gender: '', reason: '' })}
          className="mt-2 inline-flex items-center gap-1 text-xs text-navy-700 hover:underline">
          <UserPlus size={13} /> Add replacement member
        </button>
      )}
    </>
  );
}

// ── Time-slot panel for team events — mirrors the individual Event Day slot panel
// (draw teams into slots, per-slot mark present/absent, per-slot chest draw with
// continuous numbering and sequential unlock), while keeping each team expandable
// for member attendance and substitutes.
// ── Compact video opt-in control for a team (cash / BenefitPay + fee). Shown only
// for a team marked present; mirrors the individual Event Day video column.
function VideoControl({ t, canMark, setVideo, removeVideo, saveVideoAmount, videoAmountInput }) {
  if (!t || t.status !== 'attended') return null;
  if (!t.video_wants) {
    return canMark
      ? <Button size="sm" variant="outline" icon={Video} onClick={() => setVideo(t, 'cash')}>Video</Button>
      : <span className="text-xs text-slate-300">—</span>;
  }
  return (
    <div className="flex items-center gap-1.5">
      {canMark ? (
        <select value={t.video_method || 'cash'} onChange={(e) => setVideo(t, e.target.value)}
          className="rounded border border-slate-300 px-1.5 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-navy-300">
          <option value="cash">Cash</option>
          <option value="benefitpay">BenefitPay</option>
        </select>
      ) : <Badge tone="navy">{t.video_method === 'benefitpay' ? 'BenefitPay' : 'Cash'}</Badge>}
      {canMark ? (
        <input type="number" min={0} step={0.5} value={t.video_amount ?? ''}
          onChange={(e) => videoAmountInput(t, e.target.value)}
          onBlur={(e) => saveVideoAmount(t, e.target.value)}
          title="Video fee (BD) — change for a discount"
          className="w-14 rounded border border-slate-300 px-1 py-1 text-xs text-right focus:outline-none focus:ring-1 focus:ring-navy-300" />
      ) : <span className="text-xs text-slate-500">BD {Number(t.video_amount || 0).toFixed(3)}</span>}
      {t.video_recorded && <Badge tone="success">recorded</Badge>}
      {canMark && (
        <button onClick={() => removeVideo(t)} className="text-slate-400 hover:text-red-500" title="Remove video request"><X size={14} /></button>
      )}
    </div>
  );
}

function TeamSlotPanel({ plan, token, eventId, groupId, locked, canMark, canManual, isChairSuper, teamByReg, open, toggleOpen, markTeam, markMember, setSub, editChest, clearChests, setVideo, removeVideo, saveVideoAmount, videoAmountInput, onChanged, onAssigned, busy }) {
  const [slotBusy, setSlotBusy] = useState(null);
  const [panelBusy, setPanelBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!plan) return null;
  const { slots = [], unallocated = [], total_entries = 0, total_capacity = 0, chests_assigned } = plan;
  const byName = (a, b) => String(a.name).localeCompare(String(b.name));
  const byOrder = (a, b) => {
    const ca = a.chest_number, cb = b.chest_number;
    if (ca != null && cb != null) return ca - cb;
    if (ca != null) return -1;
    if (cb != null) return 1;
    return byName(a, b);
  };
  const hasPlaced = slots.some((sl) => (sl.participants || []).length);

  let prevAllDone = true;
  const slotRows = slots.map((sl) => {
    const ppl = [...(sl.participants || [])].sort(byOrder);
    const unmarked = ppl.filter((p) => p.status === 'registered').length;
    const presentUnassigned = ppl.filter((p) => p.status === 'attended' && p.chest_number == null).length;
    const assignedCount = ppl.filter((p) => p.chest_number != null).length;
    const done = unmarked === 0 && presentUnassigned === 0;
    const unlocked = prevAllDone;
    prevAllDone = prevAllDone && done;
    return { sl, ppl, unmarked, presentUnassigned, assignedCount, unlocked };
  });

  async function draw() {
    if (chests_assigned) { setErr('Chest numbers are already drawn — clear them first to re-draw slots.'); return; }
    if (!window.confirm('Randomly draw teams into time-slots? This replaces any current slot placement.')) return;
    setPanelBusy(true); setErr('');
    try { await chestApi.allocateSlots(token, eventId, groupId); onChanged && onChanged(); }
    catch (e) { setErr(e.message); } finally { setPanelBusy(false); }
  }
  async function clearSlots() {
    if (!window.confirm('Remove the slot placement? Teams will then use regular combined chest numbering.')) return;
    setPanelBusy(true); setErr('');
    try { await chestApi.clearSlots(token, eventId, groupId); onChanged && onChanged(); }
    catch (e) { setErr(e.message); } finally { setPanelBusy(false); }
  }
  async function moveTo(regId, targetSlotId) {
    setErr('');
    try { await chestApi.moveSlot(token, eventId, regId, targetSlotId); onChanged && onChanged(); }
    catch (e) { setErr(e.message); }
  }
  async function assignSlot(sl) {
    setSlotBusy(sl.id); setErr('');
    try {
      const assigned = await chestApi.assignSlot(token, eventId, groupId, sl.id);
      const nameByReg = new Map((sl.participants || []).map((p) => [p.registration_id, p.name]));
      const items = (assigned || []).map((a) => ({ chest: a.chest_number, name: nameByReg.get(a.registration_id) || `#${a.registration_id}` })).sort((a, b) => a.chest - b.chest);
      if (items.length && onAssigned) onAssigned(items);
      onChanged && onChanged();
    } catch (e) { setErr(e.message); } finally { setSlotBusy(null); }
  }
  async function downloadXlsx() {
    setErr('');
    try {
      const blob = await chestApi.slotPlanXlsx(token, eventId, groupId);
      const url = URL.createObjectURL(blob); const a = document.createElement('a');
      a.href = url; a.download = `team-slots-${plan.event_code || 'event'}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    } catch (e) { setErr(e.message); }
  }

  function renderTeamRow(p, sl) {
    const t = teamByReg.get(p.registration_id);
    const isOpen = t && open.has(t.team_id);
    const absent = p.status === 'absent';
    const canEdit = canMark && (!(sl && sl.judged) || isChairSuper);
    const present = t ? (t.members || []).filter((m) => m.attendance_status === 'present').length : 0;
    const total = t ? (t.members || []).length : 0;
    return (
      <li key={p.registration_id} className="px-3 py-1.5">
        <div className="flex items-center justify-between gap-2 text-sm">
          <button onClick={() => t && toggleOpen(t.team_id)} className="flex min-w-0 items-center gap-1 text-left">
            {t ? (isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />) : null}
            <span className={`truncate ${absent ? 'text-red-400 line-through' : 'text-slate-700'}`}>{p.name}</span>
            {t && <span className="shrink-0 text-[11px] text-slate-400"><Users size={11} className="mb-0.5 inline" /> {present}/{total}</span>}
            {t && t.captain_phone && <a href={`tel:${t.captain_phone}`} onClick={(e) => e.stopPropagation()} className="shrink-0 text-[11px] text-navy-600 hover:underline">☎ {t.captain_phone}</a>}
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {p.chest_number != null ? (
              canManual && !(sl && sl.judged) ? (
                <button onClick={() => t && editChest(t)} title="Set / change chest number" className="font-mono font-semibold text-navy-700 hover:underline">#{p.chest_number}</button>
              ) : <span className="font-mono font-semibold text-navy-700">#{p.chest_number}</span>
            ) : canEdit ? (
              <>
                {sl && slots.length > 1 && (
                  <select value="" onChange={(e) => { if (e.target.value) moveTo(p.registration_id, Number(e.target.value)); }}
                    title="Move this team to another slot"
                    className="mr-0.5 rounded border border-slate-300 bg-white px-1 py-0.5 text-[10px] text-slate-500">
                    <option value="">move…</option>
                    {slots.filter((o) => o.id !== sl.id).map((o) => <option key={o.id} value={o.id}>→ {o.slot_label}</option>)}
                  </select>
                )}
                <button onClick={() => markTeam(t, true)} title="Present"
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold ${p.status === 'attended' ? 'bg-navy-600 text-white' : 'border border-slate-300 text-slate-500 hover:bg-slate-100'}`}>P</button>
                <button onClick={() => markTeam(t, false)} title="Absent"
                  className={`rounded px-2 py-0.5 text-[11px] font-semibold ${absent ? 'bg-red-500 text-white' : 'border border-slate-300 text-slate-500 hover:bg-slate-100'}`}>A</button>
              </>
            ) : (
              <span className="text-[11px] text-slate-400">{absent ? 'absent' : p.status === 'attended' ? 'present' : 'to mark'}</span>
            )}
          </div>
        </div>
        {t && t.status === 'attended' && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-5">
            <span className="text-[11px] text-slate-400">Video:</span>
            <VideoControl t={t} canMark={canMark} setVideo={setVideo} removeVideo={removeVideo} saveVideoAmount={saveVideoAmount} videoAmountInput={videoAmountInput} />
          </div>
        )}
        {isOpen && t && (
          <div className="mt-2">
            <TeamMembers t={t} canEdit={canEdit} busy={busy} markMember={markMember} setSub={setSub} />
          </div>
        )}
      </li>
    );
  }

  return (
    <Card className="mb-4 overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-navy-50/60 px-4 py-2">
        <span className="flex items-center gap-2 text-sm font-semibold text-navy-800">
          <Clock size={15} /> Time-slot plan
          <span className="text-xs font-normal text-slate-500">{total_entries} teams · {total_capacity} places</span>
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {canMark && !locked && (
            <Button variant="outline" size="sm" icon={Shuffle} loading={panelBusy} onClick={draw} disabled={chests_assigned}
              title={chests_assigned ? 'Clear chest numbers first to re-draw slots' : 'Randomly place teams into slots'}>
              {hasPlaced ? 'Re-draw slots' : 'Draw slots'}
            </Button>
          )}
          {canMark && !locked && hasPlaced && !chests_assigned && (
            <Button variant="ghost" size="sm" icon={Trash2} onClick={clearSlots} title="Remove slot placement and number teams normally">Clear slots</Button>
          )}
          {canManual && !locked && chests_assigned && (
            <Button variant="outline" size="sm" icon={Trash2} onClick={clearChests} title="Clear all drawn chest numbers for this event (before judging starts)">Clear chest numbers</Button>
          )}
          <Button variant="outline" size="sm" icon={Download} onClick={downloadXlsx}>Excel</Button>
        </div>
      </div>
      {err && <p className="px-4 py-1.5 text-xs text-red-600">{err}</p>}
      {slots.length === 0 ? (
        <p className="px-4 py-4 text-xs text-slate-500">No time-slots configured. Add them in Events → this event → Slots.</p>
      ) : (
        <>
          {canMark && !locked && (
            <p className="px-4 pt-3 text-[11px] leading-snug text-slate-500">
              {hasPlaced
                ? <>At each slot's reporting time: mark the teams in that slot Present (P) or Absent (A), then press <span className="font-medium text-slate-600">Assign chests</span> for that slot. Slots open one at a time, in order; numbers run continuously and absent teams are skipped.</>
                : <>Press <span className="font-medium text-slate-600">Draw slots</span> to randomly place these teams into the time-slots (filling each slot to its capacity). You can then mark attendance and draw chest numbers one slot at a time.</>}
            </p>
          )}
          <div className="space-y-3 p-4">
            {slotRows.map(({ sl, ppl, unmarked, presentUnassigned, assignedCount, unlocked }, i) => {
              const prevLabel = i > 0 ? slots[i - 1].slot_label : null;
              return (
                <div key={sl.id} className="rounded-lg border border-slate-200">
                  <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-3 py-1.5">
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-navy-700">
                      {sl.slot_label}{sl.reporting_time ? ` · ${sl.reporting_time}` : ''}
                      {!unlocked && !isChairSuper && <span className="inline-flex items-center gap-1 text-[10px] font-normal text-slate-400"><Lock size={10} /> opens after {prevLabel}</span>}
                    </span>
                    {canMark && !sl.judged ? (
                      <Button size="sm" variant={(unlocked || isChairSuper) && unmarked === 0 && presentUnassigned > 0 ? 'primary' : 'outline'} icon={Hash}
                        loading={slotBusy === sl.id} disabled={(!unlocked && !isChairSuper) || unmarked > 0 || presentUnassigned === 0}
                        onClick={() => assignSlot(sl)}
                        title={(!unlocked && !isChairSuper) ? `Draw ${prevLabel} first` : unmarked > 0 ? `Mark present/absent for all ${unmarked} remaining team(s) in this slot first` : presentUnassigned === 0 ? 'Every present team in this slot already has a chest' : 'Draw chest numbers for the present teams in this slot'}>
                        Assign chests
                      </Button>
                    ) : <span className="text-[10px] text-slate-400">{assignedCount}/{ppl.length} chested</span>}
                  </div>
                  {ppl.length === 0 ? <p className="px-3 py-2 text-[11px] text-slate-300">— empty —</p> : (
                    <ul className="divide-y divide-slate-100">
                      {ppl.map((p) => renderTeamRow(p, sl))}
                    </ul>
                  )}
                </div>
              );
            })}
            {unallocated.length > 0 && (
              <div className={`rounded-lg border ${hasPlaced ? 'border-amber-200 bg-amber-50/40' : 'border-slate-200 bg-slate-50'}`}>
                <div className={`border-b px-3 py-1.5 text-xs font-semibold ${hasPlaced ? 'border-amber-100 text-amber-700' : 'border-slate-100 text-slate-600'}`}>
                  {hasPlaced
                    ? `${unallocated.length} team(s) couldn't be placed — slots are full (${total_capacity} places for ${total_entries}). Add a slot or capacity, then re-draw.`
                    : `Not drawn into slots yet — ${unallocated.length} team(s) waiting. Click 'Draw slots' to place them.`}
                </div>
                <ul className="divide-y divide-slate-100">
                  {[...unallocated].sort(byName).map((p) => renderTeamRow(p, null))}
                </ul>
              </div>
            )}
          </div>
        </>
      )}
    </Card>
  );
}
