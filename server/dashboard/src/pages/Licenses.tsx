import { useState } from "react";
import { api, errorText, type User } from "../api";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Button, Card, Field, Modal, useApi } from "../components/ui";
import { machineIdDisplay } from "../format";
import { OperatorSelect, useOperators } from "../admin";

// Licensing (Sprint 9B) — ported from the GameLicence web app into the admin portal.
// Same machine-bound, RSA-signed .license files; issuance is admin-side (no payment flow here).

interface License {
  id: string;
  machineCode: string;
  machineId: string | null;
  machineName: string | null;
  operatorId: string | null;
  operatorName: string | null;
  customerId: string;
  plan: string;
  games: string[];
  issuedAt: string;
  validFrom: string;
  expiresAt: string;
  status: "ACTIVE" | "GRACE" | "SCHEDULED" | "EXPIRED" | "REVOKED" | "UNLINKED" | "OPERATOR_MISMATCH";
  graceDays?: number;
  formatVersion?: number;
  source: string;
  renewedFrom: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  activatedAt: string | null;
}
interface LicenseConfig {
  canIssue: boolean;
  enforced: boolean;
  plans: { id: string; name: string; games: string[] }[];
}

const TONE = { ACTIVE: "good", GRACE: "warn", SCHEDULED: "info", EXPIRED: "warn", REVOKED: "bad", UNLINKED: "muted", OPERATOR_MISMATCH: "bad" } as const;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** Same download approach as the GameLicence web app (blob + Content-Disposition filename). */
async function downloadLicense(id: string): Promise<void> {
  const res = await fetch(`/api/v1/licenses/${id}/file`, { credentials: "same-origin" });
  if (!res.ok) throw new Error("Unable to download license");
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "GameZone.license";
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function Licenses({ user }: { user: User }) {
  const isAdmin = user.role === "ADMIN";
  const [status, setStatus] = useState("");
  const [machine, setMachine] = useState<{ id: string; label: string } | null>(null);
  const [modal, setModal] = useState<null | "register" | "import" | { renew: License } | { revoke: License }>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const cfg = useApi(() => api<LicenseConfig>("GET", "/licenses/config"));
  const q = useApi(async () => {
    const p = new URLSearchParams();
    if (status) p.set("status", status);
    if (machine) p.set("machineId", machine.id);
    return (await api<{ licenses: License[] }>("GET", `/licenses${p.toString() ? `?${p}` : ""}`)).licenses;
  }, [status, machine?.id]);
  const done = (text: string) => {
    setModal(null);
    setMsg(text);
    void q.reload();
  };

  return (
    <>
      <PageHeader
        title="Licenses"
        sub={isAdmin ? "Machine-bound monthly licenses for every operator machine" : "Licenses for your machines"}
        actions={
          isAdmin && (
            <>
              <Button disabled={!cfg.data?.canIssue} onClick={() => setModal("register")}>Register machine + license</Button>
              <Button variant="ghost" onClick={() => setModal("import")}>Import license file</Button>
            </>
          )
        }
      />
      {isAdmin && cfg.data && !cfg.data.canIssue && (
        <div className="state state--error">License signing key not configured (LICENSE_PRIVATE_KEY_PATH). Existing licenses can be viewed, imported and revoked, but not issued or renewed.</div>
      )}
      {cfg.data && !cfg.data.enforced && <div className="state">License enforcement for terminals is off on this server.</div>}
      {msg && <div className="state">{msg}</div>}
      <Card
        actions={
          <div className="modal__row">
            {machine && (
              <Button size="sm" variant="ghost" onClick={() => setMachine(null)}>
                History: {machine.label} ✕
              </Button>
            )}
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All statuses</option>
              {Object.keys(TONE).map((s) => (
                <option key={s} value={s}>{s.replace("_", " ").toLowerCase()}</option>
              ))}
            </select>
          </div>
        }
      >
        <AsyncBlock q={q} empty={(d) => d.length === 0}>
          {(rows) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Machine</th>
                    {isAdmin && <th>Operator</th>}
                    <th>Plan</th>
                    <th>Valid from</th>
                    <th>Expires</th>
                    <th>Status</th>
                    <th>Source</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((l) => (
                    <tr key={l.id}>
                      <td>
                        <div>{l.machineName ?? <span className="muted">Not registered</span>}</div>
                        <div className="mono small muted">{machineIdDisplay(l.machineCode)}</div>
                      </td>
                      {isAdmin && <td>{l.operatorName ?? <span className="muted">—</span>}</td>}
                      <td>{l.plan}</td>
                      <td>{day(l.validFrom)}</td>
                      <td>{day(l.expiresAt)}</td>
                      <td>
                        <Badge tone={TONE[l.status]}>{l.status.replace("_", " ")}</Badge>
                        {l.revokedReason && <div className="small muted">{l.revokedReason}</div>}
                      </td>
                      <td className="small">{l.source.replace("_", " ").toLowerCase()}</td>
                      <td>
                        <div className="modal__row">
                          <Button size="sm" variant="ghost" onClick={() => void downloadLicense(l.id).catch((e) => setMsg(errorText(e)))}>Download</Button>
                          {l.machineId && !machine && (
                            <Button size="sm" variant="ghost" onClick={() => setMachine({ id: l.machineId!, label: l.machineName ?? l.machineCode })}>History</Button>
                          )}
                          {isAdmin && l.machineId && l.status !== "REVOKED" && cfg.data?.canIssue && (
                            <Button size="sm" onClick={() => setModal({ renew: l })}>Renew</Button>
                          )}
                          {isAdmin && l.status !== "REVOKED" && (
                            <Button size="sm" variant="danger" onClick={() => setModal({ revoke: l })}>Revoke</Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AsyncBlock>
      </Card>
      {isAdmin && <LegacyOrders />}
      {modal === "register" && cfg.data && <RegisterLicense plans={cfg.data.plans} onClose={() => setModal(null)} onDone={done} />}
      {modal === "import" && <ImportLicense onClose={() => setModal(null)} onDone={done} />}
      {modal && typeof modal === "object" && "renew" in modal && <Renew l={modal.renew} onClose={() => setModal(null)} onDone={done} />}
      {modal && typeof modal === "object" && "revoke" in modal && <Revoke l={modal.revoke} onClose={() => setModal(null)} onDone={done} />}
    </>
  );
}

function useSubmit(onDone: (m: string) => void) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setErr(null);
    try {
      onDone(await fn());
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { err, busy, run };
}

function RegisterLicense({ plans, onClose, onDone }: { plans: LicenseConfig["plans"]; onClose: () => void; onDone: (m: string) => void }) {
  const ops = useOperators(true);
  const [f, setF] = useState({ operatorId: "", machineCode: "", machineName: "", plan: plans[0]?.id ?? "STANDARD", months: 1 });
  const s = useSubmit(onDone);
  const code = f.machineCode.toUpperCase().replace(/[^A-F0-9]/g, "");
  const valid = f.operatorId && code.length === 12 && f.machineName.trim();
  return (
    <Modal
      title="Register machine + license"
      onClose={onClose}
      footer={
        <Button
          disabled={!valid || s.busy}
          onClick={() =>
            s.run(async () => {
              const r = await api<{ license: License }>("POST", "/licenses/register", { ...f, machineCode: code, machineName: f.machineName.trim() });
              await downloadLicense(r.license.id).catch(() => undefined);
              return `License issued for ${machineIdDisplay(code)} until ${day(r.license.expiresAt)}; file downloaded.`;
            })
          }
        >
          Issue license
        </Button>
      }
    >
      <p className="muted small">One operator can own many machines; each machine needs its own license. An existing machine of the same operator gets a new license.</p>
      <Field label="Operator">
        <OperatorSelect operators={ops.data ?? []} value={f.operatorId} onChange={(v) => setF({ ...f, operatorId: v })} />
      </Field>
      <Field label="Machine ID" hint="Shown on the terminal's license screen (XXXX-XXXX-XXXX)">
        <input value={f.machineCode} onChange={(e) => setF({ ...f, machineCode: e.target.value })} placeholder="XXXX-XXXX-XXXX" />
      </Field>
      <Field label="Machine name">
        <input value={f.machineName} onChange={(e) => setF({ ...f, machineName: e.target.value })} />
      </Field>
      <Field label="Plan">
        <select value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value })}>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </Field>
      <Field label="Months" hint="Monthly licenses; renew from the list">
        <input type="number" min={1} max={12} value={f.months} onChange={(e) => setF({ ...f, months: Math.max(1, Math.min(12, Number(e.target.value) || 1)) })} />
      </Field>
      {s.err && <div className="state state--error">{s.err}</div>}
    </Modal>
  );
}

function Renew({ l, onClose, onDone }: { l: License; onClose: () => void; onDone: (m: string) => void }) {
  const [months, setMonths] = useState(1);
  const s = useSubmit(onDone);
  return (
    <Modal
      title={`Renew ${l.machineName ?? l.machineCode}`}
      onClose={onClose}
      footer={
        <Button disabled={s.busy} onClick={() => s.run(async () => {
          const r = await api<License>("POST", `/licenses/${l.id}/renew`, { months });
          return `Renewed: valid ${day(r.validFrom)} – ${day(r.expiresAt)}. The terminal picks it up automatically, or download and import the file.`;
        })}>
          Renew
        </Button>
      }
    >
      <p className="muted small">The renewal starts when the machine's latest license ends (or today if it has lapsed).</p>
      <Field label="Months">
        <input type="number" min={1} max={12} value={months} onChange={(e) => setMonths(Math.max(1, Math.min(12, Number(e.target.value) || 1)))} />
      </Field>
      {s.err && <div className="state state--error">{s.err}</div>}
    </Modal>
  );
}

function Revoke({ l, onClose, onDone }: { l: License; onClose: () => void; onDone: (m: string) => void }) {
  const [reason, setReason] = useState("");
  const s = useSubmit(onDone);
  return (
    <Modal
      title="Revoke license"
      onClose={onClose}
      footer={
        <Button variant="danger" disabled={reason.trim().length < 3 || s.busy} onClick={() => s.run(async () => {
          await api("POST", `/licenses/${l.id}/revoke`, { reason: reason.trim() });
          return "License revoked. The terminal is disconnected if it has no other valid license.";
        })}>
          Revoke permanently
        </Button>
      }
    >
      <p>
        {l.machineName ?? machineIdDisplay(l.machineCode)} · {l.plan} · expires {day(l.expiresAt)}
      </p>
      <p className="muted small">Revocation is enforced by the game server and cannot be undone. The offline file stays valid only for offline play until it expires.</p>
      <Field label="Reason">
        <input value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {s.err && <div className="state state--error">{s.err}</div>}
    </Modal>
  );
}

function ImportLicense({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const [content, setContent] = useState("");
  const s = useSubmit(onDone);
  return (
    <Modal
      title="Import existing license file"
      onClose={onClose}
      footer={
        <Button disabled={content.length < 10 || s.busy} onClick={() => s.run(async () => {
          const r = await api<{ result: string; error?: string; linked?: boolean }>("POST", "/licenses/import", { content });
          if (r.result === "INVALID") throw new Error(`License rejected: ${r.error}`);
          return r.result === "ALREADY_PRESENT" ? "License already registered." : `License imported${r.linked ? " and linked to its machine" : "; it links when the machine is registered"}.`;
        })}>
          Import
        </Button>
      }
    >
      <p className="muted small">For licenses from the old license website or the offline generator. The signature is verified; the file is stored unchanged.</p>
      <Field label=".license file">
        <input type="file" accept=".license,application/json" onChange={(e) => void e.target.files?.[0]?.text().then(setContent)} />
      </Field>
      {s.err && <div className="state state--error">{s.err}</div>}
    </Modal>
  );
}

function LegacyOrders() {
  const [open, setOpen] = useState(false);
  const q = useApi(async () => (open ? (await api<{ orders: Record<string, string | null>[] }>("GET", "/licenses/legacy-orders")).orders : []), [open]);
  return (
    <Card title="Legacy license orders" actions={<Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</Button>}>
      {!open ? (
        <p className="muted small">Read-only history migrated from the old license website.</p>
      ) : (
        <AsyncBlock q={q} empty={(d) => d.length === 0}>
          {(rows) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>Order</th><th>Machine ID</th><th>Plan</th><th>Status</th><th>License</th><th>Created</th></tr>
                </thead>
                <tbody>
                  {rows.map((o) => (
                    <tr key={o.legacy_id}>
                      <td className="mono small">{o.legacy_id}</td>
                      <td className="mono">{o.machine_code}</td>
                      <td>{o.plan}</td>
                      <td>{o.status}</td>
                      <td className="mono small">{o.license_id ?? "—"}</td>
                      <td>{o.created_at ? day(o.created_at) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AsyncBlock>
      )}
    </Card>
  );
}
