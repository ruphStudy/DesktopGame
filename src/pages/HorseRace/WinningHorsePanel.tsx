import NeonPanel from "../../components/NeonPanel";
import GlowText from "../../components/GlowText";
import type { GameWinner } from "../../game-engine/types/gameTypes";

interface WinningHorsePanelProps {
  value: number | null;
  winners: GameWinner[];
  winMultiplier: number;
  celebrating: boolean;
  canStartNewRace: boolean;
  onNewRace: () => void;
}

function WinningHorsePanel({
  value,
  winners,
  winMultiplier,
  celebrating,
  canStartNewRace,
  onNewRace,
}: WinningHorsePanelProps) {
  const showResult = value !== null;

  return (
    <NeonPanel
      className={
        "stat-panel stat-panel--winning" +
        (showResult ? " stat-panel--result" : "") +
        (celebrating ? " stat-panel--celebrate" : "")
      }
    >
      <span className="stat-panel__label">Winning Horse</span>
      <GlowText
        as="span"
        color="gold"
        className={"stat-panel__value" + (celebrating ? " stat-panel__value--celebrate" : "")}
      >
        {value === null ? "—" : value}
      </GlowText>

      {showResult &&
        (winners.length > 0 ? (
          <div className="stat-panel__winners">
            {winners.map((winner) => (
              <div className="stat-panel__winner-row" key={winner.entryId}>
                <span>{winner.playerName}</span>
                <span>
                  {winner.points} × {winMultiplier} = {winner.winningPoints}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stat-panel__no-winner">NO WINNER THIS ROUND</p>
        ))}

      {canStartNewRace && (
        <button type="button" className="stat-panel__new-round-btn" onClick={onNewRace}>
          New Race
        </button>
      )}
    </NeonPanel>
  );
}

export default WinningHorsePanel;
