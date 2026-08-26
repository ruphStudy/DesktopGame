import { HashRouter, Routes, Route } from "react-router-dom";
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

function AppRouter() {
  return (
    <LicenseProvider>
      <HashRouter>
        <Routes>
          <Route path="/" element={<Splash />} />
          <Route path="/login" element={<Login />} />
          <Route element={<LicenseGate />}>
            <Route path="/home" element={<Home />} />
            <Route path="/settings" element={<Settings />} />
            <Route element={<GameAccessGate gameType="SPINNER" />}>
              <Route path="/games/spinner" element={<Spinner />} />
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
