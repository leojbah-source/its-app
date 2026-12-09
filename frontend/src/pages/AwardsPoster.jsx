// src/pages/AwardsPoster.jsx
// Results Poster for the championship & special award winners. One A4 landscape
// page per TWO winners (side by side): page header carries the KCA / ITS / BFC
// logos and the event title; each winner shows the award title above the photo
// and name/school/points below. Colourful, print-ready. Photos default to each
// winner's registered photo and can be replaced for the poster.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Printer, Camera, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { awardsApi, API_BASE } from '../api/client';

const asset = (u) => (!u ? null : /^https?:\/\//.test(u) ? u : `${API_BASE}${u}`);

const AWARD_THEME = (a) => {
  const t = a.award || '';
  if (t.startsWith('Kalathilakam')) return { d: '#8a0f3a', m: '#c2185b', g: '#f6c744' };
  if (t.startsWith('Kalaprathibha')) return { d: '#122a63', m: '#2a53c9', g: '#f6c744' };
  if (t.startsWith('Natya')) return { d: '#3f1468', m: '#7a39b5', g: '#f3b2e6' };
  if (t.startsWith('Sangeet')) return { d: '#083b43', m: '#0e9aa7', g: '#7fe6ea' };
  if (t.startsWith('Kala Ratna')) return { d: '#6b3406', m: '#c47a12', g: '#ffd98a' };
  if (t.startsWith('Sahitya')) return { d: '#0e3f22', m: '#1f8a44', g: '#8ff0a6' };
  if (t.startsWith('KCA Special')) return { d: '#0a4a44', m: '#0f766e', g: '#7fe9d8' };
  const n = Number((String(a.scope).match(/\d+/) || [1])[0]);
  const G = [['#13471b', '#2f8a36', '#9fe38f'], ['#112a66', '#2a53c9', '#9fbcff'],
             ['#34155c', '#7a39b5', '#cda6ef'], ['#063b43', '#0e9aa7', '#8fe6ec'],
             ['#58101f', '#c22a46', '#f7a7b5']];
  const c = G[(((n - 1) % 5) + 5) % 5];
  return { d: c[0], m: c[1], g: c[2] };
};

function SafeImg({ src, style, fallback }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  if (!src || failed) return fallback || null;
  return <img crossOrigin="anonymous" src={src} alt="" onError={() => setFailed(true)} style={{ objectFit: 'contain', ...style }} />;
}

function Stars({ color }) {
  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
      {[[6, 8, 15], [90, 12, 12], [16, 70, 11], [82, 74, 13], [45, 6, 9], [94, 48, 10]].map((s, i) => (
        <div key={i} style={{ position: 'absolute', left: `${s[0]}%`, top: `${s[1]}%`, color, opacity: 0.45, fontSize: s[2], lineHeight: 1 }}>★</div>
      ))}
    </div>
  );
}

