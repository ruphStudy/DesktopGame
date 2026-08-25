import NeonPanel from "../../components/NeonPanel";
import GlowText from "../../components/GlowText";

interface TimerDisplayProps {
  remainingSeconds: number;
}

function formatTime(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function TimerDisplay({ remainingSeconds }: TimerDisplayProps) {
  return (
    <NeonPanel className="stat-panel stat-panel--timer">
      <span className="stat-panel__label">Time Remaining</span>
      <GlowText as="span" color="purple" className="stat-panel__value">
        {formatTime(remainingSeconds)}
      </GlowText>
    </NeonPanel>
  );
}

export default TimerDisplay;
