import { useNavigate } from "react-router-dom";
import GlowText from "../../components/GlowText";
import NeonPanel from "../../components/NeonPanel";
import NeonButton from "../../components/NeonButton";

function Login() {
  const navigate = useNavigate();

  return (
    <div className="app-shell">
      <NeonPanel className="login-panel">
        <GlowText as="h1" color="purple" className="app-title">
          Game Zone
        </GlowText>
        <input className="input" type="text" placeholder="License Key" />
        <NeonButton color="purple" onClick={() => navigate("/home")}>
          Continue
        </NeonButton>
      </NeonPanel>
    </div>
  );
}

export default Login;
