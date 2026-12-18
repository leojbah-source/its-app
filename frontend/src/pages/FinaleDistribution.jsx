// src/pages/FinaleDistribution.jsx
// Grand Finale trophy distribution — a shared, auto-refreshing board. Per group,
// prize winners in descending total points. Organisers mark Present/Absent;
// everyone (MCs, trophy table) sees the live order. Title winners already awarded
// on stage stay in the list but are highlighted. Absent winners stay in place,
// flagged in red.
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Trophy, Check, X, Award, Users, RotateCcw } from 'lucide-react';
import AdminLayout from '../components/layout/AdminLayout';
import { Card, Badge } from '../components/ui/Card';
import Button from '../components/ui/Button';
import { PageLoader, ErrorBanner } from '../components/ui/States';
import { useAuth } from '../context/AuthContext';
import { finaleApi } from '../api/client';

const POLL_MS = 4000;

export default function FinaleDistribution() {
  const { token } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState(null);
  const [showEvents, setShowEvents] = useState(false);
  const [savingPid, setSavingPid] = useState(null);
  const [resetting, setResetting] = useState(false);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const d = await finaleApi.distribution(token);
      setData(d); setError('');
      setActive((a) => (a && d.groups.some((g) => g.label === a) ? a : (d.groups[0]?.label || null)));
    } catch (e) { setError(e.message || 'Could not load the distribution board.'); }
    finally { busy.current = false; setLoading(false); }
  }, [token]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(load, POLL_MS); return () => clearInterval(t); }, [load]);

  const canEdit = !!data?.can_edit;
  const group = data?.groups.find((g) => g.label === active) || null;

  async function setStatus(pid, status) {
    if (!canEdit) return;
    setSavingPid(pid);
    // optimistic
    setData((d) => ({ ...d, groups: d.groups.map((g) => ({ ...g, people: g.people.map((p) => (p.pid === pid ? { ...p, status } : p)) })) }));
    try { await finaleApi.setAttendance(token, pid, status); }
    catch (e) { setError(e.message || 'Could not save attendance.'); load(); }
    finally { setSavingPid(null); }
  }

  async function resetAll() {
    if (!window.confirm('Reset attendance for ALL groups? Everyone goes back to Present. Use this to clear the board between rehearsal and the ceremony.')) return;
    setResetting(true);
    try { await finaleApi.resetAttendance(token); await load(); }
    catch (e) { setError(e.message || 'Could not reset attendance.'); }
    finally { setResetting(false); }
  }

  const present = group ? group.people.filter((p) => p.status !== 'absent').length : 0;
  const absent = group ? group.people.filter((p) => p.status === 'absent').length : 0;
  const trophies = group ? group.people.reduce((n, p) => n + (p.prize_count || 0), 0) : 0;

  return (
    <AdminLayout title="Trophy distribution" subtitle="Live call order per group, by total points. Mark attendance; the MCs and trophy table see it update automatically."
      actions={<div className="flex gap-2">
        {data?.can_reset && <Button variant="outline" icon={RotateCcw} loading={resetting} onClick={resetAll}>Reset attendance</Button>}
        <Button variant="outline" icon={RefreshCw} onClick={load}>Refresh</Button>
      </div>}>
      {error && <ErrorBanner message={error} />}
      {loading && !data ? <Card><PageLoader label="Loading…" /></Card> : !data?.groups.length ? (
        <Card><div className="p-8 text-center text-sm text-slate-500">No prize winners found yet.</div></Card>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {data.groups.map((g) => (
              <button key={g.label} onClick={() => setActive(g.label)}
                className={`rounded-full border px-4 py-1.5 text-sm font-semibold transition-colors ${
                  active === g.label ? 'border-navy-600 bg-navy-600 text-white' : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}`}>
                {g.label}
              </button>
            ))}
            <div className="flex-1" />
            <label className="flex items-center gap-1.5 text-xs text-slate-500">
              <input type="checkbox" checked={showEvents} onChange={(e) => setShowEvents(e.target.checked)} /> Show prize events
            </label>
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-400"><span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" /> live</span>
          </div>

          {group && (
            <Card className="p-0 overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 bg-slate-50 px-4 py-2 text-sm">
                <span className="font-semibold text-navy-800">{group.label}</span>
                <Badge tone="navy"><span className="inline-flex items-center gap-1"><Users size={12} /> {group.people.length} winners</span></Badge>
                <Badge tone="success">{present} present</Badge>
                {absent > 0 && <Badge tone="danger">{absent} absent</Badge>}
                <Badge tone="slate"><span className="inline-flex items-center gap-1"><Trophy size={12} /> {trophies} trophies</span></Badge>
                {!canEdit && <span className="ml-auto text-[11px] text-slate-400">View only</span>}
              </div>
              <div className="divide-y divide-slate-100">
                {group.people.map((p, idx) => {
                  const isAbsent = p.status === 'absent';
                  return (
                    <div key={p.pid} className={`flex flex-wrap items-center gap-3 px-4 py-2.5 ${isAbsent ? 'bg-red-50' : p.awarded ? 'bg-amber-50/60' : ''}`}>
                      <div className="w-7 shrink-0 text-right text-lg font-bold text-slate-400">{idx + 1}</div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`text-lg font-bold ${isAbsent ? 'text-red-600' : 'text-slate-900'}`}>{p.name}</span>
                          {p.awarded && <span className="rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-bold text-amber-900" title={p.award_labels.join(', ')}>★ Already awarded: {p.award_labels.join(', ')}</span>}
                          {isAbsent && <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">ABSENT</span>}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500">
                          {p.total_points} pts · {p.prize_count} {p.prize_count === 1 ? 'trophy' : 'trophies'}
                          {' '}(<span className="font-semibold text-amber-700">{p.firsts}×1st</span>, {p.seconds}×2nd, {p.thirds}×3rd)
                        </div>
                        {showEvents && (
                          <div className="mt-1 space-y-0.5 text-[11px] text-slate-500">
                            {p.first.length > 0 && <div><b>1st:</b> {p.first.join(', ')}</div>}
                            {p.second.length > 0 && <div><b>2nd:</b> {p.second.join(', ')}</div>}
                            {p.third.length > 0 && <div><b>3rd:</b> {p.third.join(', ')}</div>}
                          </div>
                        )}
                      </div>
                      {canEdit ? (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button onClick={() => setStatus(p.pid, 'present')} disabled={savingPid === p.pid}
                            className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-semibold ${!isAbsent ? 'bg-emerald-600 text-white' : 'border border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}`}>
                            <Check size={13} /> Present
                          </button>
                          <button onClick={() => setStatus(p.pid, 'absent')} disabled={savingPid === p.pid}
                            className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs font-semibold ${isAbsent ? 'bg-red-600 text-white' : 'border border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}`}>
                            <X size={13} /> Absent
                          </button>
                        </div>
                      ) : (
                        <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold ${isAbsent ? 'bg-red-100 text-red-700' : 'bg-emerald-100 text-emerald-700'}`}>{isAbsent ? 'Absent' : 'Present'}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
          <p className="mt-2 text-xs text-slate-400">Updates automatically every few seconds. Winners already awarded on stage (e.g. Kalathilakam, Group Champion) are highlighted so they aren't called again.</p>
        </>
      )}
    </AdminLayout>
  );
}
