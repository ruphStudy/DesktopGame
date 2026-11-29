import { lazy, Suspense } from "react";
import { HashRouter, Routes, Route } from "react-router-dom";
import { isOnlineMode } from "../online/mode";
import { UI_PREVIEW } from "../online/preview";
import Splash from "../pages/Splash/Splash";
import Login from "../pages/Login/Login";
import Home from "../pages/Home/Home";
import Spinner from "../pages/Spinner/Spinner";
import HorseRace from "../pages/HorseRace/HorseRace";
import LuckyCard from "../pages/LuckyCard/LuckyCard";
import Settings from "../pages/Settings/Settings";
import LicenseGate from "./LicenseGate";
import GameAccessGate from "./GameAccessGate";
import { LicenseProvider } from "./LicenseContext";

// Online mode (VITE_GAME_MODE=online) swaps only the Spinner and Settings screens; offline is the default.
// Lazy-loaded so offline builds never execute online code.
const ONLINE = isOnlineMode();
const OnlineSpinner = lazy(() => import("../pages/Spinner/online/OnlineSpinner"));
const OnlineSettings = lazy(() => import("../pages/Settings/OnlineSettings"));
const online = (node: JSX.Element) => <Suspense fallback={null}>{node}</Suspense>;
// Dev-only UI preview (see src/online/preview.ts): constant-false in builds, so this import is dropped.
const PreviewSpinner = UI_PREVIEW ? lazy(() => import("../pages/Spinner/online/preview/PreviewSpinner")) : null;

function AppRouter() {
  if (PreviewSpinner) {
    return (
      <HashRouter>
        <Routes>
          <Route path="*" element={online(<PreviewSpinner />)} />
        </Routes>
      </HashRouter>
    );
  }
  return (
    <LicenseProvider>
      <HashRouter>
        <Routes>
          <Route path="/" element={<Splash />} />
          <Route path="/login" element={<Login />} />
          <Route element={<LicenseGate />}>
            <Route path="/home" element={<Home />} />
            <Route path="/settings" element={ONLINE ? online(<OnlineSettings />) : <Settings />} />
            <Route element={<GameAccessGate gameType="SPINNER" />}>
              <Route path="/games/spinner" element={ONLINE ? online(<OnlineSpinner />) : <Spinner />} />
            </Route>
            <Route element={<GameAccessGate gameType="HORSE_RACING" />}>
              <Route path="/games/horse-racing" element={<HorseRace />} />
            </Route>
            <Route element={<GameAccessGate gameType="LUCKY_CARD" />}>
              <Route path="/games/lucky-card" element={<LuckyCard />} />
            </Route>
          </Route>
        </Routes>
      </HashRouter>
    </LicenseProvider>
  );
}

export default AppRouter;
