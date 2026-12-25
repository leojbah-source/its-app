// src/pages/Judges.jsx
// Judge PROFILES only — create/edit, brief + detailed (MC) bios, fields of
// expertise, blacklist (rule #10). Event assignment and briefing OTPs now live
// on the Schedule page (event level), where 3 judges are picked per event from
// those whose expertise matches the event's category.
import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { RefreshCw, Plus, Gavel, Ban, ShieldCheck, Trash2, Save, ClipboardCheck, MailPlus, Gauge, MessageCircle, Download } from 'lucide-react';
import AdminLayout from '../components/layout/AdminLayout';
import { Card, Badge } from '../components/ui/Card';
import Button from '../components/ui/Button';
import Drawer from '../components/ui/Drawer';
import ConfirmDialog from '../components/ui/ConfirmDialog';
import { Input, Textarea } from '../components/ui/FormField';
import { PageLoader, ErrorBanner, EmptyState } from '../components/ui/States';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { judgesApi, categoriesApi, noticesApi, API_BASE } from '../api/client';

const MANAGE_ROLES = ['SuperAdmin', 'Chairman'];
const asset = (u) => (!u ? null : /^https?:\/\//.test(u) ? u : `${API_BASE}${u}`);
const blank = () => ({ full_name: '', bio: '', detailed_bio: '', category_bios: {}, expertise: [], phone: '', whatsapp: '', email: '', photo_url: '' });

function ExpertisePicker({ categories, value, onChange }) {
  const toggle = (code) => {
    const has = value.includes(code);
    onChange(has ? value.filter((c) => c !== code) : [...value, code]);
  };
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-navy-800">Fields of expertise</label>
      <p className="mb-2 text-xs text-slate-500">Categories this judge can adjudicate — event assignment shows only judges whose expertise matches the event's category.</p>
      <div className="flex flex-wrap gap-1.5">
        {categories.map((c) => {
          const on = value.includes(c.code);
          return (
            <button key={c.id} type="button" onClick={() => toggle(c.code)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                on ? 'border-navy-600 bg-navy-600 text-white' : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}`}>
              {c.name}
            </button>
          );
        })}
        {categories.length === 0 && <span className="text-xs text-slate-400">No categories configured.</span>}
      </div>
    </div>
  );
}

const DEFAULT_WA_MSG = "Dear Judge, thank you for being part of KCA-BFC The Indian Talent Scan 2026. Please find attached our heartfelt note of appreciation.\n\n— Leo Joseph, Chairman, Organizing Committee";

// Bahrain 8-digit local numbers need the 973 country code for wa.me links.
function toWaNumber(num) {
  const d = String(num || '').replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.startsWith('00')) return d.slice(2);
  if (d.length === 8) return '973' + d;
  return d;
}

// One-tap WhatsApp panel: opens each judge's chat with the message pre-filled.
// WhatsApp links can't attach media, so the user saves the letter image and
// attaches it per chat (it still arrives as a photo).
function WhatsAppJudges({ open, onClose, judges, token }) {
  const [msg, setMsg] = useState(DEFAULT_WA_MSG);
  const [imgUrl, setImgUrl] = useState('');
  const [imgBusy, setImgBusy] = useState(false);
  const [sent, setSent] = useState({});
  const fileRef = useRef(null);

  const recipients = (judges || []).filter((j) => !j.is_blacklisted && (j.whatsapp || j.phone));
  const missing = (judges || []).filter((j) => !j.is_blacklisted && !(j.whatsapp || j.phone));
  const sentCount = recipients.filter((j) => sent[j.id]).length;

  async function pickImage(e) {
    const f = e.target.files?.[0]; if (!f) return;
    setImgBusy(true);
    try { const r = await noticesApi.uploadFile(token, f); setImgUrl(r.url || ''); }
    catch { setImgUrl(URL.createObjectURL(f)); }
    finally { setImgBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }
  function openWa(j) {
    const n = toWaNumber(j.whatsapp || j.phone);
    if (!n) return;
    window.open(`https://wa.me/${n}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
    setSent((prev) => ({ ...prev, [j.id]: true }));
  }

  return (
    <Drawer open={open} onClose={onClose} width="max-w-2xl"
      title="WhatsApp the judges"
      subtitle="Opens each judge's WhatsApp chat with your message ready. Attach the letter image and send."
      footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="flex flex-col gap-5">
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
          WhatsApp links can't attach the image for you. Save the letter image below to the phone or computer you're sending from, then for each judge tap <b>WhatsApp</b>, attach that image, and press send.
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-navy-800">Letter image</label>
          <div className="flex items-start gap-3">
            <div className="h-36 w-28 shrink-0 overflow-hidden rounded border border-slate-200 bg-slate-50">
              {imgUrl ? <img src={asset(imgUrl)} alt="Letter" className="h-full w-full object-contain" /> : <div className="flex h-full w-full items-center justify-center text-[11px] text-slate-400">No image</div>}
            </div>
            <div className="text-sm">
              <label className={`inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50 ${imgBusy ? 'opacity-60' : ''}`}>
                {imgBusy ? 'Uploading…' : (imgUrl ? 'Change image' : 'Upload letter image')}
                <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pickImage} disabled={imgBusy} />
              </label>
              {imgUrl && <a href={asset(imgUrl)} download className="ml-2 inline-block text-xs font-medium text-navy-600 underline">Save image</a>}
              <p className="mt-2 text-[11px] text-slate-400">On a phone, open this panel on the phone, tap &ldquo;Save image&rdquo;, then use the WhatsApp buttons and attach it from your gallery.</p>
            </div>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-sm font-medium text-navy-800">Message (the text sent with the photo)</label>
          <textarea rows={4} value={msg} onChange={(e) => setMsg(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300" />
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium text-navy-800">Judges ({recipients.length})</span>
            <span className="text-xs text-slate-400">{sentCount}/{recipients.length} opened</span>
          </div>
          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {recipients.map((j) => (
              <div key={j.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-slate-800">{j.full_name}</div>
                  <div className="text-xs text-slate-400">{j.whatsapp || j.phone}</div>
                </div>
                <div className="flex items-center gap-2">
                  {sent[j.id] && <span className="text-[11px] text-emerald-600">opened</span>}
                  <button onClick={() => openWa(j)}
                    className="inline-flex items-center gap-1 rounded-md bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700">
                    <MessageCircle size={13} /> WhatsApp
                  </button>
                </div>
              </div>
            ))}
            {recipients.length === 0 && <div className="px-3 py-4 text-center text-xs text-slate-400">No judges have a WhatsApp or phone number.</div>}
          </div>
          {missing.length > 0 && <p className="mt-2 text-[11px] text-amber-600">{missing.length} judge(s) have no number and are not listed: {missing.map((j) => j.full_name).join(', ')}.</p>}
        </div>
      </div>
    </Drawer>
  );
}

export default function Judges() {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const canManage = MANAGE_ROLES.includes(user?.role);
  const [waOpen, setWaOpen] = useState(false);

  const [judges, setJudges] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState('');

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [draft, setDraft] = useState(blank());
  const [photoBusy, setPhotoBusy] = useState(false);
  const [cropSrc, setCropSrc] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [saving, setSaving] = useState(false);

  const [blk, setBlk] = useState(null);
  const [blkReason, setBlkReason] = useState('');
  const [del, setDel] = useState(null);
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [exporting, setExporting] = useState(false);

  async function downloadJudges() {
    setExporting(true);
    try {
      const blob = await judgesApi.exportXlsx(token);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'judges.xlsx';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) { setFlash(e.message || 'Could not export judges.'); }
    finally { setExporting(false); }
  }

  const catName = (code) => categories.find((c) => c.code === code)?.name || code;

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [j, cats] = await Promise.all([
        judgesApi.list(token),
        categoriesApi.list(token).catch(() => []),
      ]);
      setJudges(j); setCategories(cats);
    } catch (err) { setError(err.message || 'Failed to load judges'); }
    finally { setLoading(false); }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  function openNew() { setDraft(blank()); setEditingId(null); setDrawerOpen(true); }
  function openEdit(j) {
    setDraft({
      full_name: j.full_name || '', bio: j.bio || '', detailed_bio: j.detailed_bio || '',
      category_bios: (j.category_bios && typeof j.category_bios === 'object') ? j.category_bios : {},
      expertise: Array.isArray(j.expertise) ? j.expertise : [],
      phone: j.phone || '', whatsapp: j.whatsapp || '', email: j.email || '', photo_url: j.photo_url || '',
    });
    setEditingId(j.id); setDrawerOpen(true);
  }
  function onPhotoPick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setCropSrc(reader.result);
    reader.readAsDataURL(file);
  }
  async function uploadCropped(blob) {
    setPhotoBusy(true);
    try {
      const r = await judgesApi.uploadPhoto(token, blob);
      setDraft((d) => ({ ...d, photo_url: r.url }));
      setCropSrc(null);
    } catch (err) { setFlash(err.message); }
    finally { setPhotoBusy(false); }
  }

  async function save() {
    if (!draft.full_name.trim()) { setFlash('Full name is required.'); return; }
    setSaving(true);
    try {
      if (editingId) await judgesApi.update(token, editingId, draft);
      else await judgesApi.create(token, draft);
      setDrawerOpen(false); setFlash(editingId ? 'Judge updated.' : 'Judge added.'); load();
    } catch (err) { setFlash(err.message); }
    finally { setSaving(false); }
  }

  async function doBlacklist() {
    try { await judgesApi.blacklist(token, blk.id, blkReason); setBlk(null); setBlkReason(''); setFlash('Judge blacklisted.'); load(); }
    catch (err) { setFlash(err.message); }
  }
  async function unblacklist(j) {
    try { await judgesApi.unblacklist(token, j.id); setFlash('Blacklist lifted.'); load(); }
    catch (err) { setFlash(err.message); }
  }
  async function doDelete() {
    try { await judgesApi.remove(token, del.id); setDel(null); setFlash('Judge deleted.'); load(); }
    catch (err) { setDel(null); setFlash(err.message); }
  }
  async function resetSession(j) {
    try { await judgesApi.resetSession(token, j.id); setFlash(`Login session reset for ${j.full_name} — they can sign in again.`); load(); }
    catch (err) { setFlash(err.message); }
  }

  const filteredJudges = useMemo(() => {
    const q = query.trim().toLowerCase();
    return judges.filter((j) =>
      (!q || (j.full_name || '').toLowerCase().includes(q) || (j.bio || '').toLowerCase().includes(q))
      && (!catFilter || (j.expertise || []).includes(catFilter)));
  }, [judges, query, catFilter]);

  return (
    <AdminLayout
      title="Judges"
      subtitle="Judge profiles and fields of expertise. Assign judges to events (and send briefing OTPs) from the Schedule page."
      actions={(
        <div className="flex gap-2">
          <Button variant="outline" icon={MailPlus} onClick={() => navigate('/admin/judging/judge-invite')}>
            Invite a judge
          </Button>
          <Button variant="outline" icon={ClipboardCheck} onClick={() => navigate('/admin/judging/judge-review')}>
            Judge review
          </Button>
          <Button variant="outline" icon={Gauge} onClick={() => navigate('/admin/judging/judge-performance')}>
            Performance
          </Button>
          {canManage && <Button variant="outline" icon={Download} onClick={downloadJudges} disabled={exporting}>{exporting ? 'Exporting…' : 'Export Excel'}</Button>}
          {canManage && <Button variant="outline" icon={MessageCircle} onClick={() => setWaOpen(true)}>WhatsApp judges</Button>}
        </div>
      )}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by judge name…"
            className="w-56 rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300"
          />
          <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300">
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}
          </select>
          {(query || catFilter) && (
            <button onClick={() => { setQuery(''); setCatFilter(''); }} className="text-xs font-medium text-navy-600 underline">Clear</button>
          )}
          <span className="text-sm text-slate-500">{filteredJudges.length}{filteredJudges.length !== judges.length ? ` of ${judges.length}` : ''} judge(s)</span>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" icon={RefreshCw} onClick={load}>Refresh</Button>
          {canManage && <Button variant="primary" icon={Plus} onClick={openNew}>Add judge</Button>}
        </div>
      </div>

      {flash && <div className="mb-3 rounded-md border border-navy-200 bg-navy-50 px-3 py-2 text-sm text-navy-700">{flash}</div>}

      {loading ? <PageLoader label="Loading judges…" />
        : error ? <ErrorBanner message={error} onRetry={load} />
        : judges.length === 0 ? (
          <Card><EmptyState icon={Gavel} title="No judges yet" description={canManage ? 'Add your first judge, then assign them to events from the Schedule page.' : 'No judges have been added yet.'} /></Card>
        ) : (
          <Card className="overflow-hidden p-0">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2">Judge</th>
                  <th className="px-4 py-2">Expertise</th>
                  <th className="px-4 py-2">Contact</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredJudges.length === 0 && (
                  <tr><td colSpan={5} className="px-4 py-8 text-center text-sm text-slate-400">No judges match your search.</td></tr>
                )}
                {filteredJudges.map((j) => (
                  <tr key={j.id} className="align-top">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div onClick={() => canManage && openEdit(j)} className={`h-10 w-10 shrink-0 overflow-hidden rounded-full border border-slate-200 bg-slate-100 ${canManage ? 'cursor-pointer' : ''}`} title={canManage ? 'Edit judge' : ''}>
                          {j.photo_url ? <img src={asset(j.photo_url)} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full w-full items-center justify-center text-slate-300"><Gavel size={16} /></div>}
                        </div>
                        <div>
                          {canManage
                            ? <button type="button" onClick={() => openEdit(j)} className="text-left font-medium text-navy-800 hover:text-navy-600 hover:underline" title="Edit judge">{j.full_name}</button>
                            : <div className="font-medium text-navy-800">{j.full_name}</div>}
                          {j.bio && <div className="text-xs text-slate-500 max-w-xs">{j.bio}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {(j.expertise || []).length === 0 && <span className="text-xs text-slate-400">—</span>}
                        {(j.expertise || []).map((code) => (
                          <span key={code} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{catName(code)}</span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {j.phone || j.whatsapp || j.email ? (
                        <>
                          {j.phone && <div>{j.phone}</div>}
                          {j.email && <div>{j.email}</div>}
                        </>
                      ) : j.has_contact ? <span className="text-slate-400 italic">restricted</span>
                        : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="px-4 py-3">
                      {j.is_blacklisted ? <Badge tone="danger">Blacklisted</Badge> : <Badge tone="success">Active</Badge>}
                      {j.session_active && <span className="ml-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700" title="This judge is currently signed in on a device">Signed in</span>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {canManage && <Button size="sm" variant="ghost" onClick={() => openEdit(j)}>Edit</Button>}
                        {canManage && (j.is_blacklisted
                          ? <Button size="sm" variant="ghost" icon={ShieldCheck} onClick={() => unblacklist(j)}>Unblock</Button>
                          : <Button size="sm" variant="ghost" icon={Ban} onClick={() => { setBlk(j); setBlkReason(''); }}>Blacklist</Button>)}
                        {canManage && j.session_active && <Button size="sm" variant="ghost" onClick={() => resetSession(j)} title="Clear this judge's login lock so they can sign in again">Reset login</Button>}
                        {canManage && <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDel(j)} title="Delete" />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

      <WhatsAppJudges open={waOpen} onClose={() => setWaOpen(false)} judges={judges} token={token} />

      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={editingId ? 'Edit judge' : 'New judge'}
        subtitle="Contact details are visible only to SuperAdmin and Chairman."
        footer={<>
          <Button variant="outline" onClick={() => setDrawerOpen(false)}>Discard</Button>
          <Button variant="primary" icon={Save} loading={saving} onClick={save}>Save judge</Button>
        </>}>
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div className="h-28 w-28 shrink-0 overflow-hidden rounded-full border border-slate-200 bg-slate-100">
              {draft.photo_url ? <img src={asset(draft.photo_url)} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full w-full items-center justify-center text-slate-300"><Gavel size={40} /></div>}
            </div>
            <div className="text-sm">
              <label className={`inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50 ${photoBusy ? 'opacity-60' : ''}`}>
                {photoBusy ? 'Uploading…' : (draft.photo_url ? 'Change photo' : 'Add photo')}
                <input type="file" accept="image/*" className="hidden" onChange={onPhotoPick} disabled={photoBusy} />
              </label>
              {draft.photo_url && <button type="button" onClick={() => setDraft((d) => ({ ...d, photo_url: '' }))} className="ml-2 text-xs text-slate-400 underline">remove</button>}
            </div>
          </div>
          <Input label="Full name" required value={draft.full_name} onChange={(e) => setDraft({ ...draft, full_name: e.target.value })} />
          <Textarea label="Brief bio" hint="Short blurb for public judge lists." value={draft.bio} onChange={(e) => setDraft({ ...draft, bio: e.target.value })} />
          <Textarea label="Detailed bio (MC introduction)" hint="Read aloud by the MCs to introduce the judge; the MC script pulls this for the 3 judges on an event." value={draft.detailed_bio} onChange={(e) => setDraft({ ...draft, detailed_bio: e.target.value })} />
          <ExpertisePicker categories={categories} value={draft.expertise} onChange={(expertise) => setDraft({ ...draft, expertise })} />
          {draft.expertise.length > 0 && (
            <div>
              <label className="mb-1 block text-sm font-medium text-navy-800">Category-specific MC introductions (optional)</label>
              <p className="mb-2 text-xs text-slate-500">If filled, the MC script uses this instead of the general detailed bio when introducing the judge for an event in that category. Leave blank to use the general one above.</p>
              <div className="space-y-3">
                {draft.expertise.map((code) => (
                  <div key={code}>
                    <label className="mb-1 block text-xs font-semibold text-slate-600">{catName(code)}</label>
                    <textarea rows={3} value={(draft.category_bios && draft.category_bios[code]) || ''}
                      onChange={(e) => setDraft((d) => ({ ...d, category_bios: { ...(d.category_bios || {}), [code]: e.target.value } }))}
                      placeholder="Leave blank to use the general detailed bio above."
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-300" />
                  </div>
                ))}
              </div>
            </div>
          )}
          <Input label="Phone" hint="Used for the briefing login OTP (sent from the Schedule page)." value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />
          <Input label="WhatsApp" value={draft.whatsapp} onChange={(e) => setDraft({ ...draft, whatsapp: e.target.value })} />
          <Input label="Email" type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
        </div>
      </Drawer>

      <ConfirmDialog open={!!blk} title={`Blacklist ${blk?.full_name || ''}?`}
        description="Blacklisted judges can only be assigned to events with Chairman confirmation (rule #10)."
        confirmLabel="Blacklist" variant="danger"
        onCancel={() => setBlk(null)} onConfirm={doBlacklist}>
        <Textarea label="Reason (required)" value={blkReason} onChange={(e) => setBlkReason(e.target.value)} />
      </ConfirmDialog>

      <ConfirmDialog open={!!del} title={`Delete ${del?.full_name || ''}?`}
        description="This permanently removes the judge. Judges with event assignments cannot be deleted — blacklist them instead."
        confirmLabel="Delete" variant="danger"
        onCancel={() => setDel(null)} onConfirm={doDelete} />
      {cropSrc && <PhotoCropper src={cropSrc} busy={photoBusy} onCancel={() => setCropSrc(null)} onConfirm={uploadCropped} />}
    </AdminLayout>
  );
}

function PhotoCropper({ src, busy, onCancel, onConfirm }) {
  const V = 300;                         // circular viewport size (px)
  const imgRef = useRef(null);
  const [nat, setNat] = useState({ w: 0, h: 0 });
  const [base, setBase] = useState(1);   // scale that makes the shorter side = V at zoom 1
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 }); // image top-left relative to viewport
  const drag = useRef(null);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function clampOff(x, y, scale) {
    const dw = nat.w * scale, dh = nat.h * scale;
    return { x: clamp(x, V - dw, 0), y: clamp(y, V - dh, 0) };
  }
  function onImgLoad(e) {
    const nw = e.target.naturalWidth, nh = e.target.naturalHeight;
    const b = V / Math.min(nw, nh);
    setNat({ w: nw, h: nh }); setBase(b); setZoom(1);
    setOff({ x: (V - nw * b) / 2, y: (V - nh * b) / 2 });
  }
  function applyZoom(nz) {
    const z = clamp(nz, 1, 6);
    const old = base * zoom, ns = base * z;
    const cx = (V / 2 - off.x) / old, cy = (V / 2 - off.y) / old;
    setZoom(z);
    setOff(clampOff(V / 2 - cx * ns, V / 2 - cy * ns, ns));
  }
  function startDrag(e) {
    e.preventDefault();
    const pt = 'touches' in e ? e.touches[0] : e;
    drag.current = { px: pt.clientX, py: pt.clientY, ox: off.x, oy: off.y };
  }
  function moveDrag(e) {
    if (!drag.current) return;
    const pt = 'touches' in e ? e.touches[0] : e;
    const scale = base * zoom;
    setOff(clampOff(drag.current.ox + (pt.clientX - drag.current.px), drag.current.oy + (pt.clientY - drag.current.py), scale));
  }
  function endDrag() { drag.current = null; }
  function onWheel(e) { e.preventDefault(); applyZoom(zoom * (1 - e.deltaY * 0.0015)); }

  function confirm() {
    const img = imgRef.current;
    if (!img || !nat.w) return;
    const scale = base * zoom, out = 512;
    const sSize = V / scale, sx = -off.x / scale, sy = -off.y / scale;
    const canvas = document.createElement('canvas');
    canvas.width = out; canvas.height = out;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sSize, sSize, 0, 0, out, out);
    canvas.toBlob((blob) => { if (blob) onConfirm(blob); }, 'image/jpeg', 0.9);
  }

  const dw = nat.w * base * zoom, dh = nat.h * base * zoom;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onMouseMove={moveDrag} onMouseUp={endDrag} onMouseLeave={endDrag} onTouchMove={moveDrag} onTouchEnd={endDrag}>
      <div className="w-full max-w-md rounded-xl bg-white p-4 shadow-xl">
        <h3 className="mb-1 text-base font-semibold text-navy-800">Crop photo</h3>
        <p className="mb-3 text-xs text-slate-500">Drag the photo to position the face in the circle, and zoom with the slider or mouse wheel.</p>
        <div className="flex justify-center">
          <div className="relative overflow-hidden rounded-full border-2 border-white bg-slate-900 shadow-inner"
            style={{ width: V, height: V, touchAction: 'none', cursor: 'move' }}
            onMouseDown={startDrag} onTouchStart={startDrag} onWheel={onWheel}>
            <img ref={imgRef} src={src} alt="" onLoad={onImgLoad} draggable={false}
              style={{ position: 'absolute', left: off.x, top: off.y, width: dw || 'auto', height: dh || 'auto', maxWidth: 'none', userSelect: 'none', pointerEvents: 'none' }} />
          </div>
        </div>
        {nat.w > 0 && (
          <div className="mt-3 flex items-center gap-2">
            <span className="text-xs text-slate-500">Zoom</span>
            <input type="range" min={1} max={6} step={0.01} value={zoom} onChange={(e) => applyZoom(Number(e.target.value))} className="flex-1" />
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button onClick={confirm} disabled={busy || !nat.w}>{busy ? 'Uploading…' : 'Use photo'}</Button>
        </div>
      </div>
    </div>
  );
}
