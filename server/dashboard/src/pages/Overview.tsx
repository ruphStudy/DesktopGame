import { useEffect, useState } from "react";
import { api, type RoundSnapshot, type Totals, type User } from "../api";
import { BarChart, Donut } from "../components/charts";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Card, PointsNote, StatCard, useApi } from "../components/ui";
import { addDays, pct, pts } from "../format";
import { useLive } from "../live";
import { useOperators } from "../admin";
import type { MachineCumulative } from "../api";

interface OverviewData {
  accountDay: string;
  accountingTimeZone: string;
  machines: { total: number; online: number; offline: number; active: number; pending: number; disabled: number };
  activePlayers: number;
  round: RoundSnapshot | null;
  serverTime: number;
  today: Totals & { rounds: number };
  cumulative: Totals;
}

const PHASE: Record<string, string> = { OPEN: "Bidding open", LOCKED: "Bidding closed", RESOLVING: "Resolving", SPINNING: "Spinning", SETTLED: "Settled" };

export function RoundCard({ round, serverTime }: { round: RoundSnapshot | null; serverTime: number }) {
  const [offset] = useState(() => serverTime - Date.now());
  const [now, setNow] = useState(Date.now() + offset);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now() + offset), 500);
    return () => window.clearInterval(t);
  }, [offset]);
  if (!round) return <StatCard label="Shared round" value="—" sub="No round yet" tone="muted" />;
  const left = Math.max(0, Math.ceil((round.locksAt - now) / 1000));
  const mm = String(Math.floor(left / 60)).padStart(2, "0");
  const ss = String(left % 60).padStart(2, "0");
  return (
    <StatCard
      label={`Shared round #${round.roundNumber}`}
      value={round.phase === "OPEN" ? `${mm}:${ss}` : PHASE[round.phase] ?? round.phase}
      sub={round.phase === "OPEN" ? "until bidding closes" : round.winningNumber !== null ? `Winning number ${round.winningNumber}` : `Rules v${round.ruleVersion}`}
      tone={round.phase === "OPEN" ? "good" : "muted"}
    />
  );
}

function TotalsRow({ title, t }: { title: string; t: Totals }) {
  return (
    <div className="stats">
      <StatCard label={`${title} bid points`} value={pts(t.bet)} />
      <StatCard label={`${title} awarded points`} value={pts(t.won)} />
      <StatCard label={`${title} retained points`} value={pts(t.retained)} tone={t.retained < 0 ? "bad" : undefined} />
      <StatCard label={`${title} payout`} value={pct(t.payoutPct)} />
      <StatCard label={`${title} retention`} value={pct(t.retentionPct)} tone={t.retentionPct !== null && t.retentionPct < 0 ? "bad" : undefined} />
    </div>
  );
}

export default function Overview({ user }: { user: User }) {
  const q = useApi(() => api<OverviewData>("GET", "/dashboard/overview"));
  const [round, setRound] = useState<{ r: RoundSnapshot | null; t: number } | null>(null);
  useLive({ status: () => void q.reload(), round: (r, t) => setRound({ r, t }) }, [q.reload]);
  const isAdmin = user.role === "ADMIN";
  const ops = useOperators(isAdmin);
  const byOp = useApi(async () => (isAdmin ? (await api<{ machines: MachineCumulative[] }>("GET", "/reports/machines")).machines : []), [isAdmin]);
  const opBars = (ops.data ?? []).map((o) => {
    const ms = (byOp.data ?? []).filter((m) => m.operatorId === o.id);
    return { label: o.name, bid: ms.reduce((s, m) => s + m.cumulative.bet, 0), awarded: ms.reduce((s, m) => s + m.cumulative.won, 0) };
  });
  const days = useApi(async () => {
    const o = q.data;
    if (!o) return null;
    return api("GET", `/reports/periods?bucket=day&from=${addDays(o.accountDay, -13)}&to=${o.accountDay}`);
  }, [q.data?.accountDay]);

  return (
    <>
      <PageHeader title={user.role === "ADMIN" ? "Network overview" : "Overview"} sub={user.role === "OPERATOR" ? "Your assigned machines" : "All operators and machines"} />
      <AsyncBlock q={q}>
        {(o) => (
          <>
            <div className="stats">
              <StatCard label="Assigned machines" value={o.machines.total} sub={`${o.machines.active} active · ${o.machines.pending} pending · ${o.machines.disabled} disabled`} />
              <StatCard label="Online" value={o.machines.online} tone={o.machines.online > 0 ? "good" : "muted"} />
              <StatCard label="Offline" value={o.machines.offline} tone={o.machines.offline > 0 ? "warn" : "muted"} />
              <StatCard label="Active players" value={o.activePlayers} />
              <RoundCard round={round?.r ?? o.round} serverTime={round?.t ?? o.serverTime} />
            </div>
            <Card title={`Today (${o.accountDay}, ${o.accountingTimeZone})`}>
              <TotalsRow title="Today" t={o.today} />
            </Card>
            <Card title="Cumulative (since each machine started; carried forward)">
              <TotalsRow title="Total" t={o.cumulative} />
            </Card>
            <div className="grid2">
              <Card title="Today: awarded vs retained">
                <Donut awarded={o.today.won} retained={o.today.retained} />
              </Card>
              <Card title="Last 14 days">
                <AsyncBlock q={days}>
                  {(d: any) => <BarChart data={d.periods.map((p: any) => ({ label: p.start.slice(5), bid: p.period.bet, awarded: p.period.won }))} />}
                </AsyncBlock>
              </Card>
            </div>
            {isAdmin && (
              <Card title="Network by operator (cumulative)">
                <BarChart data={opBars} />
                <div className="table-wrap">
                  <table className="table table--compact">
                    <thead>
                      <tr>
                        <th>Operator</th>
                        <th className="num">Machines</th>
                        <th className="num">Online</th>
                        <th className="num">Players</th>
                        <th className="num">Bid points</th>
                        <th className="num">Awarded</th>
                        <th className="num">Payout</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(ops.data ?? []).map((o, i) => (
                        <tr key={o.id}>
                          <th>{o.name}</th>
                          <td className="num">{o.machines}</td>
                          <td className="num">{o.online}</td>
                          <td className="num">{o.players}</td>
                          <td className="num">{pts(opBars[i].bid)}</td>
                          <td className="num">{pts(opBars[i].awarded)}</td>
                          <td className="num">{pct(opBars[i].bid > 0 ? (opBars[i].awarded / opBars[i].bid) * 100 : null)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}
            <PointsNote />
          </>
        )}
      </AsyncBlock>
    </>
  );
}
