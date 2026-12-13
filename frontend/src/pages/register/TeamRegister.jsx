// src/pages/register/TeamRegister.jsx
// Team event registration (§5.5). Separate deadline from individual events.
// A team may be registered with just one member (the leader) + payment;
// remaining members can be added later, up to the event's max, with each
// member's DOB validated against the event's eligible age groups.

import { useEffect, useState, useCallback } from 'react';
import { Users, Plus, Trash2, Clock, CheckCircle2, Upload, Search, Camera, FileText } from 'lucide-react';
import DobPicker from '../../components/DobPicker';
import { useParentAuth } from '../../context/ParentAuthContext';
import { portalApi, API_BASE } from './registerApi';
import { isBahrainPhone } from '../../utils/phone';
import RegisterLayout from './RegisterLayout';
import CprScanner from './CprScanner';

const assetUrl = (u) => (!u ? null : /^https?:\/\//.test(u) ? u : `${API_BASE}${u}`);

/** Purpose notice shown wherever teacher names are collected. */
export const TEACHER_PURPOSE_NOTE =
  'Teacher names are collected solely to decide the Best Dance Teacher and Best Music ' +
  'Teacher awards for the category — they are not used for any other purpose.';

const fmtBD = (v) => `BD ${Number(v || 0).toFixed(3)}`;
const fmtDate = (d) =>
  new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

const emptyMember = () => ({ full_name: '', dob: '', cpr_number: '', gender: '', school_id: '', found: null, checking: false });

const inputCls =
  'w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-navy-400 bg-white';

// ── Per-member validation (mirrors the server) ───────────────────────────────
// A short, field-specific message for ONE member, or null when the row is
// complete and consistent — so a parent entering several children is told
// exactly which child and field is wrong, before the whole team is saved.
function cprDobIssue(cpr, dobIso) {
  const digits = String(cpr || '').replace(/\D/g, '');
  if (digits.length !== 8 && digits.length !== 9) return 'CPR must be 8 or 9 digits';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dobIso || '')) return null; // DOB checked separately
  const full = digits.length === 8 ? '0' + digits : digits;
  const [y, m] = dobIso.split('-');
  const yy = String(Number(y) % 100).padStart(2, '0');
  if (full.slice(0, 2) !== yy || full.slice(2, 4) !== m)
    return `CPR starts ${full.slice(0, 4)} but the date of birth needs ${yy}${m} (year + month)`;
  return null;
}
function memberIssue(m) {
  if (!m.cpr_number || !String(m.cpr_number).trim()) return 'Enter the CPR number';
  const digits = String(m.cpr_number).replace(/\D/g, '');
  if (digits.length !== 8 && digits.length !== 9) return 'CPR must be 8 or 9 digits';
  if (m.found === null) return "Tap 'Check' to continue with this member";
  if (!m.full_name || !String(m.full_name).trim()) return 'Enter the full name';
  if (!m.dob) return 'Select the date of birth';
  const cd = cprDobIssue(m.cpr_number, m.dob);
  if (cd) return cd;
  if (!m.gender) return 'Select gender';
  if (!m.school_id) return 'Select the school';
  return null;
}
const isStarted = (m) => !!(m.full_name || m.dob || m.cpr_number || m.gender || m.school_id);
// First STARTED member that still has a problem, labelled for the parent.
function firstMemberIssue(members, labelFor) {
  for (let i = 0; i < members.length; i++) {
    if (!isStarted(members[i])) continue;
    const msg = memberIssue(members[i]);
    if (msg) return { label: labelFor(i, members[i]), message: msg };
  }
  return null;
}

