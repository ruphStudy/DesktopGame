import { useState } from "react";
import { api, errorText, type Machine, type MachineCumulative, type User } from "../api";
import { TrendChart } from "../components/charts";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Button, Card, Empty, Field, Modal, Progress, Retained, StatCard, useApi } from "../components/ui";
import { ago, machineIdDisplay, pct, pts } from "../format";
import { useLive } from "../live";
import { OperatorSelect, useOperators, type OperatorRow } from "../admin";

const STATUS_TONE = { ACTIVE: "good", PENDING: "warn", DISABLED: "bad" } as const;

function useMachines() {
  const q = useApi(async () => {
    const [m, r] = await Promise.all([
      api<{ machines: Machine[] }>("GET", "/machines"),
      api<{ machines: MachineCumulative[] }>("GET", "/reports/machines"),
    ]);
    const cum = new Map(r.machines.map((c) => [c.machineId, c]));
    return m.machines.map((x) => ({ ...x, cum: cum.get(x.id) ?? null }));
  });
  // Live connectivity without a reload.
  useLive({
    status: (e) =>
      q.setData((rows) => rows?.map((r) => (r.id === e.machineId ? { ...r, isOnline: e.online, lastSeenAt: new Date(e.lastSeenAt).toISOString() } : r)) ?? rows),
  });
  return q;
}

function Connectivity({ online, lastSeenAt }: { online: boolean; lastSeenAt: string | null }) {
  return (
    <span className="conn">
      <i className={`dot ${online ? "dot--on" : ""}`} /> {online ? "Online" : `Offline · ${ago(lastSeenAt)}`}
    </span>
  );
}

function WarmupCell({ cum }: { cum: MachineCumulative | null }) {
  if (!cum) return <span className="muted">—</span>;
  const w = cum.warmup;
  if (!w.active) return <Badge tone="good">Complete</Badge>;
  return (
    <div className="warm">
      <Progress value={w.progress} label={`${Math.round(w.progress * 100)}%`} />
      <span className="muted small">
        {w.roundsDone}/{w.roundsRequired} rounds · {pts(w.volumeDone)}/{pts(w.volumeRequired)} pts
      </span>
    </div>
  );
}

