// src/components/ChampionshipAudit.jsx
// Read-only Championship Audit against General Rules §5. Fetches the computed
// audit (/api/admin/awards/:year/championship-audit) and shows, for every
// award, each candidate with per-criterion pass/fail so the Chairman can
// verify winners. Does NOT decide anything — purely advisory.
import { useState, useCallback } from 'react';
import { Trophy, AlertTriangle, RefreshCw, ScrollText } from 'lucide-react';
import { Card, Badge } from './ui/Card';
import Button from './ui/Button';
import { awardsApi } from '../api/client';

const find = (arr, pid) => (arr || []).find((x) => x.pid === pid) || null;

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

function GroupTable({ g }) {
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
          ) : (
            <span className="text-red-600">No qualifying Group Champion</span>
          )}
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
                  <Td className={isChamp ? 'font-semibold' : ''}>
                    {isChamp && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                    {c.name}
                    {c.member && <Badge tone="navy" className="ml-1">KCA</Badge>}
                    <span className="block text-xs text-slate-400">{c.school}</span>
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

function IndivTable({ block, title, subtitle }) {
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
          ) : (
            <span className="text-red-600">No qualifying winner</span>
          )}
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
                  <Td className={isW ? 'font-semibold' : ''}>
                    {isW && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                    {c.name}<span className="block text-xs text-slate-400">{c.school}</span>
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

function RatnaTable({ r }) {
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
          ) : (
            <span className="text-red-600">No qualifying winner</span>
          )}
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
                  <Td className={isW ? 'font-semibold' : ''}>
                    {isW && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                    {c.name}<span className="block text-xs text-slate-400">{c.school}</span>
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

function KcaGroup({ g }) {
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
          ) : (
            <span className="text-slate-500">No qualifying KCA child</span>
          )}
        </div>
      </div>
      {(!g.members || g.members.length === 0) ? (
        <p className="text-sm text-slate-400">No KCA member IDs entered in this group.</p>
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
                    <Td className={isW ? 'font-semibold' : ''}>
                      {isW && <Trophy size={13} className="mr-1 inline text-gold-600" />}
                      {m.name}<span className="block text-xs text-slate-400">{m.school}</span>
                    </Td>
                    <Td>
                      <span className={m.member_status === 'active' ? 'text-emerald-700' : 'text-amber-700'}>{m.member_status || '—'}</span>
                      {m.member_upto && <span className="block text-xs text-slate-400">upto {m.member_upto}{m.member_valid === false ? ' · expired' : ''}</span>}
                    </Td>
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

export default function ChampionshipAudit({ token }) {
  const [audit, setAudit] = useState(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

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
            to finalised results. Advisory only — the Chairman decides.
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
                <p className="mt-1">
                  {audit.data_caveats.participants_with_unpublished_results} participant(s) still have unpublished
                  results — figures may change once everything is published.
                </p>
              )}
              {audit.data_caveats?.gender_unknown > 0 && (
                <p className="mt-1">{audit.data_caveats.gender_unknown} participant(s) have no gender on record (excluded from Kalathilakam/Kalaprathibha).</p>
              )}
            </div>
          </Card>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">Group Championship (§5.3) & KCA Special (§5.4)</h3>
            <div className="space-y-3">
              {audit.groups.map((g) => <GroupTable key={g.ag_id} g={g} />)}
            </div>
          </div>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">KCA members — by age group (§5.4 verification)</h3>
            <p className="mb-2 text-xs text-slate-500">
              Every participant whose parent entered a KCA member ID{audit.required_subscription_upto ? ` (subscription required up to ${audit.required_subscription_upto})` : ''}.
              Verify the codes against your records. §5.4 is awarded only when that group's champion is not a KCA member.
            </p>
            <div className="space-y-3">
              {audit.kca_by_group.map((g) => <KcaGroup key={g.ag_id} g={g} />)}
            </div>
          </div>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">Kalathilakam & Kalaprathibha (§5.5 / §5.6)</h3>
            <div className="space-y-3">
              <IndivTable block={audit.kalathilakam} title="Kalathilakam (top Girl)"
                subtitle="Needs ≥1 first, ≥1 A grade, prizes in ≥3 categories, and ≥1 A/B grade in a team event. *Points = best 6 results per category." />
              <IndivTable block={audit.kalaprathibha} title="Kalaprathibha (top Boy)"
                subtitle="Needs ≥1 first, ≥1 A grade, prizes in ≥3 categories, and ≥1 A/B grade in a team event. *Points = best 6 results per category." />
            </div>
          </div>

          <div>
            <h3 className="mb-2 font-semibold text-navy-900">Special Ratna Awards (§5.7)</h3>
            <p className="mb-2 text-xs text-slate-500">
              Highest points in the category across all age groups, with ≥1 first prize and ≥1 A grade in that category,
              and team participation.
            </p>
            <div className="space-y-3">
              {audit.ratna.map((r) => <RatnaTable key={r.key} r={r} />)}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
