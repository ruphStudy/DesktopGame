import { useState } from "react";
import { api, errorText } from "../api";
import { OperatorSelect, useOperators, type OperatorRow } from "../admin";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Button, Card, Field, Modal, useApi } from "../components/ui";
import { ago } from "../format";

interface StaffRow {
  id: string;
  email: string;
  role: "ADMIN" | "OPERATOR";
  operator_id: string | null;
  operator_name: string | null;
  active: boolean;
  locked_until: string | null;
  last_login_at: string | null;
}

type Dialog =
  | { kind: "newOperator" }
  | { kind: "renameOperator"; o: OperatorRow }
  | { kind: "newUser" }
  | { kind: "password"; u: StaffRow }
  | null;

export default function Operators() {
  const ops = useOperators(true);
  const staff = useApi(async () => (await api<{ users: StaffRow[] }>("GET", "/dashboard-users")).users);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      setMsg(ok);
      setDialog(null);
      void ops.reload();
      void staff.reload();
    } catch (e) {
      setMsg(errorText(e));
    }
  };

  return (
    <>
      <PageHeader title="Operators & staff" sub="Operators own machines and players; staff sign in to the dashboard." />
      {msg && <div className="state state--info">{msg}</div>}
      <Card title="Operators" actions={<Button size="sm" onClick={() => setDialog({ kind: "newOperator" })}>New operator</Button>}>
        <AsyncBlock q={ops} empty={(d) => d.length === 0}>
          {(rows) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Status</th>
                    <th className="num">Machines</th>
                    <th className="num">Online</th>
                    <th className="num">Players</th>
                    <th className="num">Staff</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.id}>
                      <th>{o.name}</th>
                      <td>{o.active ? <Badge tone="good">Active</Badge> : <Badge tone="muted">Inactive</Badge>}</td>
                      <td className="num">{o.machines}</td>
                      <td className="num">{o.online}</td>
                      <td className="num">{o.players}</td>
                      <td className="num">{o.staff}</td>
                      <td className="row-actions">
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "renameOperator", o })}>
                          Rename
                        </Button>
                        <Button
                          size="sm"
                          variant={o.active ? "danger" : "primary"}
                          onClick={() =>
                            (o.active ? window.confirm(`Deactivate ${o.name}? Its staff are signed out and cannot sign in.`) : true) &&
                            void run(() => api("PATCH", `/operators/${o.id}`, { active: !o.active }), o.active ? "Operator deactivated." : "Operator activated.")
                          }
                        >
                          {o.active ? "Deactivate" : "Activate"}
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

      <Card title="Dashboard staff" actions={<Button size="sm" onClick={() => setDialog({ kind: "newUser" })}>New staff user</Button>}>
        <AsyncBlock q={staff} empty={(d) => d.length === 0}>
          {(rows) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Operator</th>
                    <th>Status</th>
                    <th>Last sign-in</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((u) => (
                    <tr key={u.id}>
                      <td>{u.email}</td>
                      <td>
                        <Badge tone={u.role === "ADMIN" ? "info" : "muted"}>{u.role}</Badge>
                      </td>
                      <td>{u.operator_name ?? "—"}</td>
                      <td>{!u.active ? <Badge tone="muted">Inactive</Badge> : u.locked_until && Date.parse(u.locked_until) > Date.now() ? <Badge tone="warn">Locked</Badge> : <Badge tone="good">Active</Badge>}</td>
                      <td>{ago(u.last_login_at)}</td>
                      <td className="row-actions">
                        <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "password", u })}>
                          Reset password
                        </Button>
                        <Button
                          size="sm"
                          variant={u.active ? "danger" : "primary"}
                          onClick={() =>
                            (u.active ? window.confirm(`Deactivate ${u.email}?`) : true) &&
                            void run(() => api("PATCH", `/dashboard-users/${u.id}`, { active: !u.active }), u.active ? "User deactivated." : "User activated.")
                          }
                        >
                          {u.active ? "Deactivate" : "Activate"}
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

      {dialog?.kind === "newOperator" && <NameDialog title="New operator" initial="" onClose={() => setDialog(null)} onSave={(name) => run(() => api("POST", "/operators", { name }), "Operator created.")} />}
      {dialog?.kind === "renameOperator" && (
        <NameDialog title={`Rename ${dialog.o.name}`} initial={dialog.o.name} onClose={() => setDialog(null)} onSave={(name) => run(() => api("PATCH", `/operators/${dialog.o.id}`, { name }), "Operator renamed.")} />
      )}
      {dialog?.kind === "newUser" && <NewUser operators={ops.data ?? []} onClose={() => setDialog(null)} onSave={(body) => run(() => api("POST", "/dashboard-users", body), "Staff user created.")} />}
      {dialog?.kind === "password" && <PasswordDialog u={dialog.u} onClose={() => setDialog(null)} onSave={(password) => run(() => api("POST", `/dashboard-users/${dialog.u.id}/password`, { password }), "Password reset; their sessions were ended.")} />}
    </>
  );
}

function NameDialog({ title, initial, onClose, onSave }: { title: string; initial: string; onClose: () => void; onSave: (n: string) => void }) {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} onClose={onClose} footer={<Button disabled={!name.trim()} onClick={() => onSave(name.trim())}>Save</Button>}>
      <Field label="Name">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
      </Field>
    </Modal>
  );
}

function NewUser({ operators, onClose, onSave }: { operators: OperatorRow[]; onClose: () => void; onSave: (b: object) => void }) {
  const [f, setF] = useState({ email: "", role: "OPERATOR" as "ADMIN" | "OPERATOR", operatorId: "", password: "" });
  const valid = /.+@.+\..+/.test(f.email) && f.password.length >= 12 && (f.role === "ADMIN" || !!f.operatorId);
  return (
    <Modal
      title="New staff user"
      onClose={onClose}
      footer={
        <Button disabled={!valid} onClick={() => onSave({ email: f.email, role: f.role, password: f.password, operatorId: f.role === "OPERATOR" ? f.operatorId : null })}>
          Create
        </Button>
      }
    >
      <Field label="Email">
        <input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoFocus />
      </Field>
      <Field label="Role">
        <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as "ADMIN" | "OPERATOR" })}>
          <option value="OPERATOR">Operator staff (own machines and players only)</option>
          <option value="ADMIN">Administrator (everything)</option>
        </select>
      </Field>
      {f.role === "OPERATOR" && (
        <Field label="Operator">
          <OperatorSelect operators={operators} value={f.operatorId} onChange={(v) => setF({ ...f, operatorId: v })} />
        </Field>
      )}
      <Field label="Initial password" hint="At least 12 characters; share it privately">
        <input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
      </Field>
    </Modal>
  );
}

function PasswordDialog({ u, onClose, onSave }: { u: StaffRow; onClose: () => void; onSave: (p: string) => void }) {
  const [p, setP] = useState("");
  return (
    <Modal title={`Reset password for ${u.email}`} onClose={onClose} footer={<Button disabled={p.length < 12} onClick={() => onSave(p)}>Reset password</Button>}>
      <Field label="New password" hint="At least 12 characters. Their current sessions end.">
        <input type="password" autoComplete="new-password" value={p} onChange={(e) => setP(e.target.value)} autoFocus />
      </Field>
    </Modal>
  );
}
