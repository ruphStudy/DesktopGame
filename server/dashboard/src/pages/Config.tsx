import { useEffect, useState } from "react";
import { api, errorText } from "../api";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Button, Card, Field, Modal, useApi } from "../components/ui";

interface Cfg {
  resultEngine: string;
  multiplier: number;
  numbers: { min: number; max: number };
  targetPayoutPct: number;
  preferredBand: { min: number; max: number };
  acceptableBand: { min: number; max: number };
  warmup: { rounds: number; minBetVolume: number; weight: number };
  timing: { roundSeconds: number; lockMs: number; spinDurationMs: { min: number; max: number }; revealHoldMs: number };
  limits: { minBet: number; maxBetPerNumber: number; maxBetPerRound: number };
}
interface ConfigData {
  active: { version: number; ruleVersion: number; config: Cfg };
  versions: { version: number; is_active: boolean; note: string | null; created_at: string; created_by: string | null; config: Cfg }[];
  rules: { version: number; config_version: number; title: string; body: string; is_active: boolean; published_at: string; published_by: string | null }[];
  liveRound: { roundNumber: number; configVersion: number; phase: string } | null;
}

type Flat = Record<string, string>;
const FIELDS: { key: string; label: string; hint?: string }[] = [
  { key: "targetPayoutPct", label: "Target payout %" },
  { key: "preferredBand.min", label: "Preferred range min %" },
  { key: "preferredBand.max", label: "Preferred range max %" },
  { key: "acceptableBand.min", label: "Acceptable range min %" },
  { key: "acceptableBand.max", label: "Acceptable range max %" },
  { key: "warmup.rounds", label: "Warm-up rounds with bids" },
  { key: "warmup.minBetVolume", label: "Warm-up bid points" },
  { key: "warmup.weight", label: "Warm-up weight (0–1)" },
  { key: "timing.roundSeconds", label: "Bidding time (seconds)" },
  { key: "timing.lockMs", label: "Lock before spin (ms)" },
  { key: "timing.spinDurationMs.min", label: "Spin min (ms)" },
  { key: "timing.spinDurationMs.max", label: "Spin max (ms)" },
  { key: "timing.revealHoldMs", label: "Result hold (ms)" },
  { key: "limits.minBet", label: "Minimum bid" },
  { key: "limits.maxBetPerNumber", label: "Max per number (per player)" },
  { key: "limits.maxBetPerRound", label: "Max per round (per player)" },
];

const get = (o: any, path: string) => path.split(".").reduce((v, k) => v?.[k], o);
function setPath(o: any, path: string, value: unknown) {
  const keys = path.split(".");
  let cur = o;
  keys.slice(0, -1).forEach((k) => (cur = cur[k] ??= {}));
  cur[keys[keys.length - 1]] = value;
}