function WinnerCard({ a, idx, photoOverride, onPhoto }) {
  const th = AWARD_THEME(a);
  const fileRef = useRef(null);
  const photo = photoOverride || asset(a.photo_url);
  const title = a.award.replace(/ \(.*\)/, '');
  const sub = a.award.match(/\((.*)\)/)?.[1] || '';
  return (
    <div style={{
      position: 'relative', flex: 1, minWidth: 0, borderRadius: 18, overflow: 'hidden', color: '#fff',
      display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center',
      background: `linear-gradient(160deg, ${th.d} 0%, ${th.m} 78%, ${th.d} 150%)`,
      border: `3px solid ${th.g}`, boxShadow: '0 6px 16px rgba(0,0,0,.16)', padding: '20px 18px 22px',
    }}>
      <Stars color={th.g} />
      <div style={{ position: 'relative', display: 'inline-block', background: th.g, color: th.d, fontWeight: 800, fontSize: 12.5, letterSpacing: 1, padding: '3px 14px', borderRadius: 999, textTransform: 'uppercase' }}>
        {a.scope}{sub ? ` · ${sub}` : ''}
      </div>
      <div style={{ position: 'relative', fontSize: 27, fontWeight: 900, marginTop: 8, lineHeight: 1.05, textShadow: '0 1px 2px rgba(0,0,0,.25)' }}>{title}</div>

      <div style={{ position: 'relative', width: 224, height: 224, margin: '16px 0 14px' }}>
        <div style={{ position: 'absolute', inset: -6, borderRadius: '50%', background: `conic-gradient(${th.g}, #fff6d6, ${th.g}, #fff6d6, ${th.g})` }} />
        <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', overflow: 'hidden', background: '#dfe3ea', border: '5px solid #fff' }}>
          <SafeImg src={photo} style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            fallback={<div style={{ display: 'flex', width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', color: '#9aa2ad', fontSize: 64 }}>{(a.name || '?').charAt(0)}</div>} />
        </div>
        <div style={{ position: 'absolute', bottom: -4, left: '50%', transform: 'translateX(-50%)', background: th.g, color: th.d, width: 48, height: 48, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '3px solid #fff', fontSize: 26, boxShadow: '0 2px 5px rgba(0,0,0,.3)' }}>🏆</div>
      </div>

      <div style={{ position: 'relative', fontSize: 30, fontWeight: 900, textTransform: 'uppercase', letterSpacing: 0.3, lineHeight: 1.05 }}>{a.name}</div>
      <div style={{ position: 'relative', fontSize: 15, opacity: 0.95, marginTop: 5 }}>{a.school}</div>
      {a.points != null && (
        <div style={{ position: 'relative', marginTop: 12, display: 'inline-flex', alignItems: 'center', gap: 8, background: 'rgba(255,255,255,.16)', padding: '6px 16px', borderRadius: 999, fontWeight: 700 }}>
          <span style={{ color: th.g }}>★</span> {Number(a.points).toFixed(1)} points
        </div>
      )}

      <button className="no-print" onClick={() => fileRef.current?.click()}
        style={{ position: 'absolute', top: 10, right: 10, display: 'inline-flex', alignItems: 'center', gap: 5, background: 'rgba(0,0,0,.35)', color: '#fff', border: 'none', borderRadius: 8, padding: '5px 9px', fontSize: 11, cursor: 'pointer' }}>
        <Camera size={13} /> Change
      </button>
      <input ref={fileRef} type="file" accept="image/*" className="no-print" style={{ display: 'none' }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onPhoto(idx, URL.createObjectURL(f)); e.target.value = ''; }} />
    </div>
  );
}

function PageHeader({ data }) {
  const its = asset(data.its_logo_url);
  const kca = asset(data.kca_logo_url);
  const bfc = asset(data.sponsor_logo_url);
  const logo = (src) => <SafeImg src={src} style={{ height: 58, maxWidth: 120 }} fallback={null} />;
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, paddingBottom: 10, borderBottom: '3px solid #c9a227' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 120 }}>{logo(kca)}{logo(its)}</div>
      <div style={{ textAlign: 'center', flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 22, fontWeight: 900, color: '#17357e', letterSpacing: 0.3, lineHeight: 1.1 }}>{data.year_label}</div>
        <div style={{ fontSize: 13, fontWeight: 800, letterSpacing: 3, color: '#b11546', marginTop: 3, textTransform: 'uppercase' }}>Award Winners</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, minWidth: 120 }}>{logo(bfc)}</div>
    </div>
  );
}

export default function AwardsPoster() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [overrides, setOverrides] = useState({});

  useEffect(() => {
    awardsApi.championshipAwards(token, 'active').then(setData).catch((e) => setErr(e.message));
  }, [token]);

  const awards = data?.awards || [];
  const pages = [];
  for (let i = 0; i < awards.length; i += 2) pages.push(awards.slice(i, i + 2));

  return (
    <div style={{ minHeight: '100vh', background: '#eef1f5' }}>
      <style>{`@media print { @page { size: A4 landscape; margin: 7mm; } .no-print { display: none !important; } .poster-page { page-break-after: always; box-shadow: none !important; margin: 0 auto !important; } body { background: #fff; } }`}</style>

      <div className="no-print" style={{ position: 'sticky', top: 0, zIndex: 10, display: 'flex', alignItems: 'center', gap: 12, background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '10px 16px' }}>
        <button onClick={() => navigate('/admin/awards')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid #cbd5e1', borderRadius: 8, padding: '6px 12px', background: '#fff', cursor: 'pointer', fontSize: 14 }}><ArrowLeft size={15} /> Back</button>
        <div style={{ fontWeight: 700, color: '#1e293b' }}>Results Poster — {data?.year_label || ''}</div>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: '#64748b' }}>{awards.length} awards · {pages.length} page(s)</span>
        <button onClick={() => window.print()} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#1d4ed8', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 14px', cursor: 'pointer', fontWeight: 600 }}><Printer size={15} /> Print / Save PDF</button>
      </div>

      {err && <p style={{ padding: 20, color: '#b91c1c' }}>{err}</p>}
      {!data && !err && <p style={{ padding: 40, textAlign: 'center', color: '#64748b' }}><Loader2 className="animate-spin" size={18} /> Loading…</p>}
      {data && awards.length === 0 && <p style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>No award winners computed yet.</p>}

      <div style={{ padding: '18px 0' }}>
        {data && pages.map((pg, pi) => (
          <div key={pi} className="poster-page" style={{ width: 1040, height: 720, boxSizing: 'border-box', margin: '0 auto 18px', background: 'linear-gradient(180deg,#fffdf6,#fff)', borderRadius: 14, boxShadow: '0 2px 10px rgba(0,0,0,.08)', padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <PageHeader data={data} />
            <div style={{ display: 'flex', gap: 18, flex: 1, minHeight: 0 }}>
              {pg.map((a, j) => {
                const idx = pi * 2 + j;
                return <WinnerCard key={idx} a={a} idx={idx} photoOverride={overrides[idx]} onPhoto={(i, url) => setOverrides((m) => ({ ...m, [i]: url }))} />;
              })}
              {pg.length === 1 && <div style={{ flex: 1 }} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
