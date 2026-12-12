// src/pages/AwardsPoster.jsx
// Results poster for championship & special award winners. Layouts:
//  • Poster     — one A4 landscape page per TWO winners (colourful).
//  • Single     — one winner per page at ~half-A4 size (colourful), for framing.
//  • Print grid — plain white tiles (title / photo / name), 4 or 6 per page,
//    for newspapers.
// Photos default to each winner's registered photo, can be replaced, and can be
// dragged/zoomed to frame them (pan is clamped so the photo always fills).
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Printer, Camera, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { awardsApi, API_BASE } from '../api/client';
import html2canvas from 'html2canvas';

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

const awardTitle = (a) => {
  if (a.award === 'Group Championship') return `${a.scope} Champion`;
  if (a.award === 'KCA Special Group Championship') return `KCA Special ${a.scope} Champion`;
  return a.award.replace(/ \(.*\)/, '');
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

// Circular photo with drag-to-reposition + zoom. Pan is clamped so the image
// always covers the frame. `plain` = white frame (newspapers); its zoom bar
// overlays the photo bottom so it never sits on the name. Poster puts the bar in
// the empty space at the card bottom. Zoom via slider / +/- only (no wheel).
function ZoomPhoto({ a, idx, photoOverride, onPhoto, size, th, plain, saving }) {
  const fileRef = useRef(null);
  const photo = photoOverride || asset(a.photo_url);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const [imgFailed, setImgFailed] = useState(false);
  const drag = useRef(null);
  useEffect(() => { setView({ scale: 1, x: 0, y: 0 }); setImgFailed(false); }, [photo]);
  const clampScale = (s) => Math.min(4, Math.max(1, Math.round(s * 100) / 100));
  const clampXY = (x, y, scale) => {
    const lim = (size * (scale - 1)) / 2;
    return { x: Math.max(-lim, Math.min(lim, x)), y: Math.max(-lim, Math.min(lim, y)) };
  };
  const setScale = (s) => setView((v) => { const ns = clampScale(s); const c = clampXY(v.x, v.y, ns); return { scale: ns, x: c.x, y: c.y }; });
  function onMove(e) {
    if (!drag.current) return;
    if (e.cancelable) e.preventDefault();
    const p = e.touches ? e.touches[0] : e;
    setView((v) => { const c = clampXY(drag.current.ox + (p.clientX - drag.current.sx), drag.current.oy + (p.clientY - drag.current.sy), v.scale); return { ...v, x: c.x, y: c.y }; });
  }
  function onUp() {
    drag.current = null;
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    window.removeEventListener('touchmove', onMove);
    window.removeEventListener('touchend', onUp);
  }
  function onDown(e) {
    const p = e.touches ? e.touches[0] : e;
    drag.current = { sx: p.clientX, sy: p.clientY, ox: view.x, oy: view.y };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
  }
  const tS = Math.round(size * 0.178);
  const zbtn = { width: 22, height: 22, minWidth: 22, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', border: 'none', background: 'rgba(255,255,255,.92)', color: '#111', fontWeight: 900, fontSize: 14, lineHeight: 1, cursor: 'pointer' };
  const controls = (photo && !imgFailed) ? (
    <div className="no-print" style={{ position: 'absolute', left: '50%', bottom: plain ? 6 : 8, transform: 'translateX(-50%)', display: 'flex', alignItems: 'center', gap: 6, background: 'rgba(0,0,0,.58)', borderRadius: 999, padding: '4px 8px', whiteSpace: 'nowrap', zIndex: 3 }}>
      <button title="Zoom out" style={zbtn} onClick={() => setScale(view.scale - 0.2)}>−</button>
      <input type="range" min="1" max="4" step="0.01" value={view.scale} title="Zoom" onChange={(e) => setScale(Number(e.target.value))} style={{ width: plain ? 62 : 90 }} />
      <button title="Zoom in" style={zbtn} onClick={() => setScale(view.scale + 0.2)}>+</button>
      <button title="Reset" style={{ ...zbtn, width: 'auto', padding: '0 9px', fontSize: 11, fontWeight: 700 }} onClick={() => setView({ scale: 1, x: 0, y: 0 })}>Reset</button>
    </div>
  ) : null;
  return (
    <>
      <div style={{ position: 'relative', width: size, height: size, margin: '14px 0' }}>
        {plain
          ? <div style={{ position: 'absolute', inset: -3, borderRadius: '50%', background: '#fff', border: '1px solid #d9dde3' }} />
          : <div style={{ position: 'absolute', inset: -6, borderRadius: '50%', background: `conic-gradient(${th.g}, #fff6d6, ${th.g}, #fff6d6, ${th.g})` }} />}
        <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', overflow: 'hidden', background: '#dfe3ea', border: plain ? '4px solid #fff' : '5px solid #fff' }}>
          {photo && !imgFailed ? (
            <img crossOrigin="anonymous" src={photo} alt="" draggable={false}
              title="Zoom in, then drag to reposition"
              onError={() => setImgFailed(true)} onMouseDown={onDown} onTouchStart={onDown}
              style={{ position: 'absolute', left: '50%', top: '50%', width: '100%', height: '100%', objectFit: 'cover',
                transform: `translate(-50%,-50%) translate(${view.x}px,${view.y}px) scale(${view.scale})`,
                cursor: view.scale > 1 ? 'grab' : 'default', userSelect: 'none', touchAction: 'none' }} />
          ) : (
            <div style={{ display: 'flex', width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center', color: '#9aa2ad', fontSize: Math.round(size * 0.27) }}>{(a.name || '?').charAt(0)}</div>
          )}
        </div>
        {!plain && (
          <div style={{ position: 'absolute', bottom: -4, left: '50%', transform: 'translateX(-50%)', background: th.g, color: th.d, width: tS, height: tS, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '3px solid #fff', fontSize: Math.round(tS * 0.54), boxShadow: '0 2px 5px rgba(0,0,0,.3)' }}>🏆</div>
        )}
        <button className="no-print" onClick={() => fileRef.current?.click()}
          style={{ position: 'absolute', top: -2, right: -2, display: 'inline-flex', alignItems: 'center', gap: 4, background: 'rgba(0,0,0,.42)', color: '#fff', border: 'none', borderRadius: 8, padding: '4px 8px', fontSize: 10.5, cursor: 'pointer', zIndex: 3 }}>
          <Camera size={12} /> Change
        </button>
        <input ref={fileRef} type="file" accept="image/*" className="no-print" style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) onPhoto(idx, f, a.pid); e.target.value = ''; }} />
        {saving && <div className="no-print" style={{ position: 'absolute', top: -2, left: -2, background: 'rgba(0,0,0,.6)', color: '#fff', borderRadius: 8, padding: '3px 7px', fontSize: 10, fontWeight: 600, zIndex: 3 }}>Saving…</div>}
        {plain && controls}
      </div>
      {!plain && controls}
    </>
  );
}

function WinnerCard({ a, idx, photoOverride, onPhoto, saving }) {
  const th = AWARD_THEME(a);
  return (
    <div style={{
      position: 'relative', flex: 1, minWidth: 0, borderRadius: 18, overflow: 'hidden', color: '#fff',
      display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center',
      background: `linear-gradient(160deg, ${th.d} 0%, ${th.m} 78%, ${th.d} 150%)`,
      border: `3px solid ${th.g}`, boxShadow: '0 6px 16px rgba(0,0,0,.16)', padding: '22px 18px 30px',
    }}>
      <Stars color={th.g} />
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 10, color: th.g, fontFamily: 'Georgia, "Times New Roman", serif', fontStyle: 'italic', fontWeight: 700, fontSize: 23, lineHeight: 1, textShadow: '0 1px 2px rgba(0,0,0,.35)' }}>
        <span style={{ opacity: 0.85, fontSize: 15 }}>✦</span>
        Congratulations!
        <span style={{ opacity: 0.85, fontSize: 15 }}>✦</span>
      </div>
      <div style={{ position: 'relative', fontSize: 27, fontWeight: 900, marginTop: 8, lineHeight: 1.05, textShadow: '0 1px 2px rgba(0,0,0,.25)' }}>{awardTitle(a)}</div>
      <ZoomPhoto a={a} idx={idx} photoOverride={photoOverride} onPhoto={onPhoto} size={270} th={th} saving={saving} />
      <div style={{ position: 'relative', fontSize: 30, fontWeight: 900, textTransform: 'uppercase', letterSpacing: 0.3, lineHeight: 1.05, marginTop: 2 }}>{a.name}</div>
      <div style={{ position: 'relative', fontSize: 15, opacity: 0.95, marginTop: 5 }}>{a.school}</div>
    </div>
  );
}

