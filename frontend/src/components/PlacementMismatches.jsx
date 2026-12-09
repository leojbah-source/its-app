// src/components/PlacementMismatches.jsx
// Read-only check: published individual contests whose stored placings don't match
// the current prize rule (e.g. a rank-3 with no stored 3rd, published before the
// top-3 rule change). Lists them so the Chairman can recompute & republish each.
import { useState, useCallback } from 'react';
import { RefreshCw, AlertTriangle } from 'lucide-react';
import { Card } from './ui/Card';
import Button from './ui/Button';
import { awardsApi } from '../api/client';

const place = (p) => (p === 1 ? '1st' : p === 2 ? '2nd' : p === 3 ? '3rd' : 'no prize');

export default function PlacementMismatches({ token }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try { setData(await awardsApi.placementMismatches(token)); }
    catch (e) { setErr(e.message); }
    finally { setLoading(false); }
  }, [token]);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-semibold text-navy-800">
            <AlertTriangle size={18} /> Published placings vs current rule
          </h3>
          <p className="text-sm text-slate-500">
            Finds published individual contests where a stored placing doesn’t match the current top-3 rule — e.g. a
            rank-3 child with no stored 3rd, published before the rule change. Read-only; fix each on the Results screen
            with Unpublish → Compute &amp; save → Publish.
          </p>
        </div>
        <Button variant="outline" icon={RefreshCw} onClick={load} loading={loading}>{data ? 'Re-check' : 'Check now'}</Button>
      </div>

      {err && <Card className="p-3 text-sm text-red-600">{err}</Card>}

      {data && (data.count === 0 ? (
        <Card className="p-3 text-sm text-emerald-700">All published placings match the current rule — nothing to republish.</Card>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-medium text-amber-700">{data.count} contest(s) need recompute &amp; republish:</p>
          {data.groups.map((g) => (
            <Card key={`${g.event_id}-${g.age_group_id}`} className="p-3">
              <p className="text-sm font-semibold text-navy-800">
                <span className="font-mono text-xs text-navy-600">{g.event_code}</span> {g.event_name}
                <span className="text-slate-500"> · {g.age_group_label}</span>
              </p>
              <ul className="mt-1 space-y-0.5 text-sm text-slate-600">
                {g.mismatches.map((m, i) => (
                  <li key={i}>
                    Chest {m.chest_number ?? '—'} · {m.name}:{' '}
                    <span className="text-slate-400">stored {place(m.stored)}</span>{' → '}
                    <span className="font-medium text-navy-700">should be {place(m.computed)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      ))}
    </section>
  );
}
