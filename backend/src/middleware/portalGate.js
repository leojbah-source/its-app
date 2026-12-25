// src/middleware/portalGate.js
// Locks the EXTERNAL portals (parent, participant PWA, judge, public) once the
// active year's portal_close_at has passed. The admin/staff back-office never
// uses these gates. Config is cached briefly so the hot path stays cheap.
const pool = require('../db');

const DEFAULT_MSG =
  'The Indian Talent Scan is now closed for this year. '
  + 'Please contact the KCA officials for any further assistance.';

const TTL_MS = 15000;
let cache = { at: 0, closeAt: null, msg: null };

async function loadCfg() {
  if (Date.now() - cache.at < TTL_MS) return cache;
  try {
    const { rows } = await pool.query(
      `SELECT portal_close_at, portal_closed_message
         FROM year_config WHERE is_active = TRUE LIMIT 1`);
    cache = {
      at: Date.now(),
      closeAt: rows[0]?.portal_close_at || null,
      msg: rows[0]?.portal_closed_message || null,
    };
  } catch (e) {
    // On a transient DB error, fail OPEN (never lock people out by accident).
    cache = { at: Date.now(), closeAt: null, msg: null };
  }
  return cache;
}

function clearCache() { cache = { at: 0, closeAt: null, msg: null }; }

async function portalStatus() {
  const c = await loadCfg();
  const closed = !!c.closeAt && new Date() >= new Date(c.closeAt);
  return { closed, message: c.msg || DEFAULT_MSG, closed_at: c.closeAt };
}

function respondClosed(res, st) {
  return res.status(403).json({ error: st.message, closed: true, closed_at: st.closed_at });
}

// Router/route-level gate. opts.allow = array of exact req.path values to let
// through even when closed (e.g. a config/bootstrap read the closed screen needs).
function portalGate(opts = {}) {
  const allow = new Set(opts.allow || []);
  return (req, res, next) => {
    if (allow.has(req.path)) return next();
    portalStatus().then((st) => (st.closed ? respondClosed(res, st) : next())).catch(next);
  };
}

// Conditional gate — only runs the closed-check when predicate(req) is true.
function portalGateIf(predicate) {
  return (req, res, next) => {
    let want = false;
    try { want = !!predicate(req); } catch (_) { want = false; }
    if (!want) return next();
    portalStatus().then((st) => (st.closed ? respondClosed(res, st) : next())).catch(next);
  };
}

module.exports = { portalGate, portalGateIf, portalStatus, clearCache, DEFAULT_MSG };
