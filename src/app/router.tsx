import { HashRouter, Routes, Route } from "react-router-dom";
import Splash from "../pages/Splash/Splash";
import Login from "../pages/Login/Login";
import Home from "../pages/Home/Home";
import Spinner from "../pages/Spinner/Spinner";
import HorseRace from "../pages/HorseRace/HorseRace";
import LuckyCard from "../pages/LuckyCard/LuckyCard";
import Settings from "../pages/Settings/Settings";

function AppRouter() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Splash />} />
        <Route path="/login" element={<Login />} />
        <Route path="/home" element={<Home />} />
        <Route path="/games/spinner" element={<Spinner />} />
        <Route path="/games/horse-racing" element={<HorseRace />} />
        <Route path="/games/lucky-card" element={<LuckyCard />} />
        <Route path="/settings" element={<Settings />} />
      </Routes>
    </HashRouter>
  );
}

export default AppRouter;
