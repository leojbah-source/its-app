// Central API client for the ITS Admin Dashboard.
// Base URL priority:
//   1. VITE_API_BASE_URL if set (any environment)
//   2. local dev  -> http://localhost:4000 (Vite on 5173 talking to the API)
//   3. production -> '' (same origin: the backend serves this build, so /api/... is relative)
export const API_BASE =
  import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.DEV ? 'http://localhost:4000' : '');

class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

async function request(path, { method = 'GET', token, body, isFormData = false } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (!isFormData && body !== undefined) headers['Content-Type'] = 'application/json';

  // Transient network blips (venue Wi-Fi, a tablet waking) shouldn't surface as
  // an error on reads — retry GETs a few times, quietly, before giving up.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const maxAttempts = method === 'GET' ? 3 : 1;
  let res, lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      res = await fetch(`${API_BASE}${path}`, {
        method,
        headers,
        body: isFormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
      });
      lastErr = null;
      break;
    } catch (networkErr) {
      lastErr = networkErr;
      if (attempt < maxAttempts) await sleep(500 * attempt);
    }
  }
  if (lastErr) {
    throw new ApiError(
      "Can't reach the server right now — check your connection and try again.",
      0,
      lastErr,
    );
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    const message =
      (data && typeof data === 'object' && (data.message || data.error)) ||
      (typeof data === 'string' && data) ||
      `Request failed (${res.status})`;
    // External portals locked for the year -> let the whole app show the notice.
    if (res.status === 403 && data && typeof data === 'object' && data.closed) {
      try { window.dispatchEvent(new CustomEvent('its:portal-closed', { detail: message })); } catch (_) { /* noop */ }
    }
    throw new ApiError(message, res.status, data);
  }

  return data;
}

/** Build a query string, dropping null/undefined/empty values. */
function qs(params = {}) {
  const cleaned = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''),
  );
  const s = new URLSearchParams(cleaned).toString();
  return s ? `?${s}` : '';
}

export const authApi = {
  login: (email, password) =>
    request('/api/auth/login', { method: 'POST', body: { email, password } }),
  sendOtp: (phone) => request('/api/auth/send-otp', { method: 'POST', body: { phone } }),
  verifyOtp: (phone, otp) => request('/api/auth/verify-otp', { method: 'POST', body: { phone, otp } }),
  pwaLogin: (name_prefix, cpr_suffix) =>
    request('/api/auth/pwa-login', { method: 'POST', body: { name_prefix, cpr_suffix } }),
  changePassword: (token, current_password, new_password) =>
    request('/api/auth/change-password', { method: 'POST', token, body: { current_password, new_password } }),
};

// Public board (no auth) — only ever returns published data.
export const publicApi = {
  year: () => request('/api/public/year'),
  schedule: (yearId) => request(`/api/public/schedule${qs({ year_id: yearId })}`),
  results: (yearId, eventId) => request(`/api/public/results${qs({ year_id: yearId, event_id: eventId })}`),
  resultCards: (yearId, eventId) => request(`/api/public/result-cards${qs({ year_id: yearId, event_id: eventId })}`),
  notices: (yearId) => request(`/api/public/notices${qs({ year_id: yearId })}`),
  awards: (yearId) => request(`/api/public/awards/${yearId}`),
  stage: (eventId) => request(`/api/public/stage/${eventId}`),
  judgeInvite: (key) => request(`/api/public/judge-invite${qs({ k: key })}`),
  liveDates: (yearId) => request(`/api/public/live/dates${qs({ year_id: yearId })}`),
  liveDay: (date, yearId) => request(`/api/public/live/day${qs({ date, year_id: yearId })}`),
};

// Participant PWA (token = pwa). Never exposes chest numbers (rule #22).
export const pwaApi = {
  mySchedule: (token) => request('/api/pwa/my-schedule', { token }),
  myResults: (token) => request('/api/pwa/my-results', { token }),
  myVideos: (token) => request('/api/pwa/my-videos', { token }),
  removeMyVideo: (token, registration_id) =>
    request(`/api/pwa/my-videos/${registration_id}/remove`, { method: 'PUT', token }),
};

