// A full-screen "ITS closed for the year" overlay for the external portals.
// It appears when any API call returns 403 { closed: true } (see client.js,
// which dispatches the `its:portal-closed` window event). The admin/staff
// back-office never triggers this, and the overlay ignores /admin routes as a
// safeguard.
import { useEffect, useState } from 'react';

export default function PortalClosedOverlay() {
  const [msg, setMsg] = useState('');

  useEffect(() => {
    const onClosed = (e) => {
      if (window.location.pathname.startsWith('/admin')) return;
      setMsg((e && e.detail)
        || 'The Indian Talent Scan is now closed for this year. Please contact the KCA officials for any further assistance.');
    };
    window.addEventListener('its:portal-closed', onClosed);
    return () => window.removeEventListener('its:portal-closed', onClosed);
  }, []);

  if (!msg) return null;

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      background: 'rgba(15, 23, 42, 0.96)', color: '#fff',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px',
    }}>
      <div style={{ maxWidth: 520, textAlign: 'center' }}>
        <div style={{ fontSize: 44, marginBottom: 12 }}>&#128274;</div>
        <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 14 }}>The Indian Talent Scan is closed</h1>
        <p style={{ fontSize: 16, lineHeight: 1.6, opacity: 0.92, whiteSpace: 'pre-line' }}>{msg}</p>
      </div>
    </div>
  );
}
