import { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import GlowText from "./GlowText";
import NeonButton from "./NeonButton";
import type { NeonColor } from "./NeonButton";

interface GamePageLayoutProps {
  title: string;
  color?: NeonColor;
  children?: ReactNode;
}

function GamePageLayout({ title, color = "blue", children }: GamePageLayoutProps) {
  const navigate = useNavigate();

  return (
    <div className="app-shell">
      <GlowText as="h1" color={color} className="app-title">
        {title}
      </GlowText>
      {children}
      <NeonButton color={color} onClick={() => navigate("/home")}>
        Back
      </NeonButton>
    </div>
  );
}

export default GamePageLayout;
