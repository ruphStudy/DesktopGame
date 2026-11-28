import { useEffect, useState } from "react";
import { api, type RoundSnapshot } from "../api";
import { PageHeader } from "../components/Layout";
import { AsyncBlock, Card, StatCard, useApi } from "../components/ui";
import { useLive, useLiveConnected } from "../live";
import { RoundCard } from "./Overview";

interface Health {
  status: "healthy" | "degraded";
  serverTime: number;
  uptimeSeconds: number;
  database: boolean;
  pendingMigrations: string[];
  activeConfig: { version: number; ruleVersion: number; engine: string } | null;
  scheduler: { leader: boolean };
  round: (Partial<RoundSnapshot> & { status: string; note: string }) | null;
  machines: { online: number; active: number; total: number };
  pool: { total: number; idle: number; waiting: number };
  memoryMb: { rss: number; heapUsed: number };
}

const fmtUptime = (s: number) => `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ${Math.floor((s % 3600) / 60)}m`;

export default function System() {
  const q = useApi(() => api<Health>("GET", "/admin/health"));
  const live = useLiveConnected();
  const [round, setRound] = useState<{ r: RoundSnapshot; t: number } | null>(null);
  useLive({ round: (r, t) => setRound({ r, t }), status: () => void q.reload() }, [q.reload]);
  useEffect(() => {
    const t = window.setInterval(() => void q.reload(), 10_000);
    return () => window.clearInterval(t);
  }, [q.reload]);

  return (
    <>
      <PageHeader title="System health" sub="Refreshes every 10 seconds; connectivity and rounds update live." />
      <AsyncBlock q={q}>
        {(h) => (
          <>
            <div className="stats">
              <StatCard label="Overall" value={h.status === "healthy" ? "Healthy" : "Degraded"} tone={h.status === "healthy" ? "good" : "bad"} sub={`up ${fmtUptime(h.uptimeSeconds)}`} />
              <StatCard label="Database" value={h.database ? "Connected" : "Unreachable"} tone={h.database ? "good" : "bad"} sub={h.pendingMigrations.length ? `${h.pendingMigrations.length} pending migrations` : "migrations up to date"} />
              <StatCard label="Round scheduler" value={h.scheduler.leader ? "Leader" : "Standby"} tone={h.scheduler.leader ? "good" : "warn"} sub="one instance drives rounds" />
              <StatCard label="Round progress" value={h.round?.status ?? "—"} tone={h.round?.status === "STALLED" ? "bad" : h.round?.status === "OK" ? "good" : "muted"} sub={h.round?.note || (h.round?.phase ?? "")} />
              <StatCard label="Live dashboard feed" value={live ? "Connected" : "Disconnected"} tone={live ? "good" : "warn"} />
            </div>
            <div className="stats">
              <RoundCard round={round?.r ?? (h.round?.roundId ? (h.round as RoundSnapshot) : null)} serverTime={round?.t ?? h.serverTime} />
              <StatCard label="Terminals online" value={`${h.machines.online} / ${h.machines.active}`} sub={`${h.machines.total} registered`} tone={h.machines.online > 0 ? "good" : "muted"} />
              <StatCard label="Settings / rules" value={h.activeConfig ? `v${h.activeConfig.version} / v${h.activeConfig.ruleVersion}` : "—"} sub={h.activeConfig?.engine === "TARGET_BALANCED_V1" ? "Strategy mode (disclosed)" : "Random mode"} />
              <StatCard label="DB pool" value={`${h.pool.total - h.pool.idle} busy`} sub={`${h.pool.idle} idle · ${h.pool.waiting} waiting`} tone={h.pool.waiting > 0 ? "warn" : undefined} />
              <StatCard label="Memory" value={`${h.memoryMb.rss} MB`} sub={`heap ${h.memoryMb.heapUsed} MB`} />
            </div>
            <Card title="Notes">
              <p className="muted">There are no manual result controls. Results come only from the published engine; a stalled round retries automatically and is recorded in the server logs.</p>
            </Card>
          </>
        )}
      </AsyncBlock>
    </>
  );
}
