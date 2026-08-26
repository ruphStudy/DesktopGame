import type { LuckyCardEntry } from "./types";

interface RoundSummaryProps {
  entries: LuckyCardEntry[];
}

function RoundSummary({ entries }: RoundSummaryProps) {
  const totalPoints = entries.reduce((sum, entry) => sum + entry.points, 0);

  const pointsByCard = new Map<number, number>();
  entries.forEach((entry) => {
    pointsByCard.set(entry.card, (pointsByCard.get(entry.card) ?? 0) + entry.points);
  });
  const breakdown = Array.from(pointsByCard.entries()).sort((a, b) => a[0] - b[0]);

  return (
    <div className="round-summary">
      <div className="round-summary__totals">
        <span>Entries: {entries.length}</span>
        <span>Total Points: {totalPoints}</span>
      </div>
      {breakdown.length > 0 && (
        <div className="round-summary__breakdown">
          {breakdown.map(([card, points]) => (
            <span key={card} className="round-summary__chip">
              #{card} → {points} pts
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default RoundSummary;
