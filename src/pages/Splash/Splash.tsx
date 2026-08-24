import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";

const SPLASH_DELAY_MS = 1500;

function Splash() {
  const navigate = useNavigate();

  useEffect(() => {
    const timer = setTimeout(() => navigate("/login"), SPLASH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [navigate]);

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
