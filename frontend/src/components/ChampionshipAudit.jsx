// src/components/ChampionshipAudit.jsx
// Read-only Championship Audit against General Rules §5, with per-participant
// drill-down. Click any name to verify that child's full individual results.
import { useState, useCallback, useEffect } from 'react';
import { Trophy, AlertTriangle, RefreshCw, ScrollText, X } from 'lucide-react';
import { Card, Badge } from './ui/Card';
import Button from './ui/Button';
import { awardsApi } from '../api/client';

const find = (arr, pid) => (arr || []).find((x) => x.pid === pid) || null;
const placeLabel = (p) => (p === 1 ? '1st' : p === 2 ? '2nd' : p === 3 ? '3rd' : '—');

function Status({ c }) {
  if (c.qualifies) return <Badge tone="success">qualifies</Badge>;
  return <span className="text-xs text-red-600">{(c.fail || []).join(' · ')}</span>;
}
function Th({ children, className = '' }) {
  return <th className={`px-2 py-1.5 text-left font-semibold text-slate-600 ${className}`}>{children}</th>;
}
function Td({ children, className = '' }) {
  return <td className={`px-2 py-1.5 ${className}`}>{children}</td>;
}
function Name({ c, onPick, bold }) {
  return (
    <button type="button" onClick={() => onPick(c.pid)}
      className={`text-left text-navy-700 hover:underline ${bold ? 'font-semibold' : ''}`}>
      {c.name}<span className="block text-xs font-normal text-slate-400">{c.school}</span>
    </button>
  );
}

