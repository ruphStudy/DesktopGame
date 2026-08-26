import { ReactNode } from "react";
import type { NeonColor } from "./NeonButton";

interface GameCardProps {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  color?: NeonColor;
  disabled?: boolean;
  /** Small overlay pill, e.g. "LOCKED" for an unlicensed game. */
  badge?: string;
  onClick?: () => void;
}

function GameCard({ title, subtitle, icon, color = "blue", disabled = false, badge, onClick }: GameCardProps) {
  const classes = ["game-card", `game-card--${color}`].join(" ");

  return (
    <button type="button" className={classes} onClick={onClick} disabled={disabled}>
      {badge && <span className="game-card__badge">{badge}</span>}
      {icon && <span className="game-card__icon">{icon}</span>}
      <span className="game-card__title">{title}</span>
      {subtitle && <span className="game-card__subtitle">{subtitle}</span>}
    </button>
  );
}

export default GameCard;
