import NeonPanel from "../../components/NeonPanel";
import GlowText from "../../components/GlowText";
import { WIN_MULTIPLIER } from "./types";
import type { WinnerResult } from "./types";

interface WinningNumberPanelProps {
  value: number | null;
  winners: WinnerResult[];
  celebrating: boolean;
  canStartNewRound: boolean;
  onNewRound: () => void;
}

function WinningNumberPanel({
  value,
  winners,
  celebrating,
  canStartNewRound,
  onNewRound,
}: WinningNumberPanelProps) {
  const showResult = value !== null;

  return (
    <NeonPanel
      className={
        "stat-panel stat-panel--winning" +
        (showResult ? " stat-panel--result" : "") +
        (celebrating ? " stat-panel--celebrate" : "")
      }
    >
      <span className="stat-panel__label">Winning Number</span>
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
                  {winner.points} × {WIN_MULTIPLIER} = {winner.winningPoints}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="stat-panel__no-winner">No Winner This Round</p>
        ))}

      {canStartNewRound && (
        <button type="button" className="stat-panel__new-round-btn" onClick={onNewRound}>
          New Round
        </button>
      )}
    </NeonPanel>
  );
}

export default WinningNumberPanel;
