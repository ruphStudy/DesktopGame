import { useMemo, useState } from "react";
import { api, errorText, type Player, type User } from "../api";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Button, Card, Field, Modal, PointsNote, useApi } from "../components/ui";
import { pts } from "../format";
import { OperatorSelect, useOperators, type OperatorRow } from "../admin";

type Dialog = { kind: "create" } | { kind: "edit"; p: Player } | { kind: "grant"; p: Player } | { kind: "tx"; p: Player } | null;

export default function Players({ user }: { user: User }) {
  const [search, setSearch] = useState("");
  const isAdmin = user.role === "ADMIN";
  const ops = useOperators(isAdmin);
  const [opFilter, setOpFilter] = useState("");
  const q = useApi(() => api<{ players: Player[] }>("GET", `/players${opFilter ? `?operatorId=${opFilter}` : ""}`), [opFilter]);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    const all = q.data?.players ?? [];
    return s ? all.filter((p) => p.playerCode.toLowerCase().includes(s) || p.displayName.toLowerCase().includes(s)) : all;
  }, [q.data, search]);
  const done = (m: string) => {
    setDialog(null);
    setMsg(m);
    void q.reload();
  };
  const locked = (p: Player) => !!p.lockedUntil && Date.parse(p.lockedUntil) > Date.now();

  return (
    <>
      <PageHeader title="Players" sub={user.role === "OPERATOR" ? "Players registered to your machines" : "All players"} actions={<Button onClick={() => setDialog({ kind: "create" })}>New player</Button>} />
      {msg && <div className="state state--info">{msg}</div>}
      <Card actions={<>{isAdmin && <OperatorSelect operators={ops.data ?? []} value={opFilter} onChange={setOpFilter} allLabel="All operators" />}<input className="search" placeholder="Search code or name" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search players" /></>} title={`${rows.length} player${rows.length === 1 ? "" : "s"}`}>
        <AsyncBlock q={q} empty={() => rows.length === 0}>
          {() => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Status</th>
                    <th className="num">Balance (virtual points)</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id}>
                      <td className="mono">{p.playerCode}</td>
                      <td>{p.displayName}</td>
                      <td>{!p.active ? <Badge tone="muted">Inactive</Badge> : locked(p) ? <Badge tone="warn">PIN locked</Badge> : <Badge tone="good">Active</Badge>}</td>
                      <td className="num">{pts(p.balance)}</td>
                      <td className="row-actions">
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "tx", p })}>
                          History
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "edit", p })}>
                          Edit
                        </Button>
                        <Button size="sm" onClick={() => setDialog({ kind: "grant", p })} disabled={!p.active}>
                          Grant points
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AsyncBlock>
      </Card>
      <PointsNote />
      {dialog?.kind === "create" && <CreatePlayer operators={isAdmin ? ops.data ?? [] : null} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === "edit" && <EditPlayer p={dialog.p} locked={locked(dialog.p)} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === "grant" && <GrantPoints p={dialog.p} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === "tx" && <Transactions p={dialog.p} onClose={() => setDialog(null)} />}
    </>
  );
}

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function CreatePlayer({ operators, onClose, onDone }: { operators: OperatorRow[] | null; onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ playerCode: "", displayName: "", pin: "" });
  const [operatorId, setOperatorId] = useState("");
  const s = useSubmit();
  const valid = /^[A-Za-z0-9_-]{3,32}$/.test(f.playerCode) && f.displayName.trim() && /^\d{4,8}$/.test(f.pin) && (!operators || operatorId);
  return (
    <Modal
      title="New player"
      onClose={onClose}
      footer={
        <Button disabled={!valid || s.busy} onClick={() => void s.run(() => api("POST", "/players", { ...f, displayName: f.displayName.trim(), ...(operators ? { operatorId } : {}) })).then((ok) => ok && onDone(`Player ${f.playerCode.toUpperCase()} created.`))}>
          Create
        </Button>
      }
    >
      {operators && (
        <Field label="Operator" hint="Players can only log in on this operator's machines">
          <OperatorSelect operators={operators} value={operatorId} onChange={setOperatorId} />
        </Field>
      )}
      <Field label="Player code" hint="3–32 letters, digits, - or _">
        <input value={f.playerCode} onChange={(e) => setF({ ...f, playerCode: e.target.value })} autoFocus />
      </Field>
      <Field label="Display name">
        <input value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} maxLength={80} />
      </Field>
      <Field label="PIN" hint="4–8 digits; give it to the player privately">
        <input type="password" inputMode="numeric" value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, "").slice(0, 8) })} />
      </Field>
      {s.error && <div className="state state--error">{s.error}</div>}
    </Modal>
  );
}

