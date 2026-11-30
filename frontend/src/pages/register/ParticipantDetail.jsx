// src/pages/register/ParticipantDetail.jsx
// Main event selection + teacher names page for a participant.
//
// States:
//   Before reg_deadline:         full event add/remove + teacher names
//   After reg_deadline but
//     before teacher_deadline:   events read-only, teacher names editable
//   After teacher_deadline:      fully read-only

import { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  CheckSquare, Square, Clock, AlertCircle, CheckCircle2, Save, BanknoteIcon,
  ChevronDown, ChevronRight, FileText, Smartphone, ExternalLink,
} from 'lucide-react';
import { useParentAuth } from '../../context/ParentAuthContext';
import { portalApi, API_BASE } from './registerApi';

const asset = (u) => (!u ? null : /^https?:\/\//.test(u) ? u : `${API_BASE}${u}`);
const PWA_BOARD_URL = 'https://talentscan.kcabah.com/pwa';
const PWA_LOGIN_URL = 'https://talentscan.kcabah.com/pwa/login';
import RegisterLayout from './RegisterLayout';
import PaymentSection from './PaymentSection';
import CprScanner from './CprScanner';

// ── Small helpers ─────────────────────────────────────────────────────────────
function Spinner() {
  return (
    <div className="flex justify-center py-14">
      <div className="h-9 w-9 animate-spin rounded-full border-4 border-navy-200 border-t-navy-600" />
    </div>
  );
}

function Alert({ variant = 'info', children }) {
  const styles = {
    info:    'bg-blue-50 border-blue-200 text-blue-700',
    warn:    'bg-amber-50 border-amber-200 text-amber-700',
    danger:  'bg-red-50 border-red-200 text-red-700',
    success: 'bg-emerald-50 border-emerald-200 text-emerald-700',
    muted:   'bg-slate-100 border-slate-300 text-slate-600',
  };
  return (
    <div className={`flex items-start gap-2 rounded-xl border px-4 py-3 text-sm ${styles[variant]}`}>
      {variant === 'warn' || variant === 'danger' ? <AlertCircle size={16} className="mt-0.5 shrink-0" /> :
       variant === 'success' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> :
       <Clock size={16} className="mt-0.5 shrink-0" />}
      <span>{children}</span>
    </div>
  );
}

function fmtDate(d) {
  return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

// ── Event card ────────────────────────────────────────────────────────────────
function EventCard({ event, selected, canToggle, onToggle, fee }) {
  return (
    <button
      onClick={canToggle ? onToggle : undefined}
      disabled={!canToggle && !selected}
      className={`w-full text-left rounded-xl border p-4 transition-all ${
        selected
          ? 'bg-navy-50 border-navy-300 shadow-sm'
          : canToggle
            ? 'bg-white border-slate-200 hover:border-navy-300 active:bg-slate-50'
            : 'bg-slate-50 border-slate-200 opacity-40 cursor-not-allowed'
      }`}
    >
      <div className="flex items-center gap-3">
        <div className={`shrink-0 ${selected ? 'text-navy-600' : 'text-slate-300'}`}>
          {selected ? <CheckSquare size={22} /> : <Square size={22} />}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-slate-800 text-sm">{event.event_name}</span>
            <span className="text-[10px] font-mono bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded">
              {event.event_code}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            {event.category_name || '—'} · {event.event_kind}
          </p>
        </div>
        {fee != null && (
          <span className={`shrink-0 text-xs font-semibold ${selected ? 'text-navy-700' : 'text-slate-400'}`}>
            BD {Number(fee).toFixed(3)}
          </span>
        )}
      </div>
    </button>
  );
}

// ── Payment summary ───────────────────────────────────────────────────────────
// ── Teacher name row ──────────────────────────────────────────────────────────
function TeacherRow({ label, value, onChange, onSave, saving, readOnly }) {
  return (
    <div className="flex gap-2">
      <input
        value={value}
        onChange={onChange}
        placeholder={label}
        readOnly={readOnly}
        className={`flex-1 rounded-lg border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-navy-400 ${
          readOnly ? 'bg-slate-50 text-slate-500 cursor-default' : 'border-slate-300 bg-white'
        }`}
      />
      {!readOnly && (
        <button
          onClick={onSave}
          disabled={saving || !value.trim()}
          className="rounded-lg bg-navy-700 px-3 py-2.5 text-white text-xs font-semibold disabled:opacity-40 hover:bg-navy-800 active:bg-navy-900 transition-colors flex items-center gap-1"
          aria-label={`Save ${label}`}
        >
          {saving ? (
            <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
          ) : (
            <Save size={14} />
          )}
        </button>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function ParticipantDetail() {
  const { id } = useParams();
  const { token } = useParentAuth();
  const navigate = useNavigate();

  const [participant, setParticipant] = useState(null);
  const [events, setEvents] = useState([]);
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Event selection state
  // savedIds = what's in DB right now (non-withdrawn registrations)
  // selectedIds = what the user currently has checked (may differ)
  const [savedIds, setSavedIds] = useState(new Set());
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [openCats, setOpenCats] = useState(new Set()); // expanded category sections

  // Teacher names: { [eventId]: { dance_teacher: '', music_teacher: '', reg_id } }
  const [teachers, setTeachers] = useState({});
  const [teacherSaving, setTeacherSaving] = useState({}); // { `${eventId}_dance`: bool }
  const [teacherSaved, setTeacherSaved] = useState({});   // flash success

  // Identity-correction state (shown when the Admin flags an issue)
  const [fixForm, setFixForm] = useState(null); // {full_name, dob, cpr_number, ...}
  const [fixBusy, setFixBusy] = useState(false);
  const [fixMsg, setFixMsg] = useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoMsg, setPhotoMsg] = useState('');

  // Final confirmation state
  const [agreed, setAgreed] = useState(false); // must accept rules before confirming
  const [confirming, setConfirming] = useState(false);
  const [confirmResult, setConfirmResult] = useState(null); // {events, email_sent}
  const [balanceDue, setBalanceDue] = useState(null); // null = unknown, gate confirm when > 0
  const [confirmError, setConfirmError] = useState('');

  // Events save state
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [removalReason, setRemovalReason] = useState('');

  // ── Load ────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [cfg, part] = await Promise.all([
        portalApi.config(),
        portalApi.participantGet(token, id),
      ]);
      setConfig(cfg);
      setParticipant(part);

      const evs = await portalApi.events(part.age_group_id, part.gender, 'individual');
      setEvents(evs);

      // Amount still to SUBMIT — gates the Complete Registration button. A payment
      // that's submitted but not yet KCA-confirmed (pending) still counts, matching
      // the server rule. (The "Balance due" figure shown in Payments is confirmed-only.)
      try {
        const s = (await portalApi.fees(token, id))?.summary || {};
        const submitted = Number(s.paid_confirmed || 0) + Number(s.paid_pending || 0);
        setBalanceDue(Math.max(0, Number(s.fees_total || 0) - submitted));
      } catch { setBalanceDue(null); }

      const activeRegs = (part.registrations || []).filter(
        (r) => r.status !== 'withdrawn' && r.status !== 'swapped',
      );
      const ids = new Set(activeRegs.map((r) => r.event_id));
      setSavedIds(new Set(ids));
      setSelectedIds(new Set(ids));

      const tmap = {};
      activeRegs.forEach((r) => {
        tmap[r.event_id] = {
          reg_id: r.id,
          dance_teacher: r.dance_teacher || '',
          music_teacher: r.music_teacher || '',
        };
      });
      setTeachers(tmap);
    } catch (err) {
      setError(err.message || 'Failed to load participant data');
    } finally {
      setLoading(false);
    }
  }, [token, id]);

  useEffect(() => { load(); }, [load]);

  // ── Deadline flags ──────────────────────────────────────────────────────
  const regDeadlinePassed     = config?.reg_deadline          ? new Date() > new Date(config.reg_deadline)          : false;
  const teacherDeadlinePassed = config?.teacher_name_deadline ? new Date() > new Date(config.teacher_name_deadline) : false;
  const maxEvents = config?.max_individual_events ?? null;

  // ── Toggle event ────────────────────────────────────────────────────────
  function toggleEvent(eventId) {
    if (regDeadlinePassed) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(eventId)) {
        next.delete(eventId);
      } else {
        if (maxEvents !== null && next.size >= maxEvents) return prev; // cap
        next.add(eventId);
      }
      return next;
    });
  }

  const isDirty =
    [...selectedIds].some((eid) => !savedIds.has(eid)) ||
    [...savedIds].some((eid) => !selectedIds.has(eid));

  const pendingRemovals = [...savedIds].filter((eid) => !selectedIds.has(eid)).length;

  // ── Save event selection ────────────────────────────────────────────────
  async function handleSaveEvents() {
    if (!isDirty || saving) return;
    const add_event_ids    = [...selectedIds].filter((eid) => !savedIds.has(eid));
    const remove_event_ids = [...savedIds].filter((eid) => !selectedIds.has(eid));

    // Removals require a reason — it goes on the formal refund record.
    if (remove_event_ids.length > 0 && !removalReason.trim()) {
      setSaveError('Please enter a reason for removing events — this is recorded with your refund request.');
      return;
    }

    setSaving(true);
    setSaveError('');
    setSaveSuccess(false);
    try {
      await portalApi.eventsUpdate(token, id, {
        add_event_ids, remove_event_ids,
        removal_reason: remove_event_ids.length > 0 ? removalReason.trim() : undefined,
      });
      setSavedIds(new Set(selectedIds));
      setRemovalReason('');
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
      load(); // refresh to get fresh registration IDs for teacher names
    } catch (err) {
      setSaveError(err.message || 'Failed to save. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  function openFixForm() {
    setFixForm({
      cpr_scan_url: participant.cpr_scan_url || '',
      cpr_scan_back_url: participant.cpr_scan_back_url || '',
    });
    setFixMsg('');
  }

  async function handleFixSave(extra = {}) {
    setFixBusy(true);
    setFixMsg('');
    try {
      await portalApi.participantUpdate(token, id, { ...fixForm, ...extra });
      setFixMsg('Details updated — KCA will re-verify them. Thank you!');
      setFixForm(null);
      load();
    } catch (err) {
      setFixMsg(err.message || 'Update failed.');
    } finally {
      setFixBusy(false);
    }
  }

  async function handlePhotoReplace(file) {
    if (!file) return;
    setPhotoBusy(true);
    setPhotoMsg('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${API_BASE}/api/register/upload`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd,
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || 'Upload failed');
      const updated = await portalApi.photoUpdate(token, id, d.url);
      setParticipant((prev) => ({ ...prev, photo_url: updated.photo_url }));
      setPhotoMsg('Photo updated. Thank you!');
    } catch (err) {
      setPhotoMsg(err.message || 'Photo update failed.');
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleConfirmRegistration() {
    setConfirming(true);
    setConfirmError('');
    try {
      const r = await portalApi.participantConfirm(token, id);
      setConfirmResult(r);
    } catch (err) {
      setConfirmError(err.message || 'Could not confirm registration.');
    } finally {
      setConfirming(false);
    }
  }

  // ── Save teacher name ───────────────────────────────────────────────────
  async function handleSaveTeacher(eventId, teacherType, applyAll = false) {
    const name = teachers[eventId]?.[`${teacherType}_teacher`]?.trim();
    if (!name) return;
    const key = `${eventId}_${teacherType}`;
    setTeacherSaving((prev) => ({ ...prev, [key]: true }));
    try {
      const result = await portalApi.teacherUpdate(token, id, {
        event_id: eventId,
        teacher_type: teacherType,
        teacher_name: name,
        apply_to_all: applyAll || undefined,
      });
      if (applyAll && Array.isArray(result.event_ids)) {
        // Reflect the copied name in every matching row locally
        setTeachers((prev) => {
          const next = { ...prev };
          for (const eid of result.event_ids) {
            next[eid] = { ...(next[eid] || {}), [`${teacherType}_teacher`]: name };
          }
          return next;
        });
      }
      setTeacherSaved((prev) => ({ ...prev, [key]: true }));
      setTimeout(() => setTeacherSaved((prev) => ({ ...prev, [key]: false })), 2500);
    } catch (err) {
      alert(`Could not save teacher name: ${err.message}`);
    } finally {
      setTeacherSaving((prev) => ({ ...prev, [key]: false }));
    }
  }

  function setTeacherField(eventId, field, value) {
    setTeachers((prev) => ({
      ...prev,
      [eventId]: { ...(prev[eventId] || {}), [field]: value },
    }));
  }

  // ── Render guards ────────────────────────────────────────────────────────
  if (loading) return (
    <RegisterLayout showBack backTo="/register/dashboard">
      <Spinner />
    </RegisterLayout>
  );
  if (error) return (
    <RegisterLayout title="Error" showBack backTo="/register/dashboard">
      <Alert variant="danger">{error} — <button onClick={load} className="underline">Retry</button></Alert>
    </RegisterLayout>
  );

  const selectedCount  = selectedIds.size;
  const atMax          = maxEvents !== null && selectedCount >= maxEvents;

  // Active (saved) event IDs, for the teacher-names section
  const activeEventIds = [...savedIds];

  // ── Fees & category grouping ────────────────────────────────────────────
  const memberActive = participant?.membership_status === 'active';
  const feeFor = (ev) => {
    const std = Number(ev.fee_amount || 0);
    if (memberActive && ev.member_fee_amount != null) return Number(ev.member_fee_amount);
    return std;
  };
  const selectedTotal = events
    .filter((e) => selectedIds.has(e.id))
    .reduce((sum, e) => sum + feeFor(e), 0);

  const grouped = [];
  {
    const map = new Map();
    for (const ev of events) {
      const cat = ev.category_name || 'Other';
      if (!map.has(cat)) { map.set(cat, []); grouped.push({ name: cat, events: map.get(cat) ?? [] }); }
      map.get(cat).push(ev);
    }
    grouped.forEach((g) => { g.events = map.get(g.name); });
  }
  const toggleCat = (name) =>
    setOpenCats((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });

  // Teacher names apply ONLY to dance (Natya) and music (Sangeet) events.
  const isDanceEv = (ev) => /natya|dance/i.test(ev?.category_name || '');
  const isMusicEv = (ev) => /sangeet|music|song/i.test(ev?.category_name || '');
  // Build from the child's OWN registrations (each carries its category), not the
  // age/gender-filtered catalog. "Common" events sit in a shared age-group bucket
  // that differs from the child's group, so they are absent from the catalog and
  // were silently dropped from the teacher-name list. Registrations always have
  // them, so every song/dance event now appears.
  const teacherEvents = (participant?.registrations || [])
    .filter((r) => r.status !== 'withdrawn' && r.status !== 'swapped')
    .filter((r) => isDanceEv(r) || isMusicEv(r))
    .map((r) => ({ id: r.event_id, event_name: r.event_name, event_code: r.event_code, category_name: r.category_name }));

  return (
    <RegisterLayout
      title={participant?.full_name}
      subtitle={[participant?.age_group_label || participant?.age_group_code, participant?.school_name]
        .filter(Boolean).join(' · ')}
      showBack
      backTo="/register/dashboard"
    >
      <div className="space-y-6">
        {/* ── Deadline pills ─────────────────────────────────────────────── */}
        <div className="flex flex-wrap gap-2">
          {config?.reg_deadline && (
            <span className={`inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full font-medium border ${
              regDeadlinePassed
                ? 'bg-slate-100 text-slate-500 border-slate-200'
                : 'bg-amber-50 text-amber-700 border-amber-200'
            }`}>
              <Clock size={11} />
              Reg. deadline: {fmtDate(config.reg_deadline)}{regDeadlinePassed ? ' (closed)' : ''}
            </span>
          )}
          {config?.teacher_name_deadline && (
            <span className={`inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full font-medium border ${
              teacherDeadlinePassed
                ? 'bg-slate-100 text-slate-500 border-slate-200'
                : 'bg-blue-50 text-blue-700 border-blue-200'
            }`}>
              <Clock size={11} />
              Teacher names: {fmtDate(config.teacher_name_deadline)}{teacherDeadlinePassed ? ' (closed)' : ''}
            </span>
          )}
        </div>

        {/* ── Admin verification issue (correct & resubmit) ───────────────── */}
        {participant?.admin_verified_status === 'issue' && (
          <div className="rounded-2xl bg-amber-50 border border-amber-300 p-4 space-y-2">
            <p className="text-sm font-semibold text-amber-800">
              KCA found a problem while verifying {participant.full_name}'s details:
            </p>
            <p className="text-sm text-amber-700">{participant.admin_verify_note}</p>
            {fixMsg && <p className="text-xs text-emerald-700">{fixMsg}</p>}
            {!fixForm ? (
              <button onClick={openFixForm}
                className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700">
                Correct the details
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-amber-700">
                  Re-upload the CPR below. To correct the name, date of birth or CPR number, please contact KCA — these can’t be changed here.
                </p>
                <CprScanner token={token} onResult={(r) =>
                  setFixForm((f) => ({
                    ...f,
                    cpr_scan_url: r.cpr_scan_url || f.cpr_scan_url,
                    cpr_scan_back_url: r.cpr_scan_back_url || f.cpr_scan_back_url,
                    cpr_verified_method: 'ocr',
                  }))} />
                <div className="rounded-lg bg-white/60 border border-amber-200 p-2 text-xs text-slate-600 space-y-0.5">
                  <div><span className="text-slate-400">Name:</span> {participant.full_name}</div>
                  <div><span className="text-slate-400">Date of birth:</span> {participant.dob ? String(participant.dob).slice(0, 10) : '—'}</div>
                  <div><span className="text-slate-400">CPR number:</span> {participant.cpr_number}</div>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => setFixForm(null)}
                    className="flex-1 rounded-lg border border-slate-300 py-2 text-sm text-slate-600">
                    Cancel
                  </button>
                  <button onClick={() => handleFixSave()} disabled={fixBusy || photoBusy}
                    className="flex-1 rounded-lg bg-navy-700 py-2 text-sm font-semibold text-white disabled:opacity-60">
                    {fixBusy ? 'Saving…' : 'Save'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {participant?.admin_verified_status === 'verified' && (
          <span className="inline-flex items-center gap-1.5 text-xs px-3 py-1 rounded-full font-medium border bg-emerald-50 text-emerald-700 border-emerald-200">
            <CheckCircle2 size={11} /> Details verified by KCA
          </span>
        )}

        {/* ── Participant photo (any parent can replace, anytime) ──────────── */}
        {participant && (
          <div className="rounded-2xl bg-white border border-slate-200 p-4">
            <p className="text-sm font-semibold text-slate-800 mb-1">Participant photo</p>
            <p className="text-xs text-slate-500 mb-3">
              Used on the result cards. Please upload a clear, recent photo of the child only — not a group photo.
            </p>
            <div className="flex items-center gap-4">
              {asset(participant.photo_url) ? (
                <img src={asset(participant.photo_url)} alt="participant" className="h-24 w-24 rounded-xl object-cover border border-slate-200" />
              ) : (
                <div className="h-24 w-24 rounded-xl border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400 text-center px-1">No photo</div>
              )}
              <div className="flex-1">
                <label className={`inline-flex items-center justify-center rounded-lg border px-4 py-2 text-sm cursor-pointer ${photoBusy ? 'opacity-60 border-slate-300 text-slate-400' : 'border-navy-300 text-navy-700 hover:bg-navy-50'}`}>
                  <input type="file" accept="image/*" className="hidden" disabled={photoBusy}
                    onChange={(e) => { handlePhotoReplace(e.target.files?.[0]); e.target.value = ''; }} />
                  {photoBusy ? 'Uploading…' : participant.photo_url ? 'Replace photo' : 'Upload photo'}
                </label>
                {photoMsg && <p className="mt-2 text-xs text-emerald-700">{photoMsg}</p>}
              </div>
            </div>
          </div>
        )}

        {/* ── Event selection ─────────────────────────────────────────────── */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-semibold text-slate-800 text-base">Events</h2>
            <span className={`text-sm font-semibold rounded-full px-3 py-1 ${
              atMax ? 'bg-red-100 text-red-700' : 'bg-navy-100 text-navy-700'
            }`}>
              {selectedCount}{maxEvents ? ` / ${maxEvents}` : ''}
            </span>
          </div>

          {regDeadlinePassed ? (
            <Alert variant="muted">
              Registration is closed — event selection is locked.
            </Alert>
          ) : atMax && (
            <Alert variant="warn">
              Maximum {maxEvents} events reached. Deselect one to choose a different event.
            </Alert>
          )}

          {events.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-8">
              No events available for this age group.
            </p>
          ) : (
            <div className="space-y-3 mt-3">
              {grouped.map(({ name, events: catEvents }) => {
                const catSelected = catEvents.filter((e) => selectedIds.has(e.id)).length;
                const isOpen = openCats.has(name);
                return (
                  <div key={name} className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                    <button
                      onClick={() => toggleCat(name)}
                      className="w-full flex items-center justify-between px-4 py-3 hover:bg-slate-50 transition-colors"
                    >
                      <span className="flex items-center gap-2 font-medium text-sm text-slate-800">
                        {isOpen ? <ChevronDown size={16} className="text-slate-400" /> : <ChevronRight size={16} className="text-slate-400" />}
                        {name}
                      </span>
                      <span className={`text-xs font-semibold rounded-full px-2.5 py-1 ${
                        catSelected > 0 ? 'bg-navy-100 text-navy-700' : 'bg-slate-100 text-slate-400'
                      }`}>
                        {catSelected} of {catEvents.length} selected
                      </span>
                    </button>
                    {isOpen && (
                      <div className="px-3 pb-3 space-y-2">
                        {catEvents.map((ev) => {
                          const isSelected = selectedIds.has(ev.id);
                          const canToggle  = !regDeadlinePassed && (isSelected || !atMax);
                          return (
                            <EventCard
                              key={ev.id}
                              event={ev}
                              selected={isSelected}
                              canToggle={canToggle}
                              fee={feeFor(ev)}
                              onToggle={() => toggleEvent(ev.id)}
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Running selection summary */}
              <div className="flex items-center justify-between rounded-xl bg-navy-50 border border-navy-200 px-4 py-3">
                <span className="text-sm font-semibold text-navy-800">
                  {selectedCount} event{selectedCount !== 1 ? 's' : ''} selected
                </span>
                <span className="text-sm font-bold text-navy-800">
                  Total: BD {selectedTotal.toFixed(3)}
                </span>
              </div>
            </div>
          )}

          {/* Save button — shown when there are unsaved changes */}
          {isDirty && !regDeadlinePassed && (
            <div className="mt-4 space-y-2">
              {pendingRemovals > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Reason for removing {pendingRemovals} event{pendingRemovals > 1 ? 's' : ''} (required — recorded with your refund request)
                  </label>
                  <textarea
                    value={removalReason}
                    onChange={(e) => setRemovalReason(e.target.value)}
                    rows={2}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:border-navy-500 focus:outline-none"
                    placeholder="e.g. schedule clash, child unavailable…"
                  />
                </div>
              )}
              {saveError && <Alert variant="danger">{saveError}</Alert>}
              <button
                onClick={handleSaveEvents}
                disabled={saving}
                className="w-full rounded-xl bg-navy-700 py-4 text-base font-semibold text-white hover:bg-navy-800 active:bg-navy-900 disabled:opacity-60 transition-colors"
              >
                {saving ? 'Saving…' : 'Save Event Selection'}
              </button>
            </div>
          )}

          {saveSuccess && (
            <Alert variant="success">Events saved successfully!</Alert>
          )}
        </section>

        {/* ── Fees & payment (live from server) ───────────────────────────── */}
        {activeEventIds.length > 0 && (
          <PaymentSection
            token={token}
            participantId={id}
            config={config}
            refreshKey={savedIds.size}
            onChanged={load}
          />
        )}

        {/* ── Teacher names ────────────────────────────────────────────────── */}
        {activeEventIds.length > 0 && (
          <section>
            <h2 className="font-semibold text-slate-800 text-base mb-3">Teacher Names</h2>

            {teacherDeadlinePassed ? (
              <Alert variant="muted">Teacher name submission is closed.</Alert>
            ) : (
              <>
              <p className="text-xs text-slate-500 mb-2">
                Teacher names are needed only for <strong>Dance (Natya)</strong> and{' '}
                <strong>Music (Sangeet)</strong> events. Enter a name and tap{' '}
                <strong>Save</strong> — or use <strong>"Apply to all"</strong> if the same
                teacher prepared your child for every event in that category. If your child
                is self-taught or taught by a parent, write "Not Applicable".
              </p>
              <p className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 mb-3">
                Note: teacher names are collected solely to decide the Best Dance Teacher and
                Best Music Teacher awards — they are not used for any other purpose.
              </p>
              </>
            )}

            {teacherEvents.length === 0 ? (
              <Alert variant="muted">
                None of the selected events require a teacher name.
              </Alert>
            ) : (
              <div className="space-y-3">
                {teacherEvents.map((ev) => {
                  const eventId = ev.id;
                  const t = teachers[eventId] || {};
                  const type = isDanceEv(ev) ? 'dance' : 'music';
                  const field = `${type}_teacher`;
                  const catCount = teacherEvents.filter((e) =>
                    (type === 'dance' ? isDanceEv(e) : isMusicEv(e))).length;

                  return (
                    <div key={eventId} className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
                      <div>
                        <p className="font-medium text-sm text-slate-700">{ev.event_name}</p>
                        <p className="text-xs text-slate-400 mt-0.5">
                          {ev.category_name} · {ev.event_code}
                        </p>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-500 mb-1">
                          {type === 'dance' ? 'Dance teacher' : 'Music teacher'}
                        </label>
                        <TeacherRow
                          label={`${type === 'dance' ? 'Dance' : 'Music'} teacher name`}
                          value={t[field] || ''}
                          onChange={(e) => setTeacherField(eventId, field, e.target.value)}
                          onSave={() => handleSaveTeacher(eventId, type)}
                          saving={teacherSaving[`${eventId}_${type}`]}
                          readOnly={teacherDeadlinePassed}
                        />
                        {teacherSaved[`${eventId}_${type}`] && (
                          <p className="text-xs text-emerald-600 mt-1">✓ Saved</p>
                        )}
                        {!teacherDeadlinePassed && catCount > 1 && (t[field] || '').trim() && (
                          <button
                            onClick={() => handleSaveTeacher(eventId, type, true)}
                            disabled={teacherSaving[`${eventId}_${type}`]}
                            className="mt-2 text-xs font-medium text-navy-600 underline hover:text-navy-800 disabled:opacity-50"
                          >
                            Apply this name to all {catCount} {type === 'dance' ? 'Dance' : 'Music'} events
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* ── Complete registration ────────────────────────────────────────── */}
        {activeEventIds.length > 0 && (
          <section>
            {confirmResult ? (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-300 p-5 text-center space-y-1.5">
                <CheckCircle2 size={28} className="mx-auto text-emerald-600" />
                <p className="font-semibold text-emerald-800">
                  Registration received &amp; saved!
                </p>
                <p className="text-sm text-emerald-700">
                  {participant?.full_name} is registered for {confirmResult.events} event{confirmResult.events !== 1 ? 's' : ''}.
                  {confirmResult.email_sent
                    ? ' A confirmation email with all the details has been sent to you.'
                    : ' A confirmation will be sent to you by KCA.'}
                </p>
                <p className="text-xs text-emerald-600">
                  You can return to this page to make changes until the registration deadline.
                </p>
              </div>
            ) : null}

            {!confirmResult && participant?.confirmed_at && (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-300 p-5 text-center space-y-1.5">
                <CheckCircle2 size={28} className="mx-auto text-emerald-600" />
                <p className="font-semibold text-emerald-800">Registration complete</p>
                <p className="text-sm text-emerald-700">
                  {participant?.full_name} is registered for {activeEventIds.length} event{activeEventIds.length !== 1 ? 's' : ''}.
                  You can still make changes to the events above until the registration deadline — your registration stays confirmed.
                </p>
              </div>
            )}

            {confirmResult && (
              <div className="mt-3 rounded-2xl bg-navy-50 border border-navy-200 p-5 space-y-2">
                <p className="flex items-center gap-2 font-semibold text-navy-800">
                  <Smartphone size={18} /> Stay updated on your phone
                </p>
                <p className="text-sm text-navy-700">
                  Use the Talent Scan app to follow the schedule, get updates, and see
                  {' '}{participant?.full_name?.split(' ')[0] || 'your child'}&apos;s results as they are published.
                </p>
                <div className="flex flex-col gap-2 pt-1 sm:flex-row">
                  <a href={PWA_LOGIN_URL} target="_blank" rel="noreferrer"
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-navy-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 transition-colors">
                    My results & schedule <ExternalLink size={15} />
                  </a>
                  <a href={PWA_BOARD_URL} target="_blank" rel="noreferrer"
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-navy-300 px-4 py-2.5 text-sm font-semibold text-navy-700 hover:bg-navy-100 transition-colors">
                    Public results board <ExternalLink size={15} />
                  </a>
                </div>
                <p className="text-xs text-navy-400">
                  Sign in with your child&apos;s CPR number. Tip: add the page to your home screen for quick access.
                </p>
              </div>
            )}

            {!confirmResult && !participant?.confirmed_at && (
              <div className="space-y-2">
                {confirmError && <Alert variant="danger">{confirmError}</Alert>}

                {/* Agreement to the General Rules & Regulations (§ required before submit) */}
                <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span className="text-sm text-slate-600">
                    I have read and agree to the{' '}
                    {asset(config?.rules_pdf_url) ? (
                      <a href={asset(config.rules_pdf_url)} target="_blank" rel="noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-navy-700 hover:underline">
                        General Rules &amp; Regulations <FileText size={13} />
                      </a>
                    ) : (
                      <span className="font-semibold text-navy-700">General Rules &amp; Regulations</span>
                    )}
                    {' '}published by KCA.
                  </span>
                </label>

                <button
                  onClick={handleConfirmRegistration}
                  disabled={confirming || isDirty || !agreed || (balanceDue != null && balanceDue > 0)}
                  className="w-full rounded-xl bg-emerald-600 py-4 text-base font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors"
                >
                  {confirming ? 'Confirming…' : 'Complete Registration ✓'}
                </button>
                <p className="text-xs text-slate-400 text-center">
                  {isDirty
                    ? 'Save your event selection first, then complete the registration.'
                    : (balanceDue != null && balanceDue > 0)
                      ? 'Make the payment above first — registration completes once payment is submitted.'
                      : !agreed
                        ? 'Please tick the box above to agree to the rules before completing.'
                        : 'Confirms your registration and emails you the full summary.'}
                </p>
              </div>
            )}
          </section>
        )}
      </div>
    </RegisterLayout>
  );
}
