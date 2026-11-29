import { useEffect, useState } from "react";
import { api, setUnauthorizedHandler, type User } from "./api";
import { Layout } from "./components/Layout";
import { Loading } from "./components/ui";
import { connectLive, disconnectLive } from "./live";
import Login from "./pages/Login";
import Machines from "./pages/Machines";
import Overview from "./pages/Overview";
import Players from "./pages/Players";
import Reports from "./pages/Reports";
import Rules from "./pages/Rules";
import Operators from "./pages/Operators";
import Config from "./pages/Config";
import Rounds from "./pages/Rounds";
import Audit from "./pages/Audit";
import System from "./pages/System";
import Licenses from "./pages/Licenses";
import { Button, Card } from "./components/ui";
import { DESKTOP_EMBED, backToHome } from "./embed";

function useHashRoute(): string {
  const read = () => window.location.hash.replace(/^#/, "") || "/overview";
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checking, setChecking] = useState(true);
  const route = useHashRoute();

  // Session recovery: the httpOnly cookie is checked server-side.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      disconnectLive();
      setUser(null);
    });
    api<{ user: User }>("GET", "/auth/me")
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (user) connectLive();
  }, [user]);

  const logout = async () => {
    await api("POST", "/auth/logout").catch(() => undefined);
    disconnectLive();
    setUser(null);
  };

  if (checking) return <Loading label="Checking session…" />;
  if (!user) return <Login onLogin={setUser} />;
  // Desktop app: operator accounts only. Admin tools stay in the central admin console.
  if (DESKTOP_EMBED && user.role !== "OPERATOR") {
    return (
      <div className="login">
        <Card title="Operator accounts only">
          <p>Administrator accounts cannot use the Operator Dashboard inside the game app. Use the central admin console instead.</p>
          <div className="modal__row">
            <Button onClick={() => void logout()}>Sign out</Button>
            <Button variant="ghost" onClick={backToHome}>Back to Home</Button>
          </div>
        </Card>
      </div>
    );
  }

  const [, section, param] = route.split("/");
  let page;
  switch (section) {
    case "machines":
      page = <Machines user={user} machineId={param ?? null} />;
      break;
    case "players":
      page = <Players user={user} />;
      break;
    case "reports":
      page = <Reports user={user} />;
      break;
    case "rules":
      page = <Rules />;
      break;
    case "licenses":
      page = <Licenses user={user} />;
      break;
    case "operators":
    case "config":
    case "rounds":
    case "audit":
    case "system": {
      // Admin-only screens; the API enforces this too (403 for operators).
      const admin: Record<string, JSX.Element> = { operators: <Operators />, config: <Config />, rounds: <Rounds />, audit: <Audit />, system: <System /> };
      page = user.role === "ADMIN" ? admin[section] : <Card>This page is available to administrators only.</Card>;
      break;
    }
    default:
      page = <Overview user={user} />;
  }
  return (
    <Layout user={user} route={route} onLogout={() => void logout()}>
      {page}
    </Layout>
  );
}
