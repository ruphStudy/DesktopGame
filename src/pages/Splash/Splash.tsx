import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import { useLicense } from "../../app/LicenseContext";

const SPLASH_DELAY_MS = 1500;

function Splash() {
  const navigate = useNavigate();
  const { state } = useLicense();
  const [delayElapsed, setDelayElapsed] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setDelayElapsed(true), SPLASH_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!delayElapsed || state.status === "checking") return;
    // Reads the single shared LicenseContext (already fetched on app start)
    // instead of running its own separate license check.
    navigate(state.status === "invalid" ? "/login" : "/home", { replace: true });
  }, [delayElapsed, state.status, navigate]);

  return (
    <div className="app-shell">
      <GlowText as="h1" color="blue" className="app-title">
        GAME ZONE
      </GlowText>
      <p className="app-subtitle">Desktop Game Platform</p>
    </div>
  );
}

export default Splash;
