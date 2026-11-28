import { Fragment, useState } from "react";
import { api } from "../api";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Badge, Button, Card, Field, useApi } from "../components/ui";

interface Entry {
  id: number;
  created_at: string;
  actor_type: string;
  actor_email: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
}

const ENTITY_TYPES = ["", "machine", "player", "operator", "dashboard_user", "payout_config", "round"];

export default function Audit() {
  const [action, setAction] = useState("");
  const [entityType, setEntityType] = useState("");
  const [older, setOlder] = useState<Entry[]>([]);
  const [expanded, setExpanded] = useState<number | null>(null);
  const qs = (before?: number) => `/audit?limit=100${action ? `&action=${encodeURIComponent(action)}` : ""}${entityType ? `&entityType=${entityType}` : ""}${before ? `&before=${before}` : ""}`;
  const q = useApi(async () => {
    setOlder([]);
    return (await api<{ entries: Entry[] }>("GET", qs())).entries;
  }, [action, entityType]);
  const all = [...(q.data ?? []), ...older];

  return (
    <>
      <PageHeader title="Audit log" sub="Append-only record of every administrative and system action. Entries cannot be edited or deleted." />
      <Card>
        <div className="filters">
          <Field label="Action contains">
            <input value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. grant, revoke, config" />
          </Field>
          <Field label="Entity">
            <select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
              {ENTITY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t || "All"}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Card>
      <Card>
        <AsyncBlock q={q} empty={(d) => d.length === 0}>
          {() => (
            <>
              <div className="table-wrap">
                <table className="table table--compact">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Time</th>
                      <th>Actor</th>
                      <th>Action</th>
                      <th>Entity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {all.map((e) => (
                      <Fragment key={e.id}>
                        <tr className="clickable" onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
                          <td className="muted">{e.id}</td>
                          <td>{new Date(e.created_at).toLocaleString()}</td>
                          <td>
                            <Badge tone={e.actor_type === "ADMIN" ? "info" : e.actor_type === "SYSTEM" ? "muted" : "good"}>{e.actor_type}</Badge> {e.actor_email ?? ""}
                          </td>
                          <td className="mono">{e.action}</td>
                          <td>
                            {e.entity_type} <span className="muted mono small">{e.entity_id?.slice(0, 8) ?? ""}</span>
                          </td>
                        </tr>
                        {expanded === e.id && (
                          <tr>
                            <td colSpan={5}>
                              <pre className="rules small">{JSON.stringify({ before: e.before, after: e.after }, null, 2)}</pre>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="modal__row">
                <Button
                  variant="ghost"
                  onClick={async () => {
                    const last = all[all.length - 1];
                    if (last) setOlder([...older, ...(await api<{ entries: Entry[] }>("GET", qs(last.id))).entries]);
                  }}
                >
                  Load older entries
                </Button>
              </div>
            </>
          )}
        </AsyncBlock>
      </Card>
    </>
  );
}
