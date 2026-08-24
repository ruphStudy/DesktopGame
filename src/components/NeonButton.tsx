import { ButtonHTMLAttributes } from "react";

export type NeonColor = "blue" | "purple" | "pink" | "orange" | "gold";

interface NeonButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  color?: NeonColor;
}

function NeonButton({ color = "blue", className, ...props }: NeonButtonProps) {
  const classes = ["neon-btn", `neon-btn--${color}`, className]
    .filter(Boolean)
    .join(" ");

  return <button type="button" className={classes} {...props} />;
}

export default NeonButton;