export default function Machines({ user, machineId }: { user: User; machineId: string | null }) {
  const q = useMachines();
  const isAdmin = user.role === "ADMIN";
  const ops = useOperators(isAdmin);
  const [registering, setRegistering] = useState(false);
  const opName = (id: string) => ops.data?.find((o) => o.id === id)?.name ?? "—";
  if (machineId) {
    const row = q.data?.find((m) => m.id === machineId);
    return <MachineDetail user={user} machine={row ?? null} loading={q.loading} error={q.error} onChanged={q.reload} operators={ops.data ?? []} />;
  }
  return (
    <>
      <PageHeader title="Machines" sub={user.role === "OPERATOR" ? "Machines assigned to you" : "All machines"} actions={isAdmin && <Button onClick={() => setRegistering(true)}>Register machine</Button>} />
      {registering && <RegisterMachine operators={ops.data ?? []} onClose={() => setRegistering(false)} onDone={(id) => { setRegistering(false); void q.reload(); window.location.hash = `#/machines/${id}`; }} />}
      <Card>
        <AsyncBlock q={q} empty={(d) => d.length === 0}>
          {(rows) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    {isAdmin && <th>Operator</th>}
                    <th>Machine ID</th>
                    <th>Activation</th>
                    <th>Connectivity</th>
                    <th>Warm-up</th>
                    <th className="num">Cumulative bid</th>
                    <th className="num">Payout %</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => (
                    <tr key={m.id} className="clickable" onClick={() => (window.location.hash = `#/machines/${m.id}`)}>
                      <td>
                        <a href={`#/machines/${m.id}`}>{m.name}</a>
                      </td>
                      {isAdmin && <td>{opName(m.operatorId)}</td>}
                      <td className="mono">{machineIdDisplay(m.machineCode)}</td>
                      <td>
                        <Badge tone={STATUS_TONE[m.status]}>{m.status}</Badge>
                      </td>
                      <td>
                        <Connectivity online={m.isOnline} lastSeenAt={m.lastSeenAt} />
                      </td>
                      <td>
                        <WarmupCell cum={m.cum} />
                      </td>
                      <td className="num">{pts(m.cum?.cumulative.bet)}</td>
                      <td className="num">{pct(m.cum?.cumulative.payoutPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AsyncBlock>
      </Card>
    </>
  );
}

type Row = Machine & { cum: MachineCumulative | null };

function RegisterMachine({ operators, onClose, onDone }: { operators: OperatorRow[]; onClose: () => void; onDone: (id: string) => void }) {
  const [f, setF] = useState({ machineCode: "", name: "", operatorId: "" });
  const [err, setErr] = useState<string | null>(null);
  const code = f.machineCode.toUpperCase().replace(/[^A-F0-9]/g, "");
  const valid = code.length === 12 && f.name.trim() && f.operatorId;
  return (
    <Modal
      title="Register machine"
      onClose={onClose}
      footer={
        <Button
          disabled={!valid}
          onClick={async () => {
            try {
              const m = await api<Machine>("POST", "/machines", { machineCode: code, name: f.name.trim(), operatorId: f.operatorId });
              onDone(m.id);
            } catch (e) {
              setErr(errorText(e));
            }
          }}
        >
          Register
        </Button>
      }
    >
      <Field label="Machine ID" hint="Shown on the terminal's activation screen (XXXX-XXXX-XXXX)">
        <input value={f.machineCode} onChange={(e) => setF({ ...f, machineCode: e.target.value })} autoFocus />
      </Field>
      <Field label="Name">
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} />
      </Field>
      <Field label="Operator">
        <OperatorSelect operators={operators} value={f.operatorId} onChange={(v) => setF({ ...f, operatorId: v })} />
      </Field>
      {err && <div className="state state--error">{err}</div>}
    </Modal>
  );
}

function MachineDetail({ user, machine, loading, error, onChanged, operators }: { user: User; machine: Row | null; loading: boolean; error: string | null; onChanged: () => void; operators: OperatorRow[] }) {
  const [renaming, setRenaming] = useState(false);
  const [reassigning, setReassigning] = useState<string | null>(null);
  const [rebinding, setRebinding] = useState(false);
  const [name, setName] = useState("");
  const [code, setCode] = useState<{ activationCode: string; expiresAt: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const rounds = useApi(async () => (machine ? api<{ rounds: any[] }>("GET", `/machines/${machine.id}/rounds?limit=100`) : null), [machine?.id]);

  if (!machine) return loading ? <Card>Loading…</Card> : <Card>{error ?? <Empty>Machine not found or not assigned to you.</Empty>}</Card>;
  const c = machine.cum;

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg(ok);
      onChanged();
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  return (
    <>
      <PageHeader
        title={machine.name}
        sub={
          <>
            <a href="#/machines">← Machines</a> · <span className="mono">{machineIdDisplay(machine.machineCode)}</span>
          </>
        }
        actions={
          <>
            <Button variant="ghost" onClick={() => { setName(machine.name); setRenaming(true); }}>
              Rename
            </Button>
            <Button onClick={() => void act(async () => setCode(await api("POST", `/machines/${machine.id}/activation-code`)), "Activation code issued.")}>
              Issue activation code
            </Button>
            <Button variant="ghost" onClick={() => void act(() => api("DELETE", `/machines/${machine.id}/activation-code`), "Unused activation codes revoked.")}>
              Revoke unused codes
            </Button>
            {user.role === "ADMIN" && (
              <>
                <Button variant="ghost" onClick={() => setReassigning(machine.operatorId)}>
                  Reassign
                </Button>
                <Button variant="danger" onClick={() => setRebinding(true)}>
                  Rebind machine
                </Button>
                {machine.status !== "DISABLED" && (
                  <Button
                    variant="danger"
                    onClick={() =>
                      window.confirm(`Revoke ${machine.name}? Its credentials stop working immediately, players are logged out and it needs a new activation code.`) &&
                      void act(() => api("POST", `/machines/${machine.id}/revoke`), "Machine revoked.")
                    }
                  >
                    Revoke machine
                  </Button>
                )}
              </>
            )}
          </>
        }
      />
      {msg && <div className="state state--info">{msg}</div>}
      {code && (
        <Card title="Activation code (shown once)">
          <div className="code">{code.activationCode}</div>
          <p className="muted">
            Enter it on the terminal's activation screen. Expires {new Date(code.expiresAt).toLocaleString()}. Issuing a new code replaces this one.
          </p>
        </Card>
      )}
      <div className="stats">
        <StatCard label="Activation" value={machine.status} tone={STATUS_TONE[machine.status]} sub={machine.activatedAt ? `since ${new Date(machine.activatedAt).toLocaleDateString()}` : undefined} />
        <StatCard label="Connectivity" value={machine.isOnline ? "Online" : "Offline"} tone={machine.isOnline ? "good" : "warn"} sub={`last seen ${ago(machine.lastSeenAt)}`} />
        <StatCard label="Cumulative bid points" value={pts(c?.cumulative.bet)} sub={`${c?.roundsWithBets ?? 0} rounds with bids`} />
        <StatCard label="Cumulative awarded" value={pts(c?.cumulative.won)} />
        <StatCard label="Cumulative payout" value={pct(c?.cumulative.payoutPct)} sub={`retention ${pct(c?.cumulative.retentionPct)}`} />
      </div>
      {c && (
        <Card title="Warm-up">
          {c.warmup.active ? (
            <>
              <Progress value={c.warmup.progress} />
              <p className="muted">
                {c.warmup.roundsDone} of {c.warmup.roundsRequired} rounds with bids and {pts(c.warmup.volumeDone)} of {pts(c.warmup.volumeRequired)} points. Both are needed; warm-up happens once per machine.
              </p>
            </>
          ) : (
            <p>Completed{c.warmup.completedAt ? ` on ${new Date(c.warmup.completedAt).toLocaleString()}` : ""}.</p>
          )}
        </Card>
      )}
      <Card title="Cumulative payout trend (per round)">
        <AsyncBlock q={rounds}>
          {(d) => (
            <TrendChart
              points={[...(d?.rounds ?? [])].reverse().map((r) => ({ label: `#${r.roundNumber}`, value: r.cumBetAfter > 0 ? (r.cumWonAfter / r.cumBetAfter) * 100 : null }))}
            />
          )}
        </AsyncBlock>
      </Card>
      <Card title="Round history (rounds with bids on this machine)">
        <AsyncBlock q={rounds} empty={(d) => !d || d.rounds.length === 0}>
          {(d) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Round</th>
                    <th>Settled</th>
                    <th className="num">Winning no.</th>
                    <th className="num">Bid</th>
                    <th className="num">Awarded</th>
                    <th className="num">Retained</th>
                    <th className="num">Cumulative payout</th>
                  </tr>
                </thead>
                <tbody>
                  {d!.rounds.map((r) => (
                    <tr key={r.roundId}>
                      <td>#{r.roundNumber}</td>
                      <td>{r.settledAt ? new Date(r.settledAt).toLocaleString() : "—"}</td>
                      <td className="num">{r.winningNumber}</td>
                      <td className="num">{pts(r.bet)}</td>
                      <td className="num">{pts(r.won)}</td>
                      <td className="num">
                        <Retained value={r.retained} />
                      </td>
                      <td className="num">{pct(r.cumBetAfter > 0 ? (r.cumWonAfter / r.cumBetAfter) * 100 : null)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AsyncBlock>
      </Card>
      {user.role === "ADMIN" && <IdentityHistory machineId={machine.id} identityVersion={machine.identityVersion} key={`${machine.id}-${machine.machineCode}`} />}
      {user.role === "OPERATOR" && <p className="note">Registering, revoking or reassigning machines is done by the administrator.</p>}
      {rebinding && (
        <RebindMachine
          machine={machine}
          onClose={() => setRebinding(false)}
          onDone={(m) => {
            setRebinding(false);
            setMsg(m);
            onChanged();
          }}
        />
      )}
      {reassigning !== null && (
        <Modal
          title="Reassign machine"
          onClose={() => setReassigning(null)}
          footer={
            <Button
              disabled={!reassigning || reassigning === machine.operatorId}
              onClick={() => {
                const to = reassigning;
                setReassigning(null);
                void act(() => api("PATCH", `/machines/${machine.id}`, { operatorId: to }), "Machine reassigned; its player session was ended.");
              }}
            >
              Reassign
            </Button>
          }
        >
          <Field label="New operator" hint="Accounting history stays with the machine.">
            <OperatorSelect operators={operators} value={reassigning} onChange={setReassigning} />
          </Field>
        </Modal>
      )}
      {renaming && (
        <Modal
          title="Rename machine"
          onClose={() => setRenaming(false)}
          footer={
            <Button
              disabled={!name.trim()}
              onClick={() => {
                setRenaming(false);
                void act(() => api("PATCH", `/machines/${machine.id}`, { name: name.trim() }), "Machine renamed.");
              }}
            >
              Save
            </Button>
          }
        >
          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
          </Field>
        </Modal>
      )}
    </>
  );
}

interface IdentityChange {
  id: string;
  kind: "MIGRATION" | "REBIND";
  oldMachineCode: string;
  newMachineCode: string;
  reason: string;
  revokedLicenseIds: string[];
  replacementLicenseIds: string[];
  actorType: string;
  createdAt: string;
}

function IdentityHistory({ machineId, identityVersion }: { machineId: string; identityVersion?: number }) {
  const q = useApi(async () => api<{ changes: IdentityChange[] }>("GET", `/machines/${machineId}/identity-history`), [machineId]);
  return (
    <Card
      title="Machine identity"
      actions={<Badge tone={identityVersion === 2 ? "good" : "warn"}>{identityVersion === 2 ? "Stable machine ID" : "Legacy fingerprint"}</Badge>}
    >
      <AsyncBlock q={q} empty={(d) => !d || d.changes.length === 0}>
        {(d) => (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Change</th>
                  <th>Old ID</th>
                  <th>New ID</th>
                  <th>Reason</th>
                  <th>By</th>
                  <th className="num">Licenses replaced</th>
                </tr>
              </thead>
              <tbody>
                {d!.changes.map((c) => (
                  <tr key={c.id}>
                    <td>{new Date(c.createdAt).toLocaleString()}</td>
                    <td>{c.kind === "REBIND" ? "Admin rebind" : "Auto-migration"}</td>
                    <td className="mono">{machineIdDisplay(c.oldMachineCode)}</td>
                    <td className="mono">{machineIdDisplay(c.newMachineCode)}</td>
                    <td>{c.reason}</td>
                    <td>{c.actorType}</td>
                    <td className="num">{c.replacementLicenseIds.length} / {c.revokedLicenseIds.length} revoked</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AsyncBlock>
    </Card>
  );
}

function RebindMachine({ machine, onClose, onDone }: { machine: Machine; onClose: () => void; onDone: (msg: string) => void }) {
  const [f, setF] = useState({ newMachineCode: "", reason: "", confirmName: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const code = f.newMachineCode.toUpperCase().replace(/[^A-F0-9]/g, "");
  const valid = code.length === 12 && code !== machine.machineCode && f.reason.trim().length >= 5 && f.confirmName === machine.name;
  return (
    <Modal
      title="Rebind machine"
      onClose={onClose}
      footer={
        <Button
          variant="danger"
          disabled={!valid || busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              const r = await api<{ newMachineCode: string; replacementLicenseIds: string[]; revokedLicenseIds: string[] }>("POST", `/machines/${machine.id}/rebind`, {
                newMachineCode: code,
                reason: f.reason.trim(),
                confirmName: f.confirmName,
              });
              onDone(
                `Rebound to ${machineIdDisplay(r.newMachineCode)}. ${r.revokedLicenseIds.length} license(s) revoked, ${r.replacementLicenseIds.length} replacement(s) issued for the remaining period. Download the new license from Licenses and issue an activation code.`,
              );
            } catch (e) {
              setErr(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Rebinding…" : "Rebind machine"}
        </Button>
      }
    >
      <p className="muted">
        Use when this terminal's Windows was reinstalled or the PC was replaced. The machine account, its history and its operator stay the same. This
        immediately revokes the current license(s) and terminal credentials, issues replacement license(s) bound to the new ID for the remaining period
        only, logs out players, and sets the machine to Pending until it is activated again.
      </p>
      <Field label="Current machine ID">
        <input value={machineIdDisplay(machine.machineCode)} disabled />
      </Field>
      <Field label="New machine ID" hint="Shown on the terminal's activation screen (XXXX-XXXX-XXXX)">
        <input value={f.newMachineCode} onChange={(e) => setF({ ...f, newMachineCode: e.target.value })} autoFocus />
      </Field>
      <Field label="Reason (recorded in the audit log)">
        <input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} placeholder="e.g. Windows reinstalled after disk failure" />
      </Field>
      <Field label={`Type the machine name "${machine.name}" to confirm`}>
        <input value={f.confirmName} onChange={(e) => setF({ ...f, confirmName: e.target.value })} maxLength={120} />
      </Field>
      {err && <div className="state state--error">{err}</div>}
    </Modal>
  );
}
