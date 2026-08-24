import { ElementType, HTMLAttributes, ReactNode } from "react";
import type { NeonColor } from "./NeonButton";

interface GlowTextProps extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  color?: NeonColor;
  as?: ElementType;
}

function GlowText({ children, color = "blue", as: Tag = "span", className, ...props }: GlowTextProps) {
  const classes = ["glow-text", `glow-text--${color}`, className]
    .filter(Boolean)
    .join(" ");

  return (
    <Tag className={classes} {...props}>
      {children}
    </Tag>
  );
}

export default GlowText;
