import type { HorseRaceEntry } from "./types";

interface RoundSummaryProps {
  entries: HorseRaceEntry[];
}

function RoundSummary({ entries }: RoundSummaryProps) {
  const totalPoints = entries.reduce((sum, entry) => sum + entry.points, 0);

  const pointsByHorse = new Map<number, number>();
  entries.forEach((entry) => {
    pointsByHorse.set(entry.horse, (pointsByHorse.get(entry.horse) ?? 0) + entry.points);
  });
  const breakdown = Array.from(pointsByHorse.entries()).sort((a, b) => a[0] - b[0]);

  return (
    <div className="round-summary">
      <div className="round-summary__totals">
        <span>Entries: {entries.length}</span>
        <span>Total Points: {totalPoints}</span>
      </div>
      {breakdown.length > 0 && (
        <div className="round-summary__breakdown">
          {breakdown.map(([horse, points]) => (
            <span key={horse} className="round-summary__chip">
              #{horse} → {points} pts
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default RoundSummary;