function EditPlayer({ p, locked, onClose, onDone }: { p: Player; locked: boolean; onClose: () => void; onDone: (m: string) => void }) {
  const [name, setName] = useState(p.displayName);
  const [pin, setPin] = useState("");
  const s = useSubmit();
  const patch = (body: object, m: string) => void s.run(() => api("PATCH", `/players/${p.id}`, body)).then((ok) => ok && onDone(m));
  return (
    <Modal title={`Edit ${p.playerCode}`} onClose={onClose}>
      <Field label="Display name">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </Field>
      <Button size="sm" disabled={!name.trim() || name === p.displayName || s.busy} onClick={() => patch({ displayName: name.trim() }, "Name updated.")}>
        Save name
      </Button>
      <Field label="Reset PIN" hint="Ends the player's current session">
        <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))} />
      </Field>
      <Button size="sm" disabled={!/^\d{4,8}$/.test(pin) || s.busy} onClick={() => patch({ pin }, "PIN reset.")}>
        Reset PIN
      </Button>
      <div className="modal__row">
        {locked && (
          <Button size="sm" variant="ghost" disabled={s.busy} onClick={() => patch({ unlock: true }, "Player unlocked.")}>
            Unlock PIN
          </Button>
        )}
        {p.active ? (
          <Button size="sm" variant="danger" disabled={s.busy} onClick={() => window.confirm(`Deactivate ${p.playerCode}? Their session ends and they cannot log in.`) && patch({ active: false }, "Player deactivated.")}>
            Deactivate
          </Button>
        ) : (
          <Button size="sm" disabled={s.busy} onClick={() => patch({ active: true }, "Player activated.")}>
            Activate
          </Button>
        )}
      </div>
      {s.error && <div className="state state--error">{s.error}</div>}
    </Modal>
  );
}

/** Two-step grant with a per-dialog idempotency key, so double clicks or retries never grant twice. */
function GrantPoints({ p, onClose, onDone }: { p: Player; onClose: () => void; onDone: (m: string) => void }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const s = useSubmit();
  const n = Number(amount);
  const valid = Number.isInteger(n) && n > 0 && n <= 1_000_000;
  return (
    <Modal
      title={`Grant virtual points to ${p.playerCode}`}
      onClose={onClose}
      footer={
        confirming ? (
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)} disabled={s.busy}>
              Back
            </Button>
            <Button
              disabled={s.busy}
              onClick={() =>
                void s
                  .run(async () => {
                    const r = await api<{ balance: number; duplicate: boolean }>("POST", `/players/${p.id}/grants`, { amount: n, note: note || undefined, idempotencyKey: key });
                    onDone(r.duplicate ? "This grant was already applied (no duplicate)." : `Granted ${pts(n)} points. New balance ${pts(r.balance)}.`);
                  })
              }
            >
              {s.busy ? "Granting…" : `Confirm grant of ${pts(n)} points`}
            </Button>
          </>
        ) : (
          <Button disabled={!valid} onClick={() => setConfirming(true)}>
            Review
          </Button>
        )
      }
    >
      {confirming ? (
        <p>
          Grant <strong>{pts(n)}</strong> virtual points to <strong>{p.displayName}</strong> ({p.playerCode})? Current balance {pts(p.balance)} → {pts(p.balance + n)}. This is recorded in the audit log.
        </p>
      ) : (
        <>
          <Field label="Points" hint="Whole number, 1 – 1,000,000">
            <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} autoFocus />
          </Field>
          <Field label="Note (optional)">
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
          </Field>
        </>
      )}
      <p className="note">Balances can only change through recorded transactions (grants, bids, wins, refunds). Virtual points have no cash value.</p>
      {s.error && <div className="state state--error">{s.error}</div>}
    </Modal>
  );
}

const TX_LABEL: Record<string, string> = { GRANT: "Grant", BET_DEBIT: "Bid", WIN_CREDIT: "Win (9×)", REVERSAL: "Bid refund", ADJUST: "Adjustment" };

function Transactions({ p, onClose }: { p: Player; onClose: () => void }) {
  const q = useApi(() => api<{ balance: number; transactions: any[] }>("GET", `/players/${p.id}/transactions?limit=100`), [p.id]);
  return (
    <Modal title={`${p.playerCode} — transactions`} onClose={onClose}>
      <AsyncBlock q={q} empty={(d) => d.transactions.length === 0}>
        {(d) => (
          <>
            <p>
              Balance: <strong>{pts(d.balance)}</strong> virtual points
            </p>
            <div className="table-wrap">
              <table className="table table--compact">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Type</th>
                    <th className="num">Points</th>
                    <th className="num">Balance after</th>
                  </tr>
                </thead>
                <tbody>
                  {d.transactions.map((t) => (
                    <tr key={t.id}>
                      <td>{new Date(t.createdAt).toLocaleString()}</td>
                      <td>{TX_LABEL[t.type] ?? t.type}</td>
                      <td className={`num ${t.amount < 0 ? "neg" : ""}`}>{t.amount > 0 ? `+${pts(t.amount)}` : pts(t.amount)}</td>
                      <td className="num">{pts(t.balanceAfter)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </AsyncBlock>
    </Modal>
  );
}