// Awards (Chairman/SuperAdmin). yearId may be 'active'.
export const awardsApi = {
  standings: (token, yearId = 'active') => request(`/api/admin/awards/${yearId}/standings`, { token }),
  championshipAudit: (token, yearId = 'active') => request(`/api/admin/awards/${yearId}/championship-audit`, { token }),
  participantResults: (token, pid, yearId = 'active') => request(`/api/admin/awards/${yearId}/participant/${pid}`, { token }),
  placementMismatches: (token) => request('/api/admin/results/placement-mismatches', { token }),
  championshipAwards: (token, yearId = 'active') => request(`/api/admin/awards/${yearId}/championship-awards`, { token }),
  winnerPhoto: (token, participantId, file) => { const fd = new FormData(); fd.append('file', file); return request(`/api/admin/results/winner-photo/${participantId}`, { method: 'POST', token, body: fd, isFormData: true }); },
  finaleAwardsXlsx: async (token, yearId = 'active') => {
    const res = await fetch(`${API_BASE}/api/admin/awards/${yearId}/finale-awards-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  finaleOrderXlsx: async (token, yearId = 'active') => {
    const res = await fetch(`${API_BASE}/api/admin/awards/${yearId}/finale-order-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  trophyCount: (token, yearId = 'active') => request(`/api/admin/awards/${yearId}/trophy-count`, { token }),
  trophyCountXlsx: async (token, yearId = 'active') => {
    const res = await fetch(`${API_BASE}/api/admin/awards/${yearId}/trophy-count-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  championshipXlsx: async (token, yearId = 'active') => {
    const res = await fetch(`${API_BASE}/api/admin/awards/${yearId}/championship-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  teacherEntriesXlsx: async (token, yearId = 'active') => {
    const res = await fetch(`${API_BASE}/api/admin/awards/${yearId}/teacher-entries-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  exportCsv: (token, yearId = 'active') => request(`/api/admin/awards/${yearId}/export`, { token }),
  teacherEntries: (token, yearId, teacher, category) =>
    request(`/api/admin/awards/${yearId}/teacher-entries${qs({ teacher, category })}`, { token }),
  teachers: (token, yearId, category) =>
    request(`/api/admin/awards/${yearId}/teachers${qs({ category })}`, { token }),
  renameTeacher: (token, yearId, { category, from, to }) =>
    request(`/api/admin/awards/${yearId}/teachers/rename`, { method: 'POST', token, body: { category, from, to } }),
};

// Branded print-outs (data only; the page renders + prints).
export const printoutsApi = {
  certificates: (token, yearId = 'active') => request(`/api/admin/printouts/certificates/${yearId}`, { token }),
  judgeReview: (token, yearId = 'active') => request(`/api/admin/printouts/judge-review/${yearId}`, { token }),
  judgeCertificates: (token, eventId) => request(`/api/admin/printouts/judge-certificates/${eventId}`, { token }),
};

// Notices — admin CRUD (public read is publicApi.notices).
export const noticesApi = {
  list: (token, yearId = 'active') => request(`/api/admin/notices${qs({ year_id: yearId })}`, { token }),
  create: (token, body) => request('/api/admin/notices', { method: 'POST', token, body }),
  update: (token, id, body) => request(`/api/admin/notices/${id}`, { method: 'PUT', token, body }),
  remove: (token, id) => request(`/api/admin/notices/${id}`, { method: 'DELETE', token }),
  uploadFile: (token, file) => {
    const fd = new FormData();
    fd.append('file', file);
    return request('/api/admin/notices/upload', { method: 'POST', token, body: fd, isFormData: true });
  },
  lookups: (token, yearId = 'active') => request(`/api/admin/notices/lookups${qs({ year_id: yearId })}`, { token }),
  audiencePreview: (token, criteria, yearId = 'active') => request('/api/admin/notices/audience/preview', { method: 'POST', token, body: { criteria, year_id: yearId } }),
  send: (token, body) => request('/api/admin/notices/send', { method: 'POST', token, body: { year_id: 'active', ...body } }),
  sendPhoneList: (token, body) => request('/api/admin/notices/send-phone-list', { method: 'POST', token, body: { year_id: 'active', ...body } }),
  sends: (token, yearId = 'active') => request(`/api/admin/notices/sends${qs({ year_id: yearId })}`, { token }),
  groups: (token, yearId = 'active') => request(`/api/admin/notices/groups${qs({ year_id: yearId })}`, { token }),
  addGroup: (token, name, chat_id) => request('/api/admin/notices/groups', { method: 'POST', token, body: { name, chat_id, year_id: 'active' } }),
  removeGroup: (token, id) => request(`/api/admin/notices/groups/${id}`, { method: 'DELETE', token }),
};

// Finance (income / expenses / heads). yearId is a numeric year_config id.
export const financeApi = {
  summary: (token, yearId) => request(`/api/admin/finance/summary${qs({ year_id: yearId })}`, { token }),
  income: (token, yearId) => request(`/api/admin/finance/income${qs({ year_id: yearId })}`, { token }),
  addIncome: (token, body) => request('/api/admin/finance/income', { method: 'POST', token, body }),
  updateIncome: (token, id, body) => request(`/api/admin/finance/income/${id}`, { method: 'PUT', token, body }),
  deleteIncome: (token, id) => request(`/api/admin/finance/income/${id}`, { method: 'DELETE', token }),
  expenses: (token, yearId) => request(`/api/admin/finance/expenses${qs({ year_id: yearId })}`, { token }),
  addExpense: (token, body) => request('/api/admin/finance/expenses', { method: 'POST', token, body }),
  updateExpense: (token, id, body) => request(`/api/admin/finance/expenses/${id}`, { method: 'PUT', token, body }),
  deleteExpense: (token, id) => request(`/api/admin/finance/expenses/${id}`, { method: 'DELETE', token }),
  heads: (token, yearId) => request(`/api/admin/finance/expense-heads${qs({ year_id: yearId })}`, { token }),
  addHead: (token, body) => request('/api/admin/finance/expense-heads', { method: 'POST', token, body }),
  deleteHead: (token, id) => request(`/api/admin/finance/expense-heads/${id}`, { method: 'DELETE', token }),
  exportCsv: (token, yearId, type) => request(`/api/admin/finance/export${qs({ year_id: yearId, type })}`, { token }),
  statementXlsx: async (token, yearId) => {
    const res = await fetch(`${API_BASE}/api/admin/finance/statement-xlsx${qs({ year_id: yearId })}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
};

// Payment & refund verification (accountant / Chairman / Admin).
export const paymentsApi = {
  list: (token, { yearId, status, q } = {}) => request(`/api/admin/payments${qs({ year_id: yearId, status, q })}`, { token }),
  /** Refunds report CSV (participant + parent contact, reason, amounts). Returns a Blob. */
  refundsExport: async (token, yearId) => {
    const res = await fetch(`${API_BASE}/api/admin/refunds/export${yearId ? `?year_id=${yearId}` : ''}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  confirm: (token, id) => request(`/api/admin/payments/${id}/confirm`, { method: 'POST', token, body: {} }),
  reject: (token, id, reason, notify = true) => request(`/api/admin/payments/${id}/reject`, { method: 'POST', token, body: { reason, notify } }),
  updateAmount: (token, id, amount, reason) => request(`/api/admin/payments/${id}/amount`, { method: 'PUT', token, body: { amount, reason } }),
  changeMethod: (token, id, { method, reference, file }) => {
    const fd = new FormData();
    if (method) fd.append('method', method);
    if (reference !== undefined && reference !== null) fd.append('reference', reference);
    if (file) fd.append('file', file);
    return request(`/api/admin/payments/${id}/method`, { method: 'POST', token, body: fd, isFormData: true });
  },
  recordPayment: (token, participantId, { method, amount, reference, file }) => {
    const fd = new FormData();
    fd.append('method', method);
    fd.append('amount', amount);
    if (reference) fd.append('reference', reference);
    if (file) fd.append('file', file);
    return request(`/api/admin/payments/participant/${participantId}`, { method: 'POST', token, body: fd, isFormData: true });
  },
  refunds: (token, { yearId, status } = {}) => request(`/api/admin/refunds${qs({ year_id: yearId, status })}`, { token }),
  refundConfirm: (token, id, body) => request(`/api/admin/refunds/${id}/confirm`, { method: 'POST', token, body }),
  refundReject: (token, id) => request(`/api/admin/refunds/${id}/reject`, { method: 'POST', token, body: {} }),
  refundReopen: (token, id) => request(`/api/admin/refunds/${id}/reopen`, { method: 'POST', token, body: {} }),
  refundCreate: (token, body) => request('/api/admin/refunds', { method: 'POST', token, body }),
};

// Judge-facing (token = judge). Chest numbers only; scoped per age group.
export const judgeApi = {
  events: (token) => request('/api/judge/events', { token }),
  briefing: (token, assignmentId) => request(`/api/judge/briefing/${assignmentId}`, { token }),
  groups: (token, assignmentId) => request(`/api/judge/events/${assignmentId}/groups`, { token }),
  sheet: (token, assignmentId, ageGroupId) =>
    request(`/api/judge/sheet/${assignmentId}?age_group_id=${ageGroupId}`, { token }),
  setCriteria: (token, assignmentId, criteria) =>
    request(`/api/judge/criteria/${assignmentId}`, { method: 'POST', token, body: { criteria } }),
  agreeCriteria: (token, assignmentId) =>
    request(`/api/judge/criteria/${assignmentId}/agree`, { method: 'POST', token, body: {} }),
  saveScores: (token, assignmentId, scores) =>
    request(`/api/judge/scores/${assignmentId}`, { method: 'POST', token, body: { scores } }),
  markDone: (token, assignmentId) => request(`/api/judge/done/${assignmentId}`, { method: 'POST', token, body: {} }),
  undoDone: (token, assignmentId) => request(`/api/judge/done/${assignmentId}/undo`, { method: 'POST', token, body: {} }),
  result: (token, assignmentId) => request(`/api/judge/result/${assignmentId}`, { token }),
  agreeResult: (token, assignmentId) => request(`/api/judge/result/${assignmentId}/agree`, { method: 'POST', token, body: {} }),
  unagreeResult: (token, assignmentId) => request(`/api/judge/result/${assignmentId}/unagree`, { method: 'POST', token, body: {} }),
  logout: (token) => request('/api/judge/logout', { method: 'POST', token, body: {} }),
};

export const yearConfigApi = {
  get: (token, year) =>
    request(`/api/admin/config/active${year ? `?year=${encodeURIComponent(year)}` : ''}`, { token }),
  update: (token, payload) =>
    request('/api/admin/config/active', { method: 'PUT', token, body: payload }),
  uploadAsset: (token, field, file) => {
    const fd = new FormData();
    fd.append('field', field);
    fd.append('file', file);
    return request('/api/admin/config/upload', { method: 'POST', token, body: fd, isFormData: true });
  },
  publish: (token, payload) =>
    request('/api/admin/config/active/publish', { method: 'POST', token, body: payload }),
  freezeRegistrations: (token) =>
    request('/api/admin/config/active/freeze', { method: 'POST', token }),
};

export const categoriesApi = {
  list: (token) => request('/api/admin/categories', { token }),
};

export const eventsApi = {
  list: (token, params = {}) => request(`/api/admin/events${qs(params)}`, { token }),

  /** Download all events as an Excel-compatible CSV. */
  exportCsv: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/events/export`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new ApiError('Export failed', res.status, null);
    return res.blob();
  },

  /** Upload an edited CSV back; upserts by event_code. */
  importCsv: async (token, csvText) => {
    const res = await fetch(`${API_BASE}/api/admin/events/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/csv' },
      body: csvText,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new ApiError(data?.error || 'Import failed', res.status, data);
      throw err;
    }
    return data;
  },
  get: (token, id) => request(`/api/admin/events/${id}`, { token }),
  create: (token, payload) => request('/api/admin/events', { method: 'POST', token, body: payload }),
  update: (token, id, payload) =>
    request(`/api/admin/events/${id}`, { method: 'PUT', token, body: payload }),
  cancel: (token, id, reason) =>
    request(`/api/admin/events/${id}/cancel`, { method: 'POST', token, body: { reason } }),
  updateSlots: (token, id, slots) =>
    request(`/api/admin/events/${id}/slots`, { method: 'PUT', token, body: { slots } }),
};

// ── Registrations (admin) ────────────────────────────────────────────────────
export const registrationsApi = {
  /** List registrations; optional filters: event_id, status, age_group_id, search */
  list: (token, params = {}) =>
    request(`/api/admin/registrations${qs(params)}`, { token }),

  /** Children added but with no events saved yet (partial In-Progress entries). */
  partial: (token) =>
    request('/api/admin/registrations/partial', { token }),

  /** Per-event registration count summary */
  summary: (token) =>
    request('/api/admin/registrations/summary', { token }),

  /** How parents heard about ITS this year (counts by source). */
  sourceSummary: (token) =>
    request('/api/admin/registrations/source-summary', { token }),

  /** Get single registration by id */
  get: (token, id) =>
    request(`/api/admin/registrations/${id}`, { token }),

  /** Update status / teacher fields */
  update: (token, id, payload) =>
    request(`/api/admin/registrations/${id}`, { method: 'PUT', token, body: payload }),

  /** Hard-delete (SuperAdmin / Admin only) */
  delete: (token, id) =>
    request(`/api/admin/registrations/${id}`, { method: 'DELETE', token }),

  /** CSV download URL (open in browser tab) */
  exportUrl: () => `${API_BASE}/api/admin/registrations/export`,

  /** Readiness check before completing an in-progress entry (fields/fees/blockers). */
  completeCheck: (token, id) =>
    request(`/api/admin/registrations/participant/${id}/complete-check`, { token }),
  /** Admin: finish an in-progress entry — records optional cash and sets confirmed. */
  complete: (token, id, body) =>
    request(`/api/admin/registrations/participant/${id}/complete`, { method: 'POST', token, body }),
  /** Waive or adjust a participant's event fees (mode 'free' | 'custom'). */
  waiveFees: (token, id, body) =>
    request(`/api/admin/registrations/participant/${id}/waive-fees`, { method: 'POST', token, body }),
  /** Download the walk-in import template (xlsx). */
  importTemplateUrl: () => `${API_BASE}/api/admin/registrations/import/template`,
  /** Validate an uploaded import workbook (no writes) — returns a per-row report. */
  importValidate: (token, formData) =>
    request('/api/admin/registrations/import/validate', { method: 'POST', token, body: formData, isFormData: true }),
  /** Commit a validated import (idempotent, transactional). */
  importCommit: (token, formData) =>
    request('/api/admin/registrations/import/commit', { method: 'POST', token, body: formData, isFormData: true }),

  /** How many in-progress parents the bulk send will reach right now. */
  remindersEligible: (token) =>
    request('/api/admin/registrations/reminders/eligible', { token }),
  /** Audience options with recipient counts (all / each age group / teams). */
  scheduleEmailAudiences: (token) =>
    request('/api/admin/registrations/schedule-email/audiences', { token }),
  /** Recipient counts for an audience (in scope / already sent / not yet). */
  scheduleEmailRecipients: (token, audience = 'all') =>
    request(`/api/admin/registrations/schedule-email/recipients?audience=${encodeURIComponent(audience)}`, { token }),
  /** Spot-check sample for an audience. */
  scheduleEmailSample: (token, audience = 'all', limit = 10) =>
    request(`/api/admin/registrations/schedule-email/sample?audience=${encodeURIComponent(audience)}&limit=${limit}`, { token }),
  /** Rendered HTML preview for one recipient (no email sent). opts: {kind,id,audience,note,customText}. */
  scheduleEmailPreview: (token, { kind, id, audience = 'all', note, customText } = {}) => {
    const q = new URLSearchParams();
    if (kind) q.set('kind', kind);
    if (id) q.set('id', String(id));
    if (audience) q.set('audience', audience);
    if (note != null) q.set('note', note);
    if (customText != null) q.set('custom_text', customText);
    return request(`/api/admin/registrations/schedule-email/preview?${q.toString()}`, { token });
  },
  /** Send ONE test email to a chosen address. opts: {kind,id,audience,note,customText,subject}. */
  scheduleEmailTest: (token, to, opts = {}) =>
    request('/api/admin/registrations/schedule-email/test', { method: 'POST', token, body: { to, kind: opts.kind, id: opts.id, audience: opts.audience, note: opts.note, custom_text: opts.customText, subject: opts.subject } }),
  /** Email an audience. opts: {audience,note,customText,subject,mode}. */
  scheduleEmailSend: (token, opts = {}) =>
    request('/api/admin/registrations/schedule-email/send', { method: 'POST', token, body: { audience: opts.audience, note: opts.note, custom_text: opts.customText, subject: opts.subject, mode: opts.mode || 'only_unsent' } }),
  /** Send-log summary (how many sent / still failing). */
  scheduleEmailLog: (token) =>
    request('/api/admin/registrations/schedule-email/log', { token }),
  /** Download the send log CSV (who was sent / failed + error). Returns a Blob. */
  scheduleEmailLogExport: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/registrations/schedule-email/log/export`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  /** Bulk WhatsApp reminders to in-progress parents (5-day gate, server-side). */
  sendReminders: (token) =>
    request('/api/admin/registrations/reminders/send-bulk', { method: 'POST', token }),
};

// ── Participants (admin) ─────────────────────────────────────────────────────
export const participantsApi = {
  /** Full verification detail: identity + scans, registrations, payments, audit. */
  detail: (token, id) => request(`/api/admin/participants/${id}/detail`, { token }),
  /** Mark CPR/identity verified, or flag an issue (note required; parent notified). */
  verify: (token, id, body) => request(`/api/admin/participants/${id}/verify`, { method: 'POST', token, body }),
  /** Chairman-only event corrections with mandatory reason. */
  chairmanEvents: (token, id, body) =>
    request(`/api/admin/participants/${id}/events`, { method: 'PUT', token, body }),
  /** Cancel a participant's whole entry for non-payment (withdraws all events, no refund rows). */
  cancelNonPayment: (token, id, body) =>
    request(`/api/admin/participants/${id}/cancel-nonpayment`, { method: 'POST', token, body }),
  /** Eligible individual events for Chairman add-corrections. Admin endpoint —
   *  INCLUDES split/merged events (e.g. L07A) so late entries can be placed into them. */
  eligibleEvents: (token, ageGroupId, gender) =>
    request(`/api/admin/participants/eligible-events?age_group_id=${ageGroupId}${gender ? `&gender=${gender}` : ''}`, { token }),
  /** List participants; optional filters: search, school_id, age_group_id */
  list: (token, params = {}) =>
    request(`/api/admin/participants${qs(params)}`, { token }),
  /** Prefilled reminder message + last reminder date for a participant. */
  reminderInfo: (token, id) => request(`/api/admin/participants/${id}/reminder`, { token }),
  /** Send a reminder (optionally edited message) to one participant. */
  remind: (token, id, message) => request(`/api/admin/participants/${id}/remind`, { method: 'POST', token, body: { message } }),
  /** Staff correct the guardian name / contact number. */
  updateContact: (token, id, body) => request(`/api/admin/participants/${id}/contact`, { method: 'PUT', token, body }),
  updateParentEmail: (token, id, body) => request(`/api/admin/participants/${id}/parent-email`, { method: 'PUT', token, body }),
  updateIdentity: (token, id, body) => request(`/api/admin/participants/${id}/identity`, { method: 'PUT', token, body }),
  /** Staff upload/replace a participant's photo or CPR scan (kind: photo|cpr_front|cpr_back). */
  uploadImage: (token, id, kind, file) => {
    const fd = new FormData(); fd.append('kind', kind); fd.append('file', file);
    return request(`/api/admin/participants/${id}/upload`, { method: 'POST', token, body: fd, isFormData: true });
  },
  /** (Re)send the registration-complete confirmation (email + WhatsApp) to the parent. */
  sendConfirmation: (token, id) =>
    request(`/api/admin/participants/${id}/send-confirmation`, { method: 'POST', token, body: {} }),
};

// ── Teams (admin) ────────────────────────────────────────────────────────────
export const teamsApi = {
  list: (token) => request('/api/admin/teams', { token }),
  members: (token, teamId) => request(`/api/admin/teams/${teamId}/members`, { token }),
  verifyMember: (token, teamId, memberId, verified) =>
    request(`/api/admin/teams/${teamId}/members/${memberId}/verify`, { method: 'PUT', token, body: { verified } }),
  removeMember: (token, teamId, memberId) =>
    request(`/api/admin/teams/${teamId}/members/${memberId}`, { method: 'DELETE', token }),
  deleteTeam: (token, teamId) =>
    request(`/api/admin/teams/${teamId}`, { method: 'DELETE', token }),
  notify: (token, teamId, body) =>
    request(`/api/admin/teams/${teamId}/notify`, { method: 'POST', token, body }),
  deleteDocument: (token, teamId, docId) =>
    request(`/api/admin/teams/${teamId}/documents/${docId}`, { method: 'DELETE', token }),
};

export const listsApi = {
  byEvent: (token) => request('/api/admin/lists/by-event', { token }),
  /** Participants by age group + event as Excel. Returns a Blob. */
  byEventXlsx: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/lists/by-event-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  byParticipant: (token) => request('/api/admin/lists/by-participant', { token }),
  teams: (token) => request('/api/admin/lists/teams', { token }),
  /** Teams + members workbook (short teams flagged). Returns a Blob. */
  teamsXlsx: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/lists/teams-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  final: (token) => request('/api/admin/lists/final', { token }),
  publishInitial: (token) => request('/api/admin/lists/publish-initial', { method: 'POST', token, body: {} }),
  boardFiles: (token) => request('/api/admin/lists/board-files', { token }),
  saveBoardFiles: (token, files, title) => request('/api/admin/lists/board-files', { method: 'PUT', token, body: { files, title } }),
  /** ZIP of one initial-list PDF per age group (as registered). Returns a Blob. */
  initialPdf: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/lists/initial-pdf`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  /** ZIP of one FINAL-list PDF per age group (after merges/splits/cancels). Blob. */
  finalPdf: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/lists/final-pdf`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
};

export const maintenanceApi = {
  namesStatus: (token) => request('/api/admin/maintenance/names-status', { token }),
  uppercaseNames: (token) => request('/api/admin/maintenance/uppercase-names', { method: 'POST', token, body: {} }),
  restoreNames: (token) => request('/api/admin/maintenance/restore-names', { method: 'POST', token, body: {} }),
};

export const consolidationApi = {
  review: (token) => request('/api/admin/consolidation/review', { token }),
  history: (token) => request('/api/admin/consolidation/history', { token }),
  merge: (token, body) => request('/api/admin/consolidation/merge', { method: 'POST', token, body }),
  cancel: (token, body) => request('/api/admin/consolidation/cancel', { method: 'POST', token, body }),
  split: (token, body) => request('/api/admin/consolidation/split', { method: 'POST', token, body }),
  revert: (token, id) => request(`/api/admin/consolidation/${id}/revert`, { method: 'POST', token, body: {} }),
  publishFinal: (token) => request('/api/admin/consolidation/publish-final', { method: 'POST', token, body: {} }),
  notificationsPending: (token) => request('/api/admin/consolidation/notifications/pending', { token }),
  notificationsSend: (token) => request('/api/admin/consolidation/notifications/send', { method: 'POST', token, body: {} }),
  affected: (token) => request('/api/admin/consolidation/affected', { token }),
  affectedOptions: (token, regId) => request(`/api/admin/consolidation/affected/${regId}/options`, { token }),
  affectedSwitch: (token, regId, newEventId) => request(`/api/admin/consolidation/affected/${regId}/switch`, { method: 'POST', token, body: { new_event_id: newEventId } }),
  affectedRefund: (token, regId, reason) => request(`/api/admin/consolidation/affected/${regId}/refund`, { method: 'POST', token, body: { reason } }),
  /** Follow-up Excel of under-strength events + affected participants. Blob. */
  affectedXlsx: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/consolidation/affected-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  /** Resolutions ledger (switched / refunded, with fee effect) as Excel. Blob. */
  resolutionsXlsx: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/consolidation/affected-resolutions-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  /** Changes & Cancellations as an editable Word (.docx). Returns a Blob. */
  changesDocx: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/consolidation/changes-docx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  /** Standalone 'Changes & Cancellations' sheet (PDF). Returns a Blob. */
  changesPdf: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/consolidation/changes-pdf`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
};

export const venuesApi = {
  list: (token) => request('/api/admin/schedule/venues', { token }),
  save: (token, venues) => request('/api/admin/schedule/venues', { method: 'PUT', token, body: { venues } }),
};

export const liveApi = {
  dates: (token) => request('/api/admin/live/dates', { token }),
  day: (token, date) => request(`/api/admin/live/day?date=${encodeURIComponent(date)}`, { token }),
};

export const groupTimerApi = {
  get: (token, eventId, ageGroupId) =>
    request(`/api/admin/group-timer?event_id=${eventId}&age_group_id=${ageGroupId}`, { token }),
  start: (token, eventId, ageGroupId, elapsedMinutes = 0) =>
    request('/api/admin/group-timer/start', { method: 'POST', token, body: { event_id: eventId, age_group_id: ageGroupId, elapsed_minutes: elapsedMinutes } }),
  stop: (token, eventId, ageGroupId) =>
    request('/api/admin/group-timer/stop', { method: 'POST', token, body: { event_id: eventId, age_group_id: ageGroupId } }),
  extend: (token, eventId, ageGroupId, minutes) =>
    request('/api/admin/group-timer/extend', { method: 'POST', token, body: { event_id: eventId, age_group_id: ageGroupId, minutes } }),
  clear: (token, eventId, ageGroupId) =>
    request('/api/admin/group-timer/clear', { method: 'POST', token, body: { event_id: eventId, age_group_id: ageGroupId } }),
};

export const scheduleApi = {
  list: (token) => request('/api/admin/schedule', { token }),
  generateDraft: (token, body) => request('/api/admin/schedule/generate-draft', { method: 'POST', token, body }),
  update: (token, id, body) => request(`/api/admin/schedule/${id}`, { method: 'PUT', token, body }),
  setGroupMeta: (token, id, body) => request(`/api/admin/schedule/${id}/group-meta`, { method: 'PATCH', token, body }),
  publish: (token, cutoff_date) => request('/api/admin/schedule/publish', { method: 'POST', token, body: { cutoff_date } }),
  publicStatus: (token) => request('/api/admin/schedule/public-status', { token }),
  publishPublic: (token) => request('/api/admin/schedule/publish-public', { method: 'POST', token, body: {} }),
  unpublish: (token, id) => request(`/api/admin/schedule/${id}/unpublish`, { method: 'POST', token, body: {} }),
  combine: (token, id) => request(`/api/admin/schedule/${id}/combine`, { method: 'POST', token, body: {} }),
  split: (token, id) => request(`/api/admin/schedule/${id}/split`, { method: 'POST', token, body: {} }),
  dayReport: async (token, date) => {
    const res = await fetch(`${API_BASE}/api/admin/schedule/day-report?date=${encodeURIComponent(date)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  fullReport: async (token, from, to) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const res = await fetch(`${API_BASE}/api/admin/schedule/full-report?${qs.toString()}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  lock: (token) => request('/api/admin/schedule/lock', { method: 'POST', token, body: {} }),
  unlock: (token) => request('/api/admin/schedule/unlock', { method: 'POST', token, body: {} }),
  remove: (token, id) => request(`/api/admin/schedule/${id}`, { method: 'DELETE', token }),
  checkMove: (token, id, body) => request(`/api/admin/schedule/${id}/check-move`, { method: 'POST', token, body }),
  clearDrafts: (token) => request('/api/admin/schedule/clear-drafts', { method: 'POST', token, body: {} }),
  rowState: (token, id, state) => request(`/api/admin/schedule/${id}/state`, { method: 'POST', token, body: { state } }),
  dateState: (token, date, state) => request('/api/admin/schedule/date-state', { method: 'POST', token, body: { date, state } }),
  moveDate: (token, from_date, to_date) => request('/api/admin/schedule/move-date', { method: 'POST', token, body: { from_date, to_date } }),
  moveDateCheck: (token, from_date, to_date) => request('/api/admin/schedule/move-date/check', { method: 'POST', token, body: { from_date, to_date } }),
  addable: (token) => request('/api/admin/schedule/addable', { token }),
  addRow: (token, body) => request('/api/admin/schedule/add-row', { method: 'POST', token, body }),
  removeGroup: (token, id, code) => request(`/api/admin/schedule/${id}/remove-group`, { method: 'POST', token, body: { code } }),
  categoryDates: (token) => request('/api/admin/schedule/category-dates', { token }),
  saveCategoryDates: (token, dates) => request('/api/admin/schedule/category-dates', { method: 'PUT', token, body: { dates } }),
};

// ── Schools lookup ───────────────────────────────────────────────────────────
export const timerApi = {
  myEvents: (token) => request('/api/timer/my-events', { token }),
  groups: (token, eventId) => request(`/api/timer/groups/${eventId}`, { token }),
  participants: (token, eventId, ageGroupId) =>
    request(`/api/timer/participants/${eventId}${ageGroupId ? `?age_group_id=${ageGroupId}` : ''}`, { token }),
  start: (token, eventId, body) => request(`/api/timer/${eventId}/start`, { method: 'POST', token, body }),
  stop: (token, eventId, registration_id) => request(`/api/timer/${eventId}/stop`, { method: 'POST', token, body: { registration_id } }),
  override: (token, eventId, body) => request(`/api/timer/${eventId}/override`, { method: 'POST', token, body }),
};

export const mcApi = {
  myEvents: (token) => request('/api/mc/my-events', { token }),
  script: (token, eventId, ageGroupId) => request(`/api/mc/script/${eventId}${ageGroupId ? `?age_group_id=${ageGroupId}` : ''}`, { token }),
  participants: (token, eventId) => request(`/api/mc/participants/${eventId}`, { token }),
};

export const eventStaffApi = {
  users: (token, role) => request(`/api/admin/event-staff/users?role=${role}`, { token }),
  createUser: (token, body) => request('/api/admin/event-staff/users', { method: 'POST', token, body }),
  forEvent: (token, eventId, ageGroupId) => request(`/api/admin/event-staff/event/${eventId}${qs({ age_group_id: ageGroupId })}`, { token }),
  assign: (token, body) => request('/api/admin/event-staff/assign', { method: 'POST', token, body }),
  unassign: (token, role, assignmentId) => request(`/api/admin/event-staff/assign/${role}/${assignmentId}`, { method: 'DELETE', token }),
};

export const usersApi = {
  list: (token) => request('/api/admin/users', { token }),
  create: (token, body) => request('/api/admin/users', { method: 'POST', token, body }),
  update: (token, id, body) => request(`/api/admin/users/${id}`, { method: 'PATCH', token, body }),
};

export const resultsApi = {
  groups: (token, eventId) => request(`/api/admin/results/${eventId}/groups`, { token }),
  pendingPublish: (token) => request('/api/admin/results/pending-publish', { token }),
  get: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}`, { token }),
  compute: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}/compute`, { method: 'POST', token, body: {} }),
  reviewDivergence: (token, eventId, ag, registration_id, note) => request(`/api/admin/results/${eventId}/${ag}/divergence`, { method: 'POST', token, body: { registration_id, note } }),
  finalise: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}/finalise`, { method: 'POST', token, body: {} }),
  publish: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}/publish`, { method: 'POST', token, body: {} }),
  unpublish: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}/unpublish`, { method: 'POST', token, body: {} }),
  backfillRanks: (token) => request('/api/admin/results/backfill-ranks', { method: 'POST', token, body: {} }),
  overrideGrade: (token, eventId, registrationId, body) =>
    request(`/api/admin/results/${eventId}/${registrationId}/grade-override`, { method: 'POST', token, body }),
  /** Full results extract (all completed groups) as Excel. Returns a Blob. */
  exportXlsx: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/results/export.xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  tiebreakUnlock: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}/tiebreak/unlock`, { method: 'POST', token, body: {} }),
  tiebreakMarks: (token, eventId, ag, unlock_id, marks) => request(`/api/admin/results/${eventId}/${ag}/tiebreak/marks`, { method: 'POST', token, body: { unlock_id, marks } }),
  setExtraPrize: (token, eventId, ag, registration_id, extra_prize_type) => request(`/api/admin/results/${eventId}/${ag}/extra-prize`, { method: 'POST', token, body: { registration_id, extra_prize_type } }),
  disqualify: (token, eventId, registration_id, reason) => request(`/api/admin/results/${eventId}/${registration_id}/disqualify`, { method: 'POST', token, body: { reason } }),
  reinstate: (token, eventId, registration_id, reason) => request(`/api/admin/results/${eventId}/${registration_id}/reinstate`, { method: 'POST', token, body: { reason } }),
  sheet: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}/sheet`, { token }),
  winners: (token, eventId, ag) => request(`/api/admin/results/${eventId}/${ag}/winners`, { token }),
  winnerPhoto: (token, participantId, file) => {
    const fd = new FormData(); fd.append('file', file);
    return request(`/api/admin/results/winner-photo/${participantId}`, { method: 'POST', token, body: fd, isFormData: true });
  },
  winnerPhotoTeam: (token, teamId, file) => {
    const fd = new FormData(); fd.append('file', file);
    return request(`/api/admin/results/winner-photo-team/${teamId}`, { method: 'POST', token, body: fd, isFormData: true });
  },
};

export const chestApi = {
  groups: (token, eventId) => request(`/api/admin/chest/${eventId}/groups`, { token }),
  roster: (token, eventId, ageGroupId) =>
    request(`/api/admin/chest/${eventId}/roster${ageGroupId ? `?age_group_id=${ageGroupId}` : ''}`, { token }),
  teamRoster: (token, eventId) =>
    request(`/api/admin/chest/${eventId}/team-roster`, { token }),
  assignTeams: (token, eventId) =>
    request(`/api/admin/chest/${eventId}/assign-teams`, { method: 'POST', token, body: {} }),
  memberAttendance: (token, eventId, teamId, participant_id, present) =>
    request(`/api/admin/chest/${eventId}/team/${teamId}/member-attendance`, { method: 'POST', token, body: { participant_id, present } }),
  substitute: (token, eventId, teamId, body) =>
    request(`/api/admin/chest/${eventId}/team/${teamId}/substitute`, { method: 'POST', token, body }),
  markAttendance: (token, eventId, registration_id, present) =>
    request(`/api/admin/chest/${eventId}/attendance`, { method: 'POST', token, body: { registration_id, present } }),
  assignAuto: (token, eventId, age_group_id) =>
    request(`/api/admin/chest/${eventId}/assign-auto`, { method: 'POST', token, body: { age_group_id } }),
  assignTimeslot: (token, eventId, age_group_id) =>
    request(`/api/admin/chest/${eventId}/assign-timeslot`, { method: 'POST', token, body: { age_group_id } }),
  assignSlot: (token, eventId, age_group_id, time_slot_id) =>
    request(`/api/admin/chest/${eventId}/assign-slot`, { method: 'POST', token, body: { age_group_id, time_slot_id } }),
  slotPlan: (token, eventId, age_group_id) =>
    request(`/api/admin/chest/${eventId}/slot-plan${qs({ age_group_id })}`, { token }),
  allocateSlots: (token, eventId, age_group_id) =>
    request(`/api/admin/chest/${eventId}/allocate-slots`, { method: 'POST', token, body: { age_group_id } }),
  clearSlots: (token, eventId, age_group_id) =>
    request(`/api/admin/chest/${eventId}/clear-slots`, { method: 'POST', token, body: { age_group_id } }),
  moveSlot: (token, eventId, registration_id, time_slot_id) =>
    request(`/api/admin/chest/${eventId}/move-slot`, { method: 'POST', token, body: { registration_id, time_slot_id } }),
  /** Per-slot participant list as Excel (to share with parents). Returns a Blob. */
  slotPlanXlsx: async (token, eventId, age_group_id) => {
    const res = await fetch(`${API_BASE}/api/admin/chest/${eventId}/slot-plan-xlsx${qs({ age_group_id })}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Download failed');
    return res.blob();
  },
  manual: (token, regId, event_id, chest_number, mode, reason) =>
    request(`/api/admin/chest/manual/${regId}`, { method: 'PUT', token, body: { event_id, chest_number, mode, reason } }),
  clear: (token, eventId, ageGroupId, reason) =>
    request(`/api/admin/chest/${eventId}${ageGroupId ? `?age_group_id=${ageGroupId}` : ''}`, { method: 'DELETE', token, body: { reason } }),
};

export const videoApi = {
  // Coordinator (Event Day): opt a registration in / change method / opt out.
  setRequest: (token, eventId, registration_id, payment_method) =>
    request(`/api/admin/video/${eventId}/request`, { method: 'POST', token, body: { registration_id, payment_method } }),
  setMethod: (token, registration_id, payment_method) =>
    request(`/api/admin/video/request/${registration_id}`, { method: 'PUT', token, body: { payment_method } }),
  setAmount: (token, registration_id, amount) =>
    request(`/api/admin/video/request/${registration_id}/amount`, { method: 'PUT', token, body: { amount } }),
  remove: (token, registration_id) =>
    request(`/api/admin/video/request/${registration_id}`, { method: 'DELETE', token }),
  // Videographer (Media): tick recorded / done.
  setRecorded: (token, registration_id, recorded) =>
    request(`/api/admin/video/request/${registration_id}/recorded`, { method: 'PUT', token, body: { recorded } }),
  setPaymentReceived: (token, registration_id, received) =>
    request(`/api/admin/video/request/${registration_id}/payment-received`, { method: 'PUT', token, body: { received } }),
  setReleaseHold: (token, registration_id, hold) =>
    request(`/api/admin/video/request/${registration_id}/release-hold`, { method: 'PUT', token, body: { hold } }),
  // Opted-in lists.
  requests: (token, params = {}) => request(`/api/admin/video/requests${qs(params)}`, { token }),
  requestsCsv: (token, params = {}) => request(`/api/admin/video/requests${qs({ ...params, format: 'csv' })}`, { token }),
  setLink: (token, registration_id, url) =>
    request(`/api/admin/video/request/${registration_id}/link`, { method: 'PUT', token, body: { url } }),
  // Chairman gate: release / hide all performance videos for parents.
  releaseStatus: (token, yearId) => request(`/api/admin/video/release-status${qs({ year_id: yearId })}`, { token }),
  setRelease: (token, released, yearId) =>
    request('/api/admin/video/release', { method: 'PUT', token, body: { released, year_id: yearId } }),
  financeSummary: (token, yearId) => request(`/api/admin/video/finance-summary${qs({ year_id: yearId })}`, { token }),
  collectionsXlsx: async (token, yearId) => {
    const res = await fetch(`${API_BASE}/api/admin/video/collections-xlsx${qs({ year_id: yearId })}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
};

export const schoolsApi = {
  list: (token) => request('/api/admin/schools', { token }),
};

export const judgesApi = {
  list: (token) => request('/api/admin/judges', { token }),
  exportXlsx: async (token) => {
    const res = await fetch(`${API_BASE}/api/admin/judges/export-xlsx`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => null); throw new ApiError(d?.error || 'Download failed', res.status, d); }
    return res.blob();
  },
  performance: (token) => request('/api/admin/judges/performance', { token }),
  rate: (token, judgeId, body) => request(`/api/admin/judges/performance/${judgeId}`, { method: 'POST', token, body }),
  uploadPhoto: (token, file) => {
    const fd = new FormData();
    fd.append('file', file, (file && file.name) || 'photo.jpg');
    return request('/api/admin/judges/photo', { method: 'POST', token, body: fd, isFormData: true });
  },
  full: (token, id) => request(`/api/admin/judges/${id}/full`, { token }),
  create: (token, body) => request('/api/admin/judges', { method: 'POST', token, body }),
  update: (token, id, body) => request(`/api/admin/judges/${id}`, { method: 'PUT', token, body }),
  remove: (token, id) => request(`/api/admin/judges/${id}`, { method: 'DELETE', token }),
  blacklist: (token, id, reason) => request(`/api/admin/judges/${id}/blacklist`, { method: 'POST', token, body: { reason } }),
  unblacklist: (token, id) => request(`/api/admin/judges/${id}/unblacklist`, { method: 'POST', token, body: {} }),
  sendOtp: (token, id) => request(`/api/admin/judges/${id}/send-otp`, { method: 'POST', token, body: {} }),
  assignments: (token, id) => request(`/api/admin/judges/${id}/assignments`, { token }),
  eventJudges: (token, eventId) => request(`/api/admin/judges/event/${eventId}`, { token }),
  scheduleEvents: (token) => request('/api/admin/judges/schedule-events', { token }),
  candidates: (token, eventId, ageGroupId) => request(`/api/admin/judges/candidates/${eventId}${qs({ age_group_id: ageGroupId })}`, { token }),
  eventAssignments: (token) => request('/api/admin/judges/event-assignments', { token }),
  judgesByEvent: (token) => request('/api/admin/judges/by-event', { token }),
  sendEventOtps: (token, eventId, ageGroupId) => request(`/api/admin/judges/event/${eventId}/send-otps`, { method: 'POST', token, body: { age_group_id: ageGroupId } }),
  assign: (token, body) => request('/api/admin/judges/assign', { method: 'POST', token, body }),
  unassign: (token, assignmentId) => request(`/api/admin/judges/assign/${assignmentId}`, { method: 'DELETE', token }),
  blacklistReport: (token) => request('/api/admin/judges/blacklist-report', { token }),
  resetSession: (token, id) => request(`/api/admin/judges/${id}/reset-session`, { method: 'POST', token, body: {} }),
  currentOtp: (token, id) => request(`/api/admin/judges/${id}/otp`, { token }),
  resetOtp: (token, id) => request(`/api/admin/judges/${id}/otp/reset`, { method: 'POST', token, body: {} }),
};

export { ApiError };

// ── Security (senior staff) ──────────────────────────────────────────────────
export const securityApi = {
  audit: (token) => request('/api/admin/security/audit', { token }),
};

// Grand Finale trophy distribution — live board + attendance.
export const finaleApi = {
  distribution: (token) => request('/api/admin/finale/distribution', { token }),
  setAttendance: (token, participant_id, status) =>
    request('/api/admin/finale/attendance', { method: 'POST', token, body: { participant_id, status } }),
  resetAttendance: (token) => request('/api/admin/finale/attendance/reset', { method: 'POST', token, body: {} }),
};