export default function Config() {
  const q = useApi(() => api<ConfigData>("GET", "/config"));
  const [form, setForm] = useState<Flat>({});
  const [engine, setEngine] = useState("");
  const [note, setNote] = useState("");
  const [review, setReview] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [viewRules, setViewRules] = useState<ConfigData["rules"][number] | null>(null);

  const reset = (c: Cfg) => {
    setForm(Object.fromEntries(FIELDS.map((f) => [f.key, String(get(c, f.key))])));
    setEngine(c.resultEngine);
  };
  useEffect(() => {
    if (q.data) reset(q.data.active.config);
  }, [q.data]);

  const changes = () => {
    const c = q.data!.active.config;
    const full: any = JSON.parse(JSON.stringify(c));
    const groups = new Set<string>();
    const diff: { label: string; from: string; to: string }[] = [];
    for (const f of FIELDS) {
      if (form[f.key] !== String(get(c, f.key))) {
        setPath(full, f.key, Number(form[f.key]));
        groups.add(f.key.split(".")[0]);
        diff.push({ label: f.label, from: String(get(c, f.key)), to: form[f.key] });
      }
    }
    // Send each changed top-level group whole; the server validates the merged result.
    const out: any = Object.fromEntries([...groups].map((g) => [g, full[g]]));
    if (engine !== c.resultEngine) {
      out.resultEngine = engine;
      diff.push({ label: "Result mode", from: c.resultEngine, to: engine });
    }
    return { out, diff };
  };

  const publish = async () => {
    try {
      const r = await api<{ version: number; ruleVersion: number }>("POST", "/config", { changes: changes().out, note: note || undefined });
      setMsg(`Published settings v${r.version} and rules v${r.ruleVersion}. They apply from the next round; the current round keeps its version.`);
      setReview(false);
      setNote("");
      void q.reload();
    } catch (e) {
      setMsg(errorText(e));
      setReview(false);
    }
  };

  return (
    <>
      <PageHeader title="Configuration & rules" sub="Versioned settings. Publishing creates a new version and regenerates the published rules; changes apply to future rounds only." />
      {msg && <div className="state state--info">{msg}</div>}
      <AsyncBlock q={q}>
        {(d) => {
          const { diff } = changes();
          return (
            <>
              <Card
                title={
                  <>
                    Active: settings v{d.active.version} · rules v{d.active.ruleVersion}
                  </>
                }
                actions={d.liveRound && <span className="muted">Current round #{d.liveRound.roundNumber} uses v{d.liveRound.configVersion}</span>}
              >
                <p className="muted">
                  Fixed by the published game: numbers {d.active.config.numbers.min}–{d.active.config.numbers.max}, winning bid credited {d.active.config.multiplier}×. These cannot be changed here.
                </p>
                <div className="form-grid">
                  <Field label="Result mode" hint="Strategy mode is disclosed to players as not random">
                    <select value={engine} onChange={(e) => setEngine(e.target.value)}>
                      <option value="TARGET_BALANCED_V1">Strategy game (bid-dependent, disclosed)</option>
                      <option value="UNIFORM_RANDOM_V1">Random draw (1 in 10)</option>
                    </select>
                  </Field>
                  {FIELDS.map((f) => (
                    <Field key={f.key} label={f.label}>
                      <input inputMode="decimal" value={form[f.key] ?? ""} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                    </Field>
                  ))}
                </div>
                <div className="modal__row">
                  <Button disabled={diff.length === 0} onClick={() => setReview(true)}>
                    Review changes ({diff.length})
                  </Button>
                  <Button variant="ghost" disabled={diff.length === 0} onClick={() => reset(d.active.config)}>
                    Discard
                  </Button>
                </div>
              </Card>

              <div className="grid2 grid2--even">
                <Card title="Settings versions">
                  <div className="table-wrap">
                    <table className="table table--compact">
                      <thead>
                        <tr>
                          <th>Version</th>
                          <th>Mode</th>
                          <th>Published</th>
                          <th>By</th>
                          <th>Note</th>
                        </tr>
                      </thead>
                      <tbody>
                        {d.versions.map((v) => (
                          <tr key={v.version}>
                            <td>
                              v{v.version} {v.is_active && <Badge tone="good">active</Badge>}
                            </td>
                            <td>{v.config.resultEngine ?? "UNIFORM_RANDOM_V1"}</td>
                            <td>{new Date(v.created_at).toLocaleString()}</td>
                            <td>{v.created_by ?? "system"}</td>
                            <td>{v.note ?? ""}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
                <Card title="Published rules versions">
                  <div className="table-wrap">
                    <table className="table table--compact">
                      <thead>
                        <tr>
                          <th>Rules</th>
                          <th>Settings</th>
                          <th>Published</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {d.rules.map((r) => (
                          <tr key={r.version}>
                            <td>
                              v{r.version} {r.is_active && <Badge tone="good">active</Badge>}
                            </td>
                            <td>v{r.config_version}</td>
                            <td>{new Date(r.published_at).toLocaleString()}</td>
                            <td>
                              <Button size="sm" variant="ghost" onClick={() => setViewRules(r)}>
                                View
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="note">Rules text is generated from each settings version so it always matches the active mode and values.</p>
                </Card>
              </div>

              {review && (
                <Modal
                  title="Publish new settings version"
                  onClose={() => setReview(false)}
                  footer={
                    <>
                      <Button variant="ghost" onClick={() => setReview(false)}>
                        Cancel
                      </Button>
                      <Button onClick={() => void publish()}>Publish (applies from next round)</Button>
                    </>
                  }
                >
                  <table className="table table--compact">
                    <thead>
                      <tr>
                        <th>Setting</th>
                        <th>Current</th>
                        <th>New</th>
                      </tr>
                    </thead>
                    <tbody>
                      {diff.map((x) => (
                        <tr key={x.label}>
                          <td>{x.label}</td>
                          <td>{x.from}</td>
                          <td>
                            <strong>{x.to}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Field label="Note (recorded in history and audit log)">
                    <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
                  </Field>
                  <p className="note">The server validates all values (9× and 1–10 are fixed). New published rules are generated and shown to players before they can bid.</p>
                </Modal>
              )}
              {viewRules && (
                <Modal title={`Rules v${viewRules.version}: ${viewRules.title}`} onClose={() => setViewRules(null)}>
                  <pre className="rules">{viewRules.body}</pre>
                </Modal>
              )}
            </>
          );
        }}
      </AsyncBlock>
    </>
  );
}