// ── Member rows editor (shared by create + add-later) ────────────────────────
// CPR-first: enter the CPR and Check — if the child is already registered for
// individual events, their details are taken from file and shown to confirm.
// Otherwise the details can be typed, or the CPR card scanned per member.
// Bulk option: all members' CPR copies can be uploaded as one PDF from the
// team card after registering.
function MemberRows({ members, setMembers, schools, max, token, firstIsCaptain = false, startIndex = 0 }) {
  const [scanRow, setScanRow] = useState(null);
  const update = (i, patch) =>
    setMembers((list) => list.map((m, idx) => (idx === i ? { ...m, ...patch } : m)));

  async function checkCpr(i) {
    const cpr = (members[i].cpr_number || '').trim();
    if (!cpr) return;
    update(i, { checking: true });
    try {
      const r = await portalApi.participantLookup(token, cpr);
      if (r.found) {
        update(i, {
          checking: false, found: true,
          full_name: r.participant.full_name,
          dob: r.participant.dob ? String(r.participant.dob).slice(0, 10) : '',
          gender: r.participant.gender || '',
          school_id: r.participant.school_id || '',
        });
      } else {
        update(i, { checking: false, found: false });
      }
    } catch {
      update(i, { checking: false, found: false });
    }
  }

  return (
    <div className="space-y-3">
      {members.map((m, i) => (
        <div key={i} className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className={`text-xs font-semibold ${firstIsCaptain && i === 0 ? 'text-navy-700' : 'text-slate-500'}`}>
              {firstIsCaptain && i === 0 ? 'Team Captain (Member 1)' : `Member ${startIndex + i + 1}`}
            </span>
            {members.length > 1 && (
              <button onClick={() => setMembers((l) => l.filter((_, idx) => idx !== i))}
                className="text-slate-400 hover:text-red-500">
                <Trash2 size={14} />
              </button>
            )}
          </div>

          {/* CPR first */}
          <div className="flex gap-2">
            <input placeholder="CPR number" inputMode="numeric" value={m.cpr_number}
              onChange={(e) => update(i, {
                cpr_number: e.target.value,
                // a different CPR means a different child — clear stale details
                found: null, full_name: '', dob: '', gender: '', school_id: '',
              })}
              className={inputCls} />
            <button onClick={() => checkCpr(i)} disabled={m.checking || !m.cpr_number.trim()}
              className="shrink-0 rounded-lg bg-navy-700 px-3 text-white text-xs font-semibold disabled:opacity-40 flex items-center gap-1">
              <Search size={13} /> {m.checking ? '…' : 'Check'}
            </button>
          </div>

          {m.found === true && (
            <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              Already registered — details taken from file. Please confirm they are correct.
            </p>
          )}
          {m.found === false && (
            <p className="text-xs text-slate-500">
              Not registered yet — type the details, scan the CPR card, or upload all members'
              CPR copies as one PDF after the team is registered.
            </p>
          )}

          {m.found !== null && (
            <>
              <input placeholder="Full name (as on CPR)" value={m.full_name}
                onChange={(e) => update(i, { full_name: e.target.value })} className={inputCls} />
              <DobPicker value={m.dob} onChange={(iso) => update(i, { dob: iso })} className="w-full" />
              <div className="grid grid-cols-2 gap-2">
                <select value={m.gender}
                  onChange={(e) => update(i, { gender: e.target.value })} className={inputCls}>
                  <option value="">Gender</option>
                  <option value="M">Male</option>
                  <option value="F">Female</option>
                </select>
                <select value={m.school_id}
                  onChange={(e) => update(i, { school_id: e.target.value })} className={inputCls}>
                  <option value="">School</option>
                  {schools.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              {m.found === false && (
                <button onClick={() => setScanRow(scanRow === i ? null : i)}
                  className="text-xs font-medium text-navy-600 underline flex items-center gap-1">
                  <Camera size={12} /> {scanRow === i ? 'Hide scanner' : 'Scan CPR card instead'}
                </button>
              )}
              {scanRow === i && (
                <CprScanner token={token} onResult={(r) => {
                  update(i, {
                    cpr_number: r.cpr_number || m.cpr_number,
                    full_name: r.full_name || m.full_name,
                    dob: r.dob || m.dob,
                  });
                }} />
              )}
            </>
          )}
          {isStarted(m) && memberIssue(m) && (
            <p className="text-xs font-medium text-red-600">{memberIssue(m)}</p>
          )}
        </div>
      ))}
      {members.length < max && (
        <button onClick={() => setMembers((l) => [...l, emptyMember()])}
          className="w-full rounded-lg border border-dashed border-slate-300 py-2.5 text-sm text-slate-500 hover:border-navy-400 flex items-center justify-center gap-1.5">
          <Plus size={14} /> Add another member
        </button>
      )}
    </div>
  );
}

// ── Team payment form ─────────────────────────────────────────────────────────
function TeamPayForm({ token, team, config, onPaid }) {
  const [method, setMethod] = useState('benefitpay');
  const [reference, setReference] = useState('');
  const [proofUrl, setProofUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function upload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true); setError('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${API_BASE}/api/register/upload`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd,
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Upload failed');
      setProofUrl(d.url);
    } catch (err) { setError(err.message); }
    finally { setUploading(false); }
  }

  async function submit() {
    setError('');
    if (method !== 'cash' && !proofUrl) { setError('Please upload the payment screenshot.'); return; }
    setBusy(true);
    try {
      await portalApi.teamPayment(token, team.id, {
        amount: Number(team.fee_amount), method,
        reference: reference.trim() || undefined,
        proof_url: proofUrl || undefined,
      });
      onPaid();
    } catch (err) { setError(err.message || 'Payment failed.'); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-2 border-t border-slate-200 pt-3 mt-3">
      <p className="text-sm font-semibold text-slate-700">Pay team fee — {fmtBD(team.fee_amount)}</p>
      <div className="grid grid-cols-3 gap-2">
        {[['cash', 'Cash at KCA'], ['benefitpay', 'BenefitPay'], ['bank_transfer', 'Bank transfer']].map(([v, l]) => (
          <button key={v} onClick={() => setMethod(v)}
            className={`rounded-lg border px-2 py-2 text-xs font-medium ${
              method === v ? 'border-navy-600 bg-navy-50 text-navy-700' : 'border-slate-200 text-slate-500'}`}>
            {l}
          </button>
        ))}
      </div>
      {method === 'benefitpay' && (
        <p className="text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2">
          {config?.benefit_pay_number
            ? <>Send to KCA BenefitPay <b>{config.benefit_pay_number}</b> (or IBAN <b>{config?.kca_iban || 'BH68SBIN02701438520001'}</b>).</>
            : <>Make BenefitPay to KCA IBAN <b>{config?.kca_iban || 'BH68SBIN02701438520001'}</b>.</>}
          {' '}Include the team name in the detail, then upload the confirmation screenshot below.
        </p>
      )}
      {method === 'bank_transfer' && (
        <p className="text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2">
          Transfer to KCA IBAN <b>{config?.kca_iban || 'BH68SBIN02701438520001'}</b>, include the team name in the remarks, then upload the confirmation screenshot below.
        </p>
      )}
      {method !== 'cash' && (
        <label className={`flex items-center justify-center gap-2 rounded-lg border-2 border-dashed px-3 py-3 text-xs font-medium cursor-pointer ${
          proofUrl ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-slate-300 text-slate-500'}`}>
          <Upload size={13} />
          {uploading ? 'Uploading…' : proofUrl ? 'Screenshot uploaded ✓' : 'Upload payment screenshot'}
          <input type="file" accept="image/*" className="hidden" onChange={upload} />
        </label>
      )}
      <input placeholder="Transaction reference (optional)" value={reference}
        onChange={(e) => setReference(e.target.value)} className={inputCls} />
      {error && <p className="text-xs text-red-600">{error}</p>}
      <button onClick={submit} disabled={busy || uploading}
        className="w-full rounded-lg bg-navy-700 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
        {busy ? 'Submitting…' : 'Submit Payment'}
      </button>
    </div>
  );
}

// ── My team card (members, add-later, payment) ────────────────────────────────
function TeamCard({ token, team, schools, config, onChanged }) {
  // Remaining members can be added until the (later) team member deadline,
  // falling back to the team registration deadline when none is set.
  const memberDl = config?.team_member_deadline || config?.team_reg_deadline;
  const memberClosed = memberDl ? new Date() > new Date(memberDl) : false;
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState(null);
  const [newMembers, setNewMembers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [editId, setEditId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [editBusy, setEditBusy] = useState(false);

  function startEdit(m) {
    setEditId(m.member_id);
    setEditForm({
      full_name: m.full_name || '', cpr_number: m.cpr_number || '',
      dob: m.dob ? String(m.dob).slice(0, 10) : '', gender: m.gender || '', school_id: m.school_id || '',
    });
  }
  async function saveEdit(m) {
    const f = editForm;
    if (!(f.full_name && f.dob && f.cpr_number && f.gender && f.school_id)) {
      setMsg('Each member needs name, CPR, date of birth, gender and school.'); return;
    }
    setEditBusy(true); setMsg('');
    try {
      await portalApi.teamEditMember(token, team.id, m.member_id, f);
      setEditId(null);
      setDetail(await portalApi.teamGet(token, team.id));
      onChanged();
      setMsg('Member details updated.');
    } catch (e) { setMsg(e.message); }
    finally { setEditBusy(false); }
  }
  async function removeMember(m) {
    if (!window.confirm(`Remove ${m.full_name} from the team?`)) return;
    setMsg('');
    try {
      await portalApi.teamRemoveMember(token, team.id, m.member_id);
      setDetail(await portalApi.teamGet(token, team.id));
      onChanged();
      setMsg('Member removed.');
    } catch (e) { setMsg(e.message); }
  }

  async function toggle() {
    if (!expanded && !detail) {
      try { setDetail(await portalApi.teamGet(token, team.id)); } catch { /* noop */ }
    }
    setExpanded((x) => !x);
  }

  async function saveMembers() {
    const started = newMembers.filter(isStarted);
    if (!started.length) { setMsg('Add at least one member with CPR, name, date of birth, gender and school.'); return; }
    const problem = firstMemberIssue(newMembers, (i, mm) => `Member ${team.members_count + i + 1}${mm.full_name ? ` (${mm.full_name})` : ''}`);
    if (problem) { setMsg(`${problem.label}: ${problem.message}`); return; }
    const valid = started;
    setBusy(true); setMsg('');
    try {
      const r = await portalApi.teamAddMembers(token, team.id, valid);
      setMsg(r.note || `${r.added} member(s) added.`);
      setNewMembers([]);
      setDetail(await portalApi.teamGet(token, team.id));
      onChanged();
    } catch (err) { setMsg(err.message); }
    finally { setBusy(false); }
  }

  const [docBusy, setDocBusy] = useState(false);
  async function uploadDoc(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDocBusy(true); setMsg('');
    try {
      await portalApi.teamDocUpload(token, team.id, file);
      setDetail(await portalApi.teamGet(token, team.id));
      setMsg('CPR document uploaded — KCA will verify it.');
    } catch (err) { setMsg(err.message); }
    finally { setDocBusy(false); }
  }

  const paid = Number(team.paid_confirmed) + Number(team.paid_pending) >= Number(team.fee_amount);
  const belowMin = team.members_count < team.size_min;

  return (
    <div className="rounded-2xl bg-white border border-slate-200 p-4">
      <button onClick={toggle} className="w-full text-left">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-semibold text-slate-800 text-sm">{team.team_name}</p>
            <p className="text-xs text-slate-500">{team.event_name} · {team.event_code}</p>
          </div>
          <div className="text-right text-xs space-y-1">
            <span className={`inline-block rounded-full px-2 py-0.5 font-medium ${
              belowMin ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>
              {team.members_count}/{team.size_min}–{team.size_max} members
            </span>
            <span className={`block ${paid ? 'text-emerald-600' : 'text-amber-600'} font-medium`}>
              {paid ? `Fee ${fmtBD(team.fee_amount)} received` : `Fee due: ${fmtBD(team.fee_amount)}`}
            </span>
          </div>
        </div>
      </button>

      {expanded && (
        <div className="mt-3 space-y-3">
          {detail?.members?.length > 0 && (
            <div className="rounded-lg bg-slate-50 border border-slate-200 divide-y divide-slate-100">
              {detail.members.map((m) => (
                <div key={m.member_id} className="px-3 py-2 text-xs text-slate-600">
                  {editId === m.member_id ? (
                    <div className="space-y-2">
                      <input value={editForm.full_name} onChange={(e) => setEditForm((f) => ({ ...f, full_name: e.target.value }))}
                        placeholder="Full name (as on CPR)" className={inputCls} />
                      <input value={editForm.cpr_number} onChange={(e) => setEditForm((f) => ({ ...f, cpr_number: e.target.value }))}
                        placeholder="CPR number" inputMode="numeric" className={inputCls} />
                      <DobPicker value={editForm.dob} onChange={(iso) => setEditForm((f) => ({ ...f, dob: iso }))} className="w-full" />
                      <div className="grid grid-cols-2 gap-2">
                        <select value={editForm.gender} onChange={(e) => setEditForm((f) => ({ ...f, gender: e.target.value }))} className={inputCls}>
                          <option value="">Gender…</option><option value="M">Male</option><option value="F">Female</option>
                        </select>
                        <select value={editForm.school_id} onChange={(e) => setEditForm((f) => ({ ...f, school_id: e.target.value }))} className={inputCls}>
                          <option value="">School…</option>
                          {schools.map((sc) => <option key={sc.id} value={sc.id}>{sc.name}</option>)}
                        </select>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button onClick={() => setEditId(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600">Cancel</button>
                        <button onClick={() => saveEdit(m)} disabled={editBusy}
                          className="rounded-lg bg-navy-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60">{editBusy ? 'Saving…' : 'Save'}</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-slate-700 min-w-0 truncate">
                        {m.full_name}
                        {m.is_captain && (
                          <span className="ml-1.5 rounded bg-navy-100 text-navy-700 px-1 py-0.5 text-[10px] font-semibold">CAPTAIN</span>
                        )}
                        <span className="ml-1.5 font-mono text-slate-400">{m.cpr_number}</span>
                      </span>
                      {!memberClosed && (
                        <span className="flex shrink-0 gap-2">
                          <button onClick={() => startEdit(m)} className="font-medium text-navy-600 underline">Edit</button>
                          <button onClick={() => removeMember(m)} className="font-medium text-red-500 underline">Remove</button>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {team.members_count < team.size_max && memberClosed && (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
              Adding members closed on {fmtDate(memberDl)}. Contact the organisers if you still need to add a member.
            </p>
          )}

          {team.members_count < team.size_max && !memberClosed && (
            <div>
              <p className="text-xs font-semibold text-slate-600 mb-2">Add members</p>
              {memberDl && (
                <p className="mb-2 text-[11px] text-slate-400">Add the remaining members by {fmtDate(memberDl)}.</p>
              )}
              {newMembers.length === 0 ? (
                <button onClick={() => setNewMembers([emptyMember()])}
                  className="w-full rounded-lg border border-dashed border-slate-300 py-2.5 text-sm text-slate-500 hover:border-navy-400 flex items-center justify-center gap-1.5">
                  <Plus size={14} /> Add team members
                </button>
              ) : (
                <div className="space-y-2">
                  <MemberRows members={newMembers} setMembers={setNewMembers}
                    schools={schools} max={team.size_max - team.members_count} token={token}
                    startIndex={team.members_count} />
                  {(() => {
                    const p = firstMemberIssue(newMembers, (i, mm) => `Member ${team.members_count + i + 1}${mm.full_name ? ` (${mm.full_name})` : ''}`);
                    return p ? <p className="text-xs font-medium text-amber-700">{p.label}: {p.message}</p> : null;
                  })()}
                  <button onClick={saveMembers}
                    disabled={busy || !newMembers.some(isStarted) || !!firstMemberIssue(newMembers, () => '')}
                    className="w-full rounded-lg bg-navy-700 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                    {busy ? 'Saving…' : 'Save Members'}
                  </button>
                </div>
              )}
            </div>
          )}
          {/* CPR documents — bulk scans, image or PDF (several members per file OK) */}
          <div>
            <p className="text-xs font-semibold text-slate-600 mb-1.5">Members' CPR copies</p>
            {detail?.documents?.length > 0 && (
              <ul className="mb-2 space-y-1">
                {detail.documents.map((d) => (
                  <li key={d.id} className="text-xs text-slate-600 flex items-center gap-1.5">
                    <CheckCircle2 size={12} className="text-emerald-500 shrink-0" />
                    <a href={d.url} target="_blank" rel="noreferrer" className="underline truncate">
                      {d.original_name || 'document'}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <label className={`flex items-center justify-center gap-2 rounded-lg border-2 border-dashed px-3 py-2.5 text-xs font-medium cursor-pointer ${
              detail?.documents?.length ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-slate-300 text-slate-500 hover:border-navy-400'}`}>
              <Upload size={13} />
              {docBusy ? 'Uploading…' : 'Upload CPR scans (PDF or photo — several members in one file is fine)'}
              <input type="file" accept="image/*,application/pdf" className="hidden"
                     disabled={docBusy} onChange={uploadDoc} />
            </label>
            <p className="text-[11px] text-slate-400 mt-1">
              Please upload CPR copies for all team members. KCA verifies these manually.
            </p>
          </div>

          {msg && <p className="text-xs text-navy-700">{msg}</p>}

          {!paid && <TeamPayForm token={token} team={team} config={config} onPaid={onChanged} />}
        </div>
      )}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────
export default function TeamRegister() {
  const { token } = useParentAuth();
  const [config, setConfig] = useState(null);
  const [teamEvents, setTeamEvents] = useState([]);
  const [schools, setSchools] = useState([]);
  const [myTeams, setMyTeams] = useState([]);
  const [loading, setLoading] = useState(true);

  // New team form
  const [showForm, setShowForm] = useState(false);
  const [eventId, setEventId] = useState('');
  const [teamName, setTeamName] = useState('');
  const [captainPhone, setCaptainPhone] = useState('');
  const [teacherName, setTeacherName] = useState('');
  const [members, setMembers] = useState([emptyMember()]);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, evs, sch, teams] = await Promise.all([
        portalApi.config(),
        portalApi.events(null, null, 'team'),
        portalApi.schools(),
        portalApi.myTeams(token),
      ]);
      setConfig(cfg); setTeamEvents(evs); setSchools(sch); setMyTeams(teams);
    } catch { /* page-level errors surface per action */ }
    finally { setLoading(false); }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const deadlinePassed = config?.team_reg_deadline
    ? new Date() > new Date(config.team_reg_deadline) : false;
  const selectedEvent = teamEvents.find((e) => e.id === Number(eventId));
  // Team events sit in a generic 'Team Event' category, so classify by the event
  // name to decide if (and which) teacher to ask for. Mirrors the backend.
  const evCatName = selectedEvent?.category_name || '';
  const evEvName = selectedEvent?.event_name || '';
  const isMusicEvt = /sangeet|music|song/i.test(evCatName) || /song|pattu/i.test(evEvName);
  const isDanceEvt = /natya|dance/i.test(evCatName) || /dance|tableau|mime/i.test(evEvName);
  const needsTeacher = isMusicEvt || isDanceEvt;
  const teacherKind = isMusicEvt ? 'Music' : 'Dance';
  const memberProblem = firstMemberIssue(members, (i, m) => `${i === 0 ? 'Team Captain' : `Member ${i + 1}`}${m.full_name ? ` (${m.full_name})` : ''}`);
  const anyMemberStarted = members.some(isStarted);

  async function handleCreate() {
    setError('');
    if (!eventId || !teamName.trim()) { setError('Choose the event and enter a team name.'); return; }
    if (captainPhone.trim() && !isBahrainPhone(captainPhone)) {
      setError("Captain's contact number must be a valid Bahrain number (8 digits)."); return;
    }
    const started = members.filter(isStarted);
    if (!started.length) { setError('Enter at least one member with CPR, name, date of birth, gender and school.'); return; }
    const problem = firstMemberIssue(members, (i, m) => `${i === 0 ? 'Team Captain' : `Member ${i + 1}`}${m.full_name ? ` (${m.full_name})` : ''}`);
    if (problem) { setError(`${problem.label}: ${problem.message}`); return; }
    const valid = started;
    if (!agreed) { setError('Please agree to the General Rules & Regulations before registering.'); return; }
    setBusy(true);
    try {
      const r = await portalApi.teamCreate(token, {
        event_id: Number(eventId), team_name: teamName.trim(), members: valid,
        captain_phone: captainPhone.trim() || undefined,
        teacher_name: needsTeacher ? (teacherName.trim() || undefined) : undefined,
      });
      setCreated(r);
      setShowForm(false);
      setEventId(''); setTeamName(''); setCaptainPhone(''); setTeacherName('');
      setMembers([emptyMember()]); setAgreed(false);
      load();
    } catch (err) { setError(err.message || 'Could not register the team.'); }
    finally { setBusy(false); }
  }

  return (
    <RegisterLayout title="Team Events" showBack backTo="/register/dashboard">
      <div className="space-y-5">
        {config?.team_reg_deadline && (
          <span className={`inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full font-medium border ${
            deadlinePassed ? 'bg-slate-100 text-slate-500 border-slate-200'
                           : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
            <Clock size={11} />
            Team registration deadline: {fmtDate(config.team_reg_deadline)}{deadlinePassed ? ' (closed)' : ''}
          </span>
        )}

        {created && (
          <div className="rounded-2xl bg-emerald-50 border border-emerald-300 p-4 space-y-1">
            <p className="flex items-center gap-2 font-semibold text-emerald-800 text-sm">
              <CheckCircle2 size={16} /> Team "{created.team_name}" registered!
            </p>
            <p className="text-xs text-emerald-700">{created.note}</p>
            <p className="text-xs text-emerald-700">
              Team fee: {fmtBD(created.fee_amount)} — pay from the team card below.
            </p>
          </div>
        )}

        {/* My teams */}
        {loading ? (
          <div className="flex justify-center py-10">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-navy-200 border-t-navy-600" />
          </div>
        ) : myTeams.length > 0 && (
          <section className="space-y-3">
            <h2 className="font-semibold text-slate-800 text-base flex items-center gap-2">
              <Users size={17} className="text-navy-600" /> My Teams
            </h2>
            {myTeams.map((t) => (
              <TeamCard key={t.id} token={token} team={t} schools={schools}
                config={config} onChanged={load} />
            ))}
          </section>
        )}

        {/* New team */}
        {!deadlinePassed && (
          !showForm ? (
            <button onClick={() => setShowForm(true)}
              className="w-full rounded-2xl border-2 border-dashed border-navy-300 bg-navy-50 py-4 text-base font-semibold text-navy-700 hover:bg-navy-100">
              Register a New Team →
            </button>
          ) : (
            <section className="rounded-2xl bg-white border border-slate-200 p-4 space-y-3">
              <h2 className="font-semibold text-slate-800 text-base">New Team</h2>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Team event</label>
                <select value={eventId} onChange={(e) => setEventId(e.target.value)} className={inputCls}>
                  <option value="">Select team event…</option>
                  {teamEvents.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.event_name} ({ev.event_code}) — {fmtBD(ev.fee_amount)}
                    </option>
                  ))}
                </select>
                {selectedEvent && (
                  <p className="text-xs text-slate-400 mt-1">
                    Members may be in this event's age group or younger (e.g. a Seniors
                    team may include younger children), but not older. Each member is
                    checked when saved.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Team name</label>
                <input value={teamName} onChange={(e) => setTeamName(e.target.value)}
                  placeholder="e.g. Rhythm Raiders" className={inputCls} />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Captain's contact number
                </label>
                <input type="tel" value={captainPhone}
                  onChange={(e) => setCaptainPhone(e.target.value)}
                  placeholder="3XXX XXXX" className={inputCls} />
                <p className="text-[11px] text-slate-400 mt-1">Bahrain number — 8 digits.</p>
              </div>

              {needsTeacher && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {teacherKind} teacher name
                  </label>
                  <input value={teacherName}
                    onChange={(e) => setTeacherName(e.target.value)}
                    placeholder="Teacher's name, or 'Not Applicable'" className={inputCls} />
                  <p className="text-[11px] text-slate-400 mt-1">{TEACHER_PURPOSE_NOTE}</p>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Members — start with the Team Captain; the rest can be added later
                </label>
                <MemberRows members={members} setMembers={setMembers} schools={schools}
                  max={10} token={token} firstIsCaptain />
              </div>

              {/* Agreement to the General Rules & Regulations */}
              <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 cursor-pointer">
                <input type="checkbox" checked={agreed}
                  onChange={(e) => setAgreed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-navy-600 focus:ring-navy-500" />
                <span className="text-xs text-slate-600">
                  I have read and agree to the{' '}
                  {assetUrl(config?.rules_pdf_url) ? (
                    <a href={assetUrl(config.rules_pdf_url)} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-navy-700 hover:underline">
                      General Rules &amp; Regulations <FileText size={12} />
                    </a>
                  ) : (
                    <span className="font-semibold text-navy-700">General Rules &amp; Regulations</span>
                  )}
                  {' '}published by KCA.
                </span>
              </label>

              {error && (
                <p className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{error}</p>
              )}
              {!error && memberProblem && (
                <p className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-700">{memberProblem.label}: {memberProblem.message}</p>
              )}

              <div className="flex gap-2">
                <button onClick={() => { setShowForm(false); setError(''); }}
                  className="flex-1 rounded-xl border border-slate-300 py-3 text-sm font-medium text-slate-600">
                  Cancel
                </button>
                <button onClick={handleCreate} disabled={busy || !agreed || !anyMemberStarted || !!memberProblem}
                  className="flex-1 rounded-xl bg-navy-700 py-3 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60">
                  {busy ? 'Registering…' : 'Register Team'}
                </button>
              </div>
            </section>
          )
        )}
      </div>
    </RegisterLayout>
  );
}
