import { useState } from "react";
import { api, type Machine, type MachineCumulative, type Totals, type User } from "../api";
import { BarChart, Donut, TrendChart } from "../components/charts";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Button, Card, Field, PointsNote, StatCard, TOTALS_HEAD, TotalsCells, useApi } from "../components/ui";
import { addDays, downloadCsv, pct, pts } from "../format";
import { OperatorSelect, useOperators } from "../admin";

type Mode = "today" | "daily" | "weekly" | "monthly" | "custom" | "cumulative";
type Bucket = "day" | "week" | "month";

interface PeriodReport {
  bucket: Bucket;
  from: string;
  to: string;
  machines: { machineId: string; name: string; machineCode: string; opening: Totals; period: Totals & { rounds: number }; closing: Totals }[];
  combined: { opening: Totals; period: Totals & { rounds: number }; closing: Totals };
  periods: { start: string; end: string; opening: Totals; period: Totals & { rounds: number }; closing: Totals }[];
}

const MODES: { id: Mode; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "custom", label: "Custom range" },
  { id: "cumulative", label: "Cumulative" },
];

function rangeFor(mode: Mode, today: string): { bucket: Bucket; from: string; to: string } {
  switch (mode) {
    case "today":
      return { bucket: "day", from: today, to: today };
    case "weekly":
      return { bucket: "week", from: addDays(today, -7 * 11), to: today };
    case "monthly":
      return { bucket: "month", from: `${String(Number(today.slice(0, 4)) - 1)}-${today.slice(5, 7)}-01`, to: today };
    default:
      return { bucket: "day", from: addDays(today, -29), to: today };
  }
}

const totalsCsv = (t: Totals) => [t.bet, t.won, t.retained, t.payoutPct === null ? null : t.payoutPct.toFixed(2), t.retentionPct === null ? null : t.retentionPct.toFixed(2)];
const TOTALS_CSV = ["bid_points", "awarded_points", "retained_points", "payout_pct", "retention_pct"];

