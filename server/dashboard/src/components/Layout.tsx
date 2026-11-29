import { useState, type ReactNode } from "react";
import type { User } from "../api";
import { useLiveConnected } from "../live";
import { DESKTOP_EMBED, backToHome } from "../embed";

export interface NavItem {
  path: string;
  label: string;
  roles: User["role"][];
}

// Shared shell for operator (Sprint 8) and admin (Sprint 9) screens; nav is filtered by role.
export const NAV: NavItem[] = [
  { path: "/overview", label: "Overview", roles: ["OPERATOR", "ADMIN"] },
  { path: "/machines", label: "Machines", roles: ["OPERATOR", "ADMIN"] },
  { path: "/players", label: "Players", roles: ["OPERATOR", "ADMIN"] },
  { path: "/reports", label: "Reports", roles: ["OPERATOR", "ADMIN"] },
  { path: "/licenses", label: "Licenses", roles: ["OPERATOR", "ADMIN"] },
  { path: "/rules", label: "Game rules", roles: ["OPERATOR", "ADMIN"] },
  { path: "/operators", label: "Operators & staff", roles: ["ADMIN"] },
  { path: "/config", label: "Configuration", roles: ["ADMIN"] },
  { path: "/rounds", label: "Round history", roles: ["ADMIN"] },
  { path: "/audit", label: "Audit log", roles: ["ADMIN"] },
  { path: "/system", label: "System health", roles: ["ADMIN"] },
];

export function Layout({ user, route, onLogout, children }: { user: User; route: string; onLogout: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const live = useLiveConnected();
  return (
    <div className={`shell ${open ? "shell--nav-open" : ""}`}>
      <aside className="sidebar">
        <div className="brand">
          <span className="brand__mark">GZ</span>
          <span className="brand__name">Game Zone</span>
        </div>
        <nav>
          {NAV.filter((n) => n.roles.includes(user.role)).map((n) => (
            <a key={n.path} href={`#${n.path}`} className={`nav ${route.startsWith(n.path) ? "nav--active" : ""}`} onClick={() => setOpen(false)}>
              {n.label}
            </a>
          ))}
        </nav>
        <div className="sidebar__foot">Virtual points only</div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="btn btn--ghost btn--sm topbar__menu" onClick={() => setOpen(!open)} aria-label="Menu">
            ☰
          </button>
          <div className="topbar__title">{user.role === "ADMIN" ? "Administrator" : "Operator"} dashboard</div>
          <span className={`live ${live ? "live--on" : ""}`} title={live ? "Live updates connected" : "Live updates disconnected"}>
            {live ? "Live" : "Offline"}
          </span>
          <span className="topbar__user">{user.email}</span>
          {DESKTOP_EMBED && (
            <button className="btn btn--ghost btn--sm" onClick={backToHome}>
              Back to Home
            </button>
          )}
          <button className="btn btn--ghost btn--sm" onClick={onLogout}>
            Sign out
          </button>
        </header>
        <main className="content">{children}</main>
      </div>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
    </div>
  );
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {sub && <p className="muted">{sub}</p>}
      </div>
      {actions && <div className="page-header__actions">{actions}</div>}
    </div>
  );
}
