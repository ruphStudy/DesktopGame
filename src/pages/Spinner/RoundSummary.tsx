import type { SpinnerEntry, WinnerResult } from "./types";

interface RoundSummaryProps {
  entries: SpinnerEntry[];
  winners?: WinnerResult[];
}

function RoundSummary({ entries, winners }: RoundSummaryProps) {
  const totalPoints = entries.reduce((sum, entry) => sum + entry.points, 0);

  const pointsByNumber = new Map<number, number>();
  entries.forEach((entry) => {
    pointsByNumber.set(entry.number, (pointsByNumber.get(entry.number) ?? 0) + entry.points);
  });
  const breakdown = Array.from(pointsByNumber.entries()).sort((a, b) => a[0] - b[0]);

  const totalWinningPoints = winners ? winners.reduce((sum, winner) => sum + winner.winningPoints, 0) : 0;

  return (
    <div className="round-summary">
      <div className="round-summary__totals">
        <span>Entries: {entries.length}</span>
        <span>Total Points: {totalPoints}</span>
        {winners && (
          <>
            <span>Winner Count: {winners.length}</span>
            <span>Total Winning Points: {totalWinningPoints}</span>
          </>
        )}
      </div>
      {breakdown.length > 0 && (
        <div className="round-summary__breakdown">
          {breakdown.map(([number, points]) => (
            <span key={number} className="round-summary__chip">
              #{number} → {points} pts
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default RoundSummary;
