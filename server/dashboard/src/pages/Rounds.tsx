import { useState } from "react";
import { api, errorText } from "../api";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Button, Card, Modal, useApi } from "../components/ui";
import { machineIdDisplay, pct, pts } from "../format";

interface RoundRow {
  id: string;
  round_number: number;
  phase: string;
  settled_at: string | null;
  winning_number: number | null;
  config_version: number;
  rule_version: number;
  engine_id: string | null;
  total_bet: number | null;
  total_payout: number | null;
  winning_bids: number | null;
  infeasible: boolean | null;
  machines: number;
}

export default function Rounds() {
  const [pages, setPages] = useState<RoundRow[][]>([]);
  const first = useApi(async () => (await api<{ rounds: RoundRow[] }>("GET", "/rounds?limit=50")).rounds);
  const [open, setOpen] = useState<string | null>(null);
  const all = [...(first.data ?? []), ...pages.flat()];
  const more = async () => {
    const last = all[all.length - 1];
    if (!last) return;
    const r = await api<{ rounds: RoundRow[] }>("GET", `/rounds?limit=50&before=${last.round_number}`);
    setPages([...pages, r.rounds]);
  };

  return (
    <>
      <PageHeader title="Round history" sub="Every shared round with its result, totals and verification. Results cannot be changed." actions={<Button variant="ghost" onClick={() => { setPages([]); void first.reload(); }}>Refresh</Button>} />
      <Card>
        <AsyncBlock q={first} empty={(d) => d.length === 0}>
          {() => (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Round</th>
                      <th>Phase</th>
                      <th>Settled</th>
                      <th className="num">Winning no.</th>
                      <th className="num">Machines</th>
                      <th className="num">Bid</th>
                      <th className="num">Awarded</th>
                      <th className="num">Round payout</th>
                      <th>Mode</th>
                      <th>Versions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {all.map((r) => (
                      <tr key={r.id} className="clickable" onClick={() => setOpen(r.id)}>
                        <td>#{r.round_number}</td>
                        <td>
                          <Badge tone={r.phase === "SETTLED" ? "good" : "info"}>{r.phase}</Badge>
                        </td>
                        <td>{r.settled_at ? new Date(r.settled_at).toLocaleString() : "—"}</td>
                        <td className="num">{r.winning_number ?? "—"}</td>
                        <td className="num">{r.machines}</td>
                        <td className="num">{pts(r.total_bet)}</td>
                        <td className="num">{pts(r.total_payout)}</td>
                        <td className="num">{r.total_bet ? pct(((r.total_payout ?? 0) / r.total_bet) * 100) : "—"}</td>
                        <td>{r.engine_id === "TARGET_BALANCED_V1" ? "Strategy" : r.engine_id ? "Random" : "—"}</td>
                        <td className="muted">
                          s{r.config_version} · r{r.rule_version}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="modal__row">
                <Button variant="ghost" onClick={() => void more()}>
                  Load older rounds
                </Button>
              </div>
            </>
          )}
        </AsyncBlock>
      </Card>
      {open && <RoundDetail id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function RoundDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApi(() => api<{ round: any; machines: any[] }>("GET", `/rounds/${id}`), [id]);
  const [verify, setVerify] = useState<string | null>(null);
  const runVerify = async () => {
    try {
      const v = await api<any>("GET", `/rounds/${id}/verification`);
      setVerify(
        `Commitment matches revealed seed: ${v.verification.commitmentOk ? "yes" : "no"} · independently recomputed number: ${v.verification.recomputedNumber} (${v.verification.numberOk ? "matches" : "MISMATCH"})`,
      );
    } catch (e) {
      setVerify(errorText(e));
    }
  };
  return (
    <Modal title="Round detail" onClose={onClose}>
      <AsyncBlock q={q}>
        {({ round: r, machines }) => (
          <>
            <p>
              <strong>Round #{r.round_number}</strong> · {r.phase} · winning number <strong>{r.winning_number ?? "—"}</strong> · {r.engine_id ?? "—"} v{r.engine_version ?? "—"} · settings v{r.config_version} · rules v{r.rule_version}
            </p>
            <p className="muted small mono">Commitment {r.seed_commitment ?? "—"}</p>
            {r.per_number_bets && (
              <table className="table table--compact">
                <thead>
                  <tr>
                    <th>Number</th>
                    {Array.from({ length: 10 }, (_, i) => (
                      <th key={i} className="num">
                        {i + 1}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th>Bid points</th>
                    {Array.from({ length: 10 }, (_, i) => (
                      <td key={i} className="num">
                        {pts(r.per_number_bets[String(i + 1)])}
                      </td>
                    ))}
                  </tr>
                  {r.candidate_costs?.[0]?.cost !== undefined && r.candidate_costs[0].cost !== null && (
                    <tr>
                      <th>Published cost</th>
                      {r.candidate_costs.map((c: any) => (
                        <td key={c.number} className={`num ${c.number === r.winning_number ? "row-strong" : ""}`}>
                          {Number(c.cost).toFixed(2)}
                        </td>
                      ))}
                    </tr>
                  )}
                </tbody>
              </table>
            )}
            {r.tie_set && <p className="muted">Equal-lowest-cost numbers (seeded draw): {r.tie_set.join(", ")}</p>}
            {r.infeasible && <p className="state state--info">No single number kept every machine in its target range this round (recorded, not overridden).</p>}
            {Array.isArray(r.diagnostics) && r.diagnostics.length > 0 && (
              <p className="muted small">Diagnostics: {[...new Set(r.diagnostics.map((d: any) => d.code))].join(", ")}</p>
            )}
            <h4>Machines</h4>
            {machines.length === 0 ? (
              <p className="muted">No bids this round.</p>
            ) : (
              <table className="table table--compact">
                <thead>
                  <tr>
                    <th>Machine</th>
                    <th className="num">Bid</th>
                    <th className="num">Awarded</th>
                    <th className="num">Cumulative payout after</th>
                  </tr>
                </thead>
                <tbody>
                  {machines.map((m) => (
                    <tr key={m.machine_code}>
                      <td>
                        {m.name} <span className="muted mono">{machineIdDisplay(m.machine_code)}</span>
                      </td>
                      <td className="num">{pts(m.bet)}</td>
                      <td className="num">{pts(m.won)}</td>
                      <td className="num">{pct(m.cum_bet_after > 0 ? (m.cum_won_after / m.cum_bet_after) * 100 : null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {r.phase === "SETTLED" && (
              <div className="modal__row">
                <Button variant="ghost" onClick={() => void runVerify()}>
                  Verify result
                </Button>
              </div>
            )}
            {verify && <div className="state state--info">{verify}</div>}
          </>
        )}
      </AsyncBlock>
    </Modal>
  );
}
