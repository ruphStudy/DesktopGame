import { HTMLAttributes } from "react";

type NeonPanelProps = HTMLAttributes<HTMLDivElement>;

function NeonPanel({ className, children, ...props }: NeonPanelProps) {
  const classes = ["neon-panel", className].filter(Boolean).join(" ");

  return (
    <div className={classes} {...props}>
      {children}
    </div>
  );
}

export default NeonPanel;
