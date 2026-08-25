import NeonPanel from "../../components/NeonPanel";
import NeonButton from "../../components/NeonButton";
import type { SpinnerRoundHistory } from "./types";

interface HistoryPanelProps {
  history: SpinnerRoundHistory[];
  onClose: () => void;
  onClear: () => void;
}

function HistoryPanel({ history, onClose, onClear }: HistoryPanelProps) {
  return (
    <div className="history-overlay" role="dialog" aria-label="Recent round history">
      <div className="history-overlay__backdrop" onClick={onClose} />
      <NeonPanel className="history-panel">
        <div className="history-panel__header">
          <span className="history-panel__title">History</span>
          <div className="history-panel__actions">
            <NeonButton
              color="pink"
              className="home__action-btn"
              onClick={onClear}
              disabled={history.length === 0}
            >
              Clear History
            </NeonButton>
            <NeonButton color="blue" className="home__action-btn" onClick={onClose}>
              Close
            </NeonButton>
          </div>
        </div>

        {history.length === 0 ? (
          <p className="history-panel__empty">No completed rounds yet.</p>
        ) : (
          <>
            <div className="history-panel__row history-panel__row--head">
              <span>#</span>
              <span>Result</span>
              <span>Entries</span>
              <span>Winners</span>
              <span>Won Pts</span>
            </div>
            <div className="history-panel__body">
              {history.map((round, index) => (
                <div className="history-panel__row" key={round.id}>
                  <span>{index + 1}</span>
                  <span>{round.winningSelection}</span>
                  <span>{round.totalEntries}</span>
                  <span>{round.winnerCount}</span>
                  <span>{round.totalWinningPoints}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </NeonPanel>
    </div>
  );
}

export default HistoryPanel;
