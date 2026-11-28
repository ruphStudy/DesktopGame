import { api } from "./api";
import { useApi } from "./components/ui";

export interface OperatorRow {
  id: string;
  name: string;
  active: boolean;
  created_at: string;
  machines: number;
  online: number;
  players: number;
  staff: number;
}

/** Admin-only operator list (with counts). Returns empty data for operators. */
export function useOperators(enabled: boolean) {
  return useApi(async () => (enabled ? (await api<{ operators: OperatorRow[] }>("GET", "/admin/operators")).operators : []), [enabled]);
}

export function OperatorSelect({
  operators,
  value,
  onChange,
  allLabel,
}: {
  operators: OperatorRow[];
  value: string;
  onChange: (v: string) => void;
  allLabel?: string;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      {allLabel !== undefined && <option value="">{allLabel}</option>}
      {allLabel === undefined && <option value="">Select operator…</option>}
      {operators.map((o) => (
        <option key={o.id} value={o.id} disabled={!o.active && allLabel === undefined}>
          {o.name}
          {o.active ? "" : " (inactive)"}
        </option>
      ))}
    </select>
  );
}