function ResultModal({ token, pid, onClose }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let ok = true; setLoading(true); setErr('');
    awardsApi.participantResults(token, pid)
      .then((r) => { if (ok) { setD(r); setLoading(false); } })
      .catch((e) => { if (ok) { setErr(e.message); setLoading(false); } });
    return () => { ok = false; };
  }, [token, pid]);

  const ind = d?.individual || [];
  const totals = ind.filter((r) => !r.disqualified).reduce((a, r) => {
    a.pts += Number(r.total) || 0;
    if (r.prize_place === 1) a.f += 1; else if (r.prize_place === 2) a.s += 1; else if (r.prize_place === 3) a.t += 1;
    if (r.grade === 'A') a.ag += 1;
    if (r.prize_place >= 1 && r.prize_place <= 3) a.cats.add(r.category);
    return a;
  }, { pts: 0, f: 0, s: 0, t: 0, ag: 0, cats: new Set() });

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 overflow-y-auto" onClick={onClose}>
      <div className="mt-10 w-full max-w-3xl rounded-xl border border-slate-200 bg-white shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 border-b border-slate-100 p-4">
          <div>
            <h3 className="text-lg font-semibold text-navy-800">{d?.participant?.full_name || 'Loading…'}</h3>
            {d?.participant && (
              <p className="text-xs text-slate-500">
                {d.participant.school} · {d.participant.age_group} · {d.participant.gender === 'F' ? 'Girl' : d.participant.gender === 'M' ? 'Boy' : '—'}
                {d.participant.member_no ? <> · KCA ID <span className="font-mono">{d.participant.member_no}</span> {d.member_valid ? <Badge tone="success">valid</Badge> : <Badge tone="danger">invalid</Badge>}</> : null}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100"><X size={18} /></button>
        </div>
        <div className="p-4">
          {loading ? <p className="py-6 text-center text-sm text-slate-400">Loading…</p>
            : err ? <p className="py-6 text-center text-sm text-red-600">{err}</p>
            : (
              <>
                <div className="mb-3 flex flex-wrap gap-2 text-sm">
                  <Badge tone="navy">{totals.pts} pts</Badge>
                  <Badge tone="gold">{totals.f} × 1st</Badge>
                  <Badge tone="neutral">{totals.s} × 2nd</Badge>
                  <Badge tone="neutral">{totals.t} × 3rd</Badge>
                  <Badge tone="success">{totals.ag} × A</Badge>
                  <Badge tone="neutral">{totals.cats.size} categories</Badge>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-sm">
                    <thead>
                      <tr className="border-b border-slate-200">
                        <Th>Event</Th><Th>Category</Th><Th className="text-center">Chest</Th>
                        <Th className="text-center">Prize</Th><Th className="text-center">Grade</Th>
                        <Th className="text-right">Rank</Th><Th className="text-right">Grade pts</Th>
                        <Th className="text-right">Total</Th><Th className="text-center">Pub</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {ind.map((r, i) => (
                        <tr key={i} className={`border-b border-slate-100 ${r.disqualified ? 'text-slate-400 line-through' : ''}`}>
                          <Td><span className="font-mono text-[11px] text-navy-600">{r.event_code}</span> {r.event_name}</Td>
                          <Td className="text-slate-500">{(r.category || '').replace(/ *\(.*\)/, '')}</Td>
                          <Td className="text-center">{r.chest_number ?? '—'}</Td>
                          <Td className="text-center">
                            {placeLabel(r.prize_place)}
                            {r.extra_prize_type === 'additional_3rd' && <Badge tone="warning" className="ml-1">+3rd</Badge>}
                          </Td>
                          <Td className="text-center">{r.grade || '—'}</Td>
                          <Td className="text-right tabular-nums">{r.rank_points}</Td>
                          <Td className="text-right tabular-nums">{r.grade_points}</Td>
                          <Td className="text-right font-semibold tabular-nums">{r.total}</Td>
                          <Td className="text-center">{r.is_published ? '✓' : '—'}</Td>
                        </tr>
                      ))}
                      {ind.length === 0 && <tr><td colSpan={9} className="py-4 text-center text-slate-400">No individual results.</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3">
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Team events</p>
                  {(d.teams || []).length === 0 ? <p className="text-sm text-slate-400">No team events.</p>
                    : <ul className="space-y-1 text-sm">
                        {d.teams.map((t, i) => (
                          <li key={i} className="flex flex-wrap items-center gap-2">
                            <span>{t.event_name}</span>
                            {t.att === 'absent' ? <Badge tone="danger">absent</Badge> : <Badge tone="success">present</Badge>}
                            {t.team_grade && <Badge tone="neutral">grade {t.team_grade}</Badge>}
                            {t.team_place && <Badge tone="gold">{placeLabel(t.team_place)}</Badge>}
                          </li>
                        ))}
                      </ul>}
                </div>
              </>
            )}
        </div>
      </div>
    </div>
  );
}

function GroupTable({ g, onPick }) {
  const champ = find(g.candidates, g.champion);
  const special = find(g.candidates, g.special);
  return (
    <Card className="p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-navy-800">{g.ag_label}</h4>
        <div className="text-sm">
          {champ ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-gold-700">
              <Trophy size={15} /> {champ.name} <span className="font-normal text-slate-500">· {champ.points} pts</span>
            </span>
          ) : <span className="text-red-600">No qualifying Group Champion</span>}
        </div>
      </div>
      {special && (
        <p className="mb-2 text-xs text-navy-700">
          KCA Special Group Championship (§5.4): <b>{special.name}</b> — {special.points} pts
          <span className="text-slate-500"> (group champion is not a KCA member)</span>
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <Th>Participant</Th><Th className="text-right">Pts</Th>
              <Th className="text-center">1st</Th><Th className="text-center">2nd</Th><Th className="text-center">3rd</Th>
              <Th className="text-center">A</Th><Th className="text-center">Cats</Th><Th className="text-center">Team</Th>
              <Th>§5.3 status</Th>
            </tr>
          </thead>
          <tbody>
            {g.candidates.map((c) => {
              const isChamp = c.pid === g.champion;
              return (
                <tr key={c.pid} className={`border-b border-slate-100 ${isChamp ? 'bg-gold-50' : ''}`}>
                  <Td>
                    {isChamp && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                    <Name c={c} onPick={onPick} bold={isChamp} />
                    {c.member && <Badge tone="navy" className="ml-1">KCA</Badge>}
                    {c.top_award && <Badge tone="gold" className="ml-1">{c.top_award}</Badge>}
                  </Td>
                  <Td className="text-right tabular-nums">{c.points}</Td>
                  <Td className="text-center tabular-nums">{c.firsts}</Td>
                  <Td className="text-center tabular-nums">{c.seconds}</Td>
                  <Td className="text-center tabular-nums">{c.thirds}</Td>
                  <Td className="text-center tabular-nums">{c.a_grades}</Td>
                  <Td className="text-center tabular-nums">{c.cat_prize_count}</Td>
                  <Td className="text-center">{c.team?.participated ? '✓' : '—'}</Td>
                  <Td><Status c={c} /></Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function KcaGroup({ g, onPick }) {
  const special = (g.members || []).find((m) => m.pid === g.special) || null;
  return (
    <Card className="p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-navy-800">{g.ag_label}</h4>
        <div className="text-sm">
          {g.special ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-gold-700">
              <Trophy size={15} /> §5.4: {special?.name} <span className="font-normal text-slate-500">· {special?.points} pts</span>
            </span>
          ) : g.champion_is_member ? (
            <span className="text-slate-500">Not awarded — group champion is a KCA member</span>
          ) : <span className="text-slate-500">No qualifying KCA child</span>}
        </div>
      </div>
      {g.invalid_ids > 0 && <p className="mb-2 text-xs text-amber-700">{g.invalid_ids} entry(ies) had an invalid member ID (Nil/No/0/NA…) and were excluded.</p>}
      {(!g.members || g.members.length === 0) ? (
        <p className="text-sm text-slate-400">No valid KCA member IDs in this group.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b border-slate-200">
                <Th>Member ID</Th><Th>Participant</Th><Th>Membership</Th><Th className="text-right">Pts</Th>
                <Th className="text-center">1st</Th><Th className="text-center">A</Th><Th className="text-center">Cats</Th>
                <Th className="text-center">Team</Th><Th>§5.4</Th>
              </tr>
            </thead>
            <tbody>
              {g.members.map((m) => {
                const isW = m.pid === g.special;
                return (
                  <tr key={m.pid} className={`border-b border-slate-100 ${isW ? 'bg-gold-50' : ''}`}>
                    <Td className="font-mono text-navy-800">{m.member_no}</Td>
                    <Td>
                      {isW && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                      <Name c={m} onPick={onPick} bold={isW} />
                    </Td>
                    <Td><span className={m.member_status === 'active' ? 'text-emerald-700' : 'text-amber-700'}>{m.member_status || '—'}</span></Td>
                    <Td className="text-right tabular-nums">{m.points}</Td>
                    <Td className="text-center tabular-nums">{m.firsts}</Td>
                    <Td className="text-center tabular-nums">{m.a_grades}</Td>
                    <Td className="text-center tabular-nums">{m.cat_prize_count}</Td>
                    <Td className="text-center">{m.team ? '✓' : '—'}</Td>
                    <Td>{m.meets54 ? <Badge tone="success">meets §5.4</Badge> : <span className="text-xs text-red-600">{(m.fail54 || []).join(' · ')}</span>}</Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function IndivTable({ block, title, subtitle, onPick }) {
  const winner = find(block.candidates, block.winner);
  return (
    <Card className="p-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-navy-800">{title}</h4>
        <div className="text-sm">
          {winner ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-gold-700">
              <Trophy size={15} /> {winner.name} <span className="font-normal text-slate-500">· {winner.capped_points} pts</span>
            </span>
          ) : <span className="text-red-600">No qualifying winner</span>}
        </div>
      </div>
      <p className="mb-2 text-xs text-slate-500">{subtitle}</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <Th>Participant</Th><Th>Group</Th><Th className="text-right">Pts*</Th>
              <Th className="text-center">1st</Th><Th className="text-center">A</Th>
              <Th className="text-center">Cats</Th><Th className="text-center">A/B team</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {block.candidates.map((c) => {
              const isW = c.pid === block.winner;
              return (
                <tr key={c.pid} className={`border-b border-slate-100 ${isW ? 'bg-gold-50' : ''}`}>
                  <Td>
                    {isW && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                    <Name c={c} onPick={onPick} bold={isW} />
                  </Td>
                  <Td className="text-slate-500">{c.ag_label}</Td>
                  <Td className="text-right tabular-nums">{c.capped_points}</Td>
                  <Td className="text-center tabular-nums">{c.firsts}</Td>
                  <Td className="text-center tabular-nums">{c.a_grades}</Td>
                  <Td className="text-center tabular-nums">{c.cat_prize_count}</Td>
                  <Td className="text-center">{c.team?.ab ? '✓' : '—'}</Td>
                  <Td><Status c={c} /></Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function RatnaTable({ r, onPick }) {
  const winner = find(r.candidates, r.winner);
  return (
    <Card className="p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-navy-800">{r.label}</h4>
        <div className="text-sm">
          {winner ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-gold-700">
              <Trophy size={15} /> {winner.name} <span className="font-normal text-slate-500">· {winner.cat_points} pts</span>
            </span>
          ) : <span className="text-red-600">No qualifying winner</span>}
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <Th>Participant</Th><Th>Group</Th><Th className="text-right">Cat pts</Th>
              <Th className="text-center">1st</Th><Th className="text-center">A</Th><Th className="text-center">Team</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            {r.candidates.map((c) => {
              const isW = c.pid === r.winner;
              return (
                <tr key={c.pid} className={`border-b border-slate-100 ${isW ? 'bg-gold-50' : ''}`}>
                  <Td>
                    {isW && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                    <Name c={c} onPick={onPick} bold={isW} />
                  </Td>
                  <Td className="text-slate-500">{c.ag_label}</Td>
                  <Td className="text-right tabular-nums">{c.cat_points}</Td>
                  <Td className="text-center tabular-nums">{c.firsts_in_cat}</Td>
                  <Td className="text-center tabular-nums">{c.a_in_cat}</Td>
                  <Td className="text-center">{c.team ? '✓' : '—'}</Td>
                  <Td><Status c={c} /></Td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function ChampionshipAudit({ token }) {
  const [audit, setAudit] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState(null);

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    try { setAudit(await awardsApi.championshipAudit(token, 'active')); }
    catch (e) { setErr(e.message); }
    finally { setLoading(false); }
  }, [token]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-semibold text-navy-800">
            <ScrollText size={18} /> Championship Audit — General Rules §5
          </h3>
          <p className="text-sm text-slate-500">
            Applies the qualification criteria (≥1 first prize, ≥1 A grade, prizes in ≥3 categories, team participation)
            to finalised results. Click any name to verify that child's full results. Advisory only — the Chairman decides.
          </p>
        </div>
        <Button variant="outline" icon={RefreshCw} onClick={load} loading={loading}>
          {audit ? 'Refresh audit' : 'Run audit'}
        </Button>
      </div>

      {err && <Card className="p-3 text-sm text-red-600">{err}</Card>}

      {audit && (
        <div className="space-y-5">
          <Card className="flex items-start gap-2 bg-amber-50 p-3 text-xs text-amber-800">
            <AlertTriangle size={15} className="mt-0.5 shrink-0" />
            <div>
              <p>{audit.note}</p>
              {audit.data_caveats?.participants_with_unpublished_results > 0 && (
                <p className="mt-1">{audit.data_caveats.participants_with_unpublished_results} participant(s) still have unpublished results — figures may change once everything is published.</p>
              )}
              {audit.data_caveats?.gender_unknown > 0 && (
                <p className="mt-1">{audit.data_caveats.gender_unknown} participant(s) have no gender on record (excluded from Kalathilakam/Kalaprathibha).</p>
              )}
            </div>
          </Card>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">Group Championship (§5.3) & KCA Special (§5.4)</h3>
            <div className="space-y-3">{audit.groups.map((g) => <GroupTable key={g.ag_id} g={g} onPick={setPick} />)}</div>
          </div>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">KCA members — by age group (§5.4 verification)</h3>
            <p className="mb-2 text-xs text-slate-500">
              Parents with a <b>valid</b> KCA member ID are treated as active members here, so a §5.4 winner is shown for each group —
              verify the actual membership status against your records before announcing. Invalid IDs (Nil/No/0/NA…) are excluded.
              §5.4 applies only when that group's champion is not a KCA member.
            </p>
            <div className="space-y-3">{audit.kca_by_group.map((g) => <KcaGroup key={g.ag_id} g={g} onPick={setPick} />)}</div>
          </div>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">Kalathilakam & Kalaprathibha (§5.5 / §5.6)</h3>
            <div className="space-y-3">
              <IndivTable block={audit.kalathilakam} onPick={setPick} title="Kalathilakam (top Girl)"
                subtitle="Needs ≥1 first, ≥1 A grade, prizes in ≥3 categories, and ≥1 A/B grade in a team event. *Points = best 6 results per category." />
              <IndivTable block={audit.kalaprathibha} onPick={setPick} title="Kalaprathibha (top Boy)"
                subtitle="Needs ≥1 first, ≥1 A grade, prizes in ≥3 categories, and ≥1 A/B grade in a team event. *Points = best 6 results per category." />
            </div>
          </div>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">Special Ratna Awards (§5.7)</h3>
            <p className="mb-2 text-xs text-slate-500">
              Highest points in the category across all age groups, with ≥1 first prize and ≥1 A grade in that category, and team participation.
            </p>
            <div className="space-y-3">{audit.ratna.map((r) => <RatnaTable key={r.key} r={r} onPick={setPick} />)}</div>
          </div>
        </div>
      )}

      {pick && <ResultModal token={token} pid={pick} onClose={() => setPick(null)} />}
    </section>
  );
}