export default function Reports({ user }: { user: User }) {
  const overview = useApi(() => api<{ accountDay: string; accountingTimeZone: string }>("GET", "/dashboard/overview"));
  const machines = useApi(() => api<{ machines: Machine[] }>("GET", "/machines"));
  const today = overview.data?.accountDay ?? new Date().toISOString().slice(0, 10);
  const [mode, setMode] = useState<Mode>("daily");
  const [machineId, setMachineId] = useState("");
  const isAdmin = user.role === "ADMIN";
  const ops = useOperators(isAdmin);
  const [operatorId, setOperatorId] = useState("");
  const opQ = operatorId ? `&operatorId=${operatorId}` : "";
  const [custom, setCustom] = useState<{ bucket: Bucket; from: string; to: string } | null>(null);

  const range = mode === "custom" ? custom ?? rangeFor("daily", today) : rangeFor(mode, today);
  const report = useApi(
    async () =>
      mode === "cumulative" || !overview.data
        ? null
        : api<PeriodReport>("GET", `/reports/periods?bucket=${range.bucket}&from=${range.from}&to=${range.to}${machineId ? `&machineId=${machineId}` : ""}${opQ}`),
    [mode, range.bucket, range.from, range.to, machineId, operatorId, overview.data],
  );
  const cumulative = useApi(async () => (mode === "cumulative" ? api<{ machines: MachineCumulative[]; network: any }>("GET", `/reports/machines${operatorId ? `?operatorId=${operatorId}` : ""}`) : null), [mode, operatorId]);

  const scopeLabel = machineId
    ? machines.data?.machines.find((m) => m.id === machineId)?.name ?? "Machine"
    : user.role === "OPERATOR"
      ? "All my machines"
      : operatorId
        ? ops.data?.find((o) => o.id === operatorId)?.name ?? "Operator"
        : "Network (all operators)";
  const machineOptions = (machines.data?.machines ?? []).filter((m) => !operatorId || m.operatorId === operatorId);

  return (
    <>
      <PageHeader title="Reports" sub={`${scopeLabel} · accounting day ${overview.data?.accountingTimeZone ?? ""}`} />
      <Card>
        <div className="filters">
          <div className="seg" role="tablist">
            {MODES.map((m) => (
              <button key={m.id} role="tab" aria-selected={mode === m.id} className={`seg__btn ${mode === m.id ? "seg__btn--on" : ""}`} onClick={() => setMode(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
          {isAdmin && (
            <Field label="Operator">
              <OperatorSelect operators={ops.data ?? []} value={operatorId} onChange={(v) => { setOperatorId(v); setMachineId(""); }} allLabel="Network (all operators)" />
            </Field>
          )}
          {mode !== "cumulative" && (
            <Field label="Machine">
              <select value={machineId} onChange={(e) => setMachineId(e.target.value)}>
                <option value="">{user.role === "OPERATOR" ? "All my machines" : "All machines"}</option>
                {machineOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {mode === "custom" && (
            <>
              <Field label="From">
                <input type="date" value={range.from} max={range.to} onChange={(e) => setCustom({ ...range, from: e.target.value })} />
              </Field>
              <Field label="To">
                <input type="date" value={range.to} min={range.from} onChange={(e) => setCustom({ ...range, to: e.target.value })} />
              </Field>
              <Field label="Group by">
                <select value={range.bucket} onChange={(e) => setCustom({ ...range, bucket: e.target.value as Bucket })}>
                  <option value="day">Day</option>
                  <option value="week">Week</option>
                  <option value="month">Month</option>
                </select>
              </Field>
            </>
          )}
        </div>
      </Card>

      {mode === "cumulative" ? (
        <CumulativeView q={cumulative} />
      ) : (
        <AsyncBlock q={report}>
          {(r) => (r ? <PeriodView r={r} scopeLabel={scopeLabel} /> : null)}
        </AsyncBlock>
      )}
      <PointsNote />
    </>
  );
}

function PeriodView({ r, scopeLabel }: { r: PeriodReport; scopeLabel: string }) {
  const c = r.combined;
  const exportPeriods = () =>
    downloadCsv(
      `report-${r.bucket}-${r.from}-to-${r.to}.csv`,
      ["period_start", "period_end", ...TOTALS_CSV.map((h) => `opening_${h}`), ...TOTALS_CSV.map((h) => `period_${h}`), "rounds_with_bids", ...TOTALS_CSV.map((h) => `closing_${h}`)],
      r.periods.map((p) => [p.start, p.end, ...totalsCsv(p.opening), ...totalsCsv(p.period), p.period.rounds, ...totalsCsv(p.closing)]),
    );
  const exportMachines = () =>
    downloadCsv(
      `machines-${r.from}-to-${r.to}.csv`,
      ["machine", "machine_id", ...TOTALS_CSV.map((h) => `opening_${h}`), ...TOTALS_CSV.map((h) => `period_${h}`), "rounds_with_bids", ...TOTALS_CSV.map((h) => `closing_${h}`)],
      r.machines.map((m) => [m.name, m.machineCode, ...totalsCsv(m.opening), ...totalsCsv(m.period), m.period.rounds, ...totalsCsv(m.closing)]),
    );
  const label = (s: string) => (r.bucket === "month" ? s.slice(0, 7) : s.slice(5));

  return (
    <>
      <div className="stats">
        <StatCard label="Period bid points" value={pts(c.period.bet)} sub={`${r.from} → ${r.to}`} />
        <StatCard label="Period awarded points" value={pts(c.period.won)} />
        <StatCard label="Period retained points" value={pts(c.period.retained)} tone={c.period.retained < 0 ? "bad" : undefined} />
        <StatCard label="Period payout / retention" value={pct(c.period.payoutPct)} sub={`retention ${pct(c.period.retentionPct)}`} tone={c.period.retentionPct !== null && c.period.retentionPct < 0 ? "bad" : undefined} />
        <StatCard label="Closing cumulative payout" value={pct(c.closing.payoutPct)} sub={`opening ${pct(c.opening.payoutPct)}`} />
      </div>

      <Card title="Opening → period → closing (carry-forward)">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th />
                {TOTALS_HEAD.map((h) => (
                  <th key={h} className="num">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th>Opening cumulative ({r.from})</th>
                <TotalsCells t={c.opening} />
              </tr>
              <tr>
                <th>Period ({c.period.rounds} rounds with bids)</th>
                <TotalsCells t={c.period} />
              </tr>
              <tr className="row-strong">
                <th>Closing cumulative ({r.to})</th>
                <TotalsCells t={c.closing} />
              </tr>
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid2">
        <Card title="Awarded vs retained (period)">
          <Donut awarded={c.period.won} retained={c.period.retained} />
        </Card>
        <Card title={`Cumulative payout % by ${r.bucket}`}>
          <TrendChart points={r.periods.map((p) => ({ label: label(p.start), value: p.closing.payoutPct }))} />
        </Card>
      </div>

      <Card title={`Bid and awarded points by ${r.bucket}`}>
        <BarChart data={r.periods.map((p) => ({ label: label(p.start), bid: p.period.bet, awarded: p.period.won }))} />
      </Card>

      {r.machines.length > 1 && (
        <Card title="By machine (period)">
          <BarChart data={r.machines.map((m) => ({ label: m.name, bid: m.period.bet, awarded: m.period.won }))} />
        </Card>
      )}

      <Card title={`${scopeLabel}: ${r.bucket}ly detail`} actions={<Button size="sm" variant="ghost" onClick={exportPeriods}>Export CSV</Button>}>
        <PeriodTable rows={r.periods.map((p) => ({ key: p.start, label: p.start === p.end ? p.start : `${p.start} → ${p.end}`, ...p }))} />
      </Card>

      <Card title="Machine-wise" actions={<Button size="sm" variant="ghost" onClick={exportMachines}>Export CSV</Button>}>
        <PeriodTable rows={r.machines.map((m) => ({ key: m.machineId, label: m.name, opening: m.opening, period: m.period, closing: m.closing }))} />
      </Card>
    </>
  );
}

function PeriodTable({ rows }: { rows: { key: string; label: string; opening: Totals; period: Totals & { rounds: number }; closing: Totals }[] }) {
  return (
    <div className="table-wrap">
      <table className="table table--compact">
        <thead>
          <tr>
            <th rowSpan={2} />
            <th colSpan={2} className="grp">
              Opening cumulative
            </th>
            <th colSpan={5} className="grp">
              Period
            </th>
            <th colSpan={3} className="grp">
              Closing cumulative
            </th>
          </tr>
          <tr>
            <th className="num">Bid</th>
            <th className="num">Awarded</th>
            <th className="num">Bid</th>
            <th className="num">Awarded</th>
            <th className="num">Retained</th>
            <th className="num">Payout</th>
            <th className="num">Retention</th>
            <th className="num">Bid</th>
            <th className="num">Awarded</th>
            <th className="num">Payout</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th>{r.label}</th>
              <td className="num">{pts(r.opening.bet)}</td>
              <td className="num">{pts(r.opening.won)}</td>
              <TotalsCells t={r.period} />
              <td className="num">{pts(r.closing.bet)}</td>
              <td className="num">{pts(r.closing.won)}</td>
              <td className="num">{pct(r.closing.payoutPct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CumulativeView({ q }: { q: { data: { machines: MachineCumulative[]; network: any } | null; error: string | null; loading: boolean; reload: () => void } }) {
  return (
    <AsyncBlock q={q}>
      {(d) => {
        if (!d) return null;
        const n = d.network;
        const exportCsv = () =>
          downloadCsv(
            "cumulative.csv",
            ["machine", ...TOTALS_CSV, "band", "rounds_with_bids", "warmup_active"],
            d.machines.map((m) => [m.name, ...totalsCsv(m.cumulative), m.band, m.roundsWithBets, m.warmup.active ? "yes" : "no"]),
          );
        return (
          <>
            <div className="stats">
              <StatCard label="Cumulative bid points" value={pts(n.weighted.bet)} />
              <StatCard label="Cumulative awarded points" value={pts(n.weighted.won)} />
              <StatCard label="Cumulative retained" value={pts(n.weighted.retained)} tone={n.weighted.retained < 0 ? "bad" : undefined} />
              <StatCard label="Weighted payout" value={pct(n.weighted.payoutPct)} sub={`retention ${pct(n.weighted.retentionPct)}`} />
              <StatCard label="Average machine payout" value={pct(n.meanMachinePayoutPct)} sub={`${n.inWarmup} in warm-up`} />
            </div>
            <div className="grid2">
              <Card title="Awarded vs retained (cumulative)">
                <Donut awarded={n.weighted.won} retained={n.weighted.retained} />
              </Card>
              <Card title="By machine (cumulative)">
                <BarChart data={d.machines.map((m) => ({ label: m.name, bid: m.cumulative.bet, awarded: m.cumulative.won }))} />
              </Card>
            </div>
            <Card title="Machine-wise cumulative" actions={<Button size="sm" variant="ghost" onClick={exportCsv}>Export CSV</Button>}>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Machine</th>
                      {TOTALS_HEAD.map((h) => (
                        <th key={h} className="num">
                          {h}
                        </th>
                      ))}
                      <th>Reference range</th>
                      <th>Warm-up</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.machines.map((m) => (
                      <tr key={m.machineId}>
                        <th>{m.name}</th>
                        <TotalsCells t={m.cumulative} />
                        <td>{m.band.replace("_", " ").toLowerCase()}</td>
                        <td>{m.warmup.active ? `${Math.round(m.warmup.progress * 100)}%` : "complete"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="note">Reference range: 65–75% preferred, 60–80% acceptable. These are long-run goals, not guarantees.</p>
            </Card>
          </>
        );
      }}
    </AsyncBlock>
  );
}
