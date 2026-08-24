import { ReactNode } from "react";
import type { NeonColor } from "./NeonButton";

interface GameCardProps {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  color?: NeonColor;
  disabled?: boolean;
  onClick?: () => void;
}

function GameCard({ title, subtitle, icon, color = "blue", disabled = false, onClick }: GameCardProps) {
  const classes = ["game-card", `game-card--${color}`].join(" ");

  return (
    <button type="button" className={classes} onClick={onClick} disabled={disabled}>
      {icon && <span className="game-card__icon">{icon}</span>}
      <span className="game-card__title">{title}</span>
      {subtitle && <span className="game-card__subtitle">{subtitle}</span>}
    </button>
  );
}

export default GameCard;