function GridTile({ a, idx, photoOverride, onPhoto, size, saving }) {
  const th = AWARD_THEME(a);
  const titleF = Math.max(14, Math.round(size * 0.11));
  const nameF = Math.max(15, Math.round(size * 0.12));
  return (
    <div style={{
      position: 'relative', borderRadius: 10, overflow: 'hidden', background: '#fff', color: '#111',
      display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center',
      border: '1px solid #e5e7eb', padding: '12px 10px 16px',
    }}>
      <div style={{ position: 'relative', fontSize: titleF, fontWeight: 800, lineHeight: 1.05, color: '#17357e' }}>{awardTitle(a)}</div>
      <ZoomPhoto a={a} idx={idx} photoOverride={photoOverride} onPhoto={onPhoto} size={size} th={th} plain saving={saving} />
      <div style={{ position: 'relative', fontSize: nameF, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 0.2, lineHeight: 1.05, marginTop: 2, color: '#111' }}>{a.name}</div>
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

const PAGE = { width: 1040, height: 720, boxSizing: 'border-box', margin: '0 auto 18px', borderRadius: 14, boxShadow: '0 2px 10px rgba(0,0,0,.08)', padding: 20, display: 'flex', flexDirection: 'column', gap: 14 };

export default function AwardsPoster() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [overrides, setOverrides] = useState({});
  const [mode, setMode] = useState('poster');

  useEffect(() => {
    awardsApi.championshipAwards(token, 'active').then(setData).catch((e) => setErr(e.message));
  }, [token]);

  const awards = data?.awards || [];
  const isGrid = mode === 'grid4' || mode === 'grid6';
  const isSingle = mode === 'single';
  const per = mode === 'grid6' ? 6 : mode === 'grid4' ? 4 : mode === 'single' ? 1 : 2;
  const cols = mode === 'grid6' ? 3 : 2;
  const tileSize = mode === 'grid6' ? 150 : 186;
  const pages = [];
  for (let i = 0; i < awards.length; i += per) pages.push(awards.slice(i, i + per));
  const [saving, setSaving] = useState({});
  const onPhoto = async (i, file, pid) => {
    setOverrides((m) => ({ ...m, [i]: URL.createObjectURL(file) }));
    if (!pid) return;
    setSaving((s) => ({ ...s, [i]: true }));
    try {
      const { photo_url } = await awardsApi.winnerPhoto(token, pid, file);
      setOverrides((m) => ({ ...m, [i]: asset(photo_url) }));
    } catch (e) {
      window.alert('Could not save the photo to the server: ' + (e.message || e) + '. It will show for this session only.');
    } finally {
      setSaving((s) => { const n = { ...s }; delete n[i]; return n; });
    }
  };

  const [exporting, setExporting] = useState(false);
  async function downloadJpegs() {
    const nodes = Array.from(document.querySelectorAll('.poster-page'));
    if (!nodes.length) return;
    setExporting(true);
    try {
      for (let i = 0; i < nodes.length; i++) {
        // eslint-disable-next-line no-await-in-loop
        const canvas = await html2canvas(nodes[i], { useCORS: true, scale: 2, backgroundColor: '#ffffff', ignoreElements: (el) => el.classList && el.classList.contains('no-print') });
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/jpeg', 0.92);
        a.download = `award-winners-${mode}-${String(i + 1).padStart(2, '0')}.jpg`;
        document.body.appendChild(a); a.click(); a.remove();
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 300));
      }
    } catch (e) {
      window.alert('Could not export images: ' + (e.message || e));
    } finally {
      setExporting(false);
    }
  }

  const tab = (val, label) => (
    <button onClick={() => setMode(val)} style={{
      border: '1px solid ' + (mode === val ? '#1d4ed8' : '#cbd5e1'), borderRadius: 8, padding: '6px 10px',
      background: mode === val ? '#1d4ed8' : '#fff', color: mode === val ? '#fff' : '#334155',
      cursor: 'pointer', fontSize: 12.5, fontWeight: 600,
    }}>{label}</button>
  );

  return (
    <div style={{ minHeight: '100vh', background: '#eef1f5' }}>
      <style>{`@media print { @page { size: A4 landscape; margin: 7mm; } .no-print { display: none !important; } .poster-page { page-break-after: always; box-shadow: none !important; margin: 0 auto !important; } .poster-page, .poster-page * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; } body { background: #fff; } }`}</style>

      <div className="no-print" style={{ position: 'sticky', top: 0, zIndex: 10, display: 'flex', alignItems: 'center', gap: 12, background: '#fff', borderBottom: '1px solid #e2e8f0', padding: '10px 16px', flexWrap: 'wrap' }}>
        <button onClick={() => navigate('/admin/awards')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1px solid #cbd5e1', borderRadius: 8, padding: '6px 12px', background: '#fff', cursor: 'pointer', fontSize: 14 }}><ArrowLeft size={15} /> Back</button>
        <div style={{ fontWeight: 700, color: '#1e293b' }}>Results Poster — {data?.year_label || ''}</div>
        <div style={{ display: 'flex', gap: 8, marginLeft: 8, flexWrap: 'wrap' }}>{tab('poster', 'Poster · 2 / page')}{tab('single', 'Single · 1 / page')}{tab('grid4', 'Grid · 4 / page')}{tab('grid6', 'Grid · 6 / page')}</div>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: '#64748b' }}>{awards.length} awards · {pages.length} page(s)</span>
        <button onClick={downloadJpegs} disabled={exporting || !awards.length} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: exporting ? '#94a3b8' : '#fff', color: exporting ? '#fff' : '#1d4ed8', border: '1px solid #1d4ed8', borderRadius: 8, padding: '8px 12px', cursor: exporting ? 'default' : 'pointer', fontWeight: 600 }}>{exporting ? 'Exporting…' : 'Download JPEGs'}</button>
        <button onClick={() => window.print()} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, background: '#1d4ed8', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 14px', cursor: 'pointer', fontWeight: 600 }}><Printer size={15} /> Print / Save PDF</button>
      </div>

      {err && <p style={{ padding: 20, color: '#b91c1c' }}>{err}</p>}
      {!data && !err && <p style={{ padding: 40, textAlign: 'center', color: '#64748b' }}><Loader2 className="animate-spin" size={18} /> Loading…</p>}
      {data && awards.length === 0 && <p style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>No award winners computed yet.</p>}

      <div style={{ padding: '18px 0' }}>
        {data && mode === 'poster' && pages.map((pg, pi) => (
          <div key={pi} className="poster-page" style={{ ...PAGE, background: 'linear-gradient(180deg,#fffdf6,#fff)' }}>
            <PageHeader data={data} />
            <div style={{ display: 'flex', gap: 18, flex: 1, minHeight: 0 }}>
              {pg.map((a, j) => <WinnerCard key={pi * per + j} a={a} idx={pi * per + j} photoOverride={overrides[pi * per + j]} onPhoto={onPhoto} saving={saving[pi * per + j]} />)}
              {pg.length === 1 && <div style={{ flex: 1 }} />}
            </div>
          </div>
        ))}

        {data && isSingle && pages.map((pg, pi) => (
          <div key={pi} className="poster-page" style={{ ...PAGE, background: 'linear-gradient(180deg,#fffdf6,#fff)' }}>
            <PageHeader data={data} />
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 0 }}>
              <div style={{ width: 540, maxWidth: '100%', display: 'flex' }}>
                <WinnerCard key={pi} a={pg[0]} idx={pi} photoOverride={overrides[pi]} onPhoto={onPhoto} saving={saving[pi]} />
              </div>
            </div>
          </div>
        ))}

        {data && isGrid && pages.map((pg, pi) => (
          <div key={pi} className="poster-page" style={{ ...PAGE, background: '#fff' }}>
            <PageHeader data={data} />
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: '1fr 1fr', gap: 12, flex: 1, minHeight: 0 }}>
              {pg.map((a, j) => <GridTile key={pi * per + j} a={a} idx={pi * per + j} photoOverride={overrides[pi * per + j]} onPhoto={onPhoto} size={tileSize} saving={saving[pi * per + j]} />)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
