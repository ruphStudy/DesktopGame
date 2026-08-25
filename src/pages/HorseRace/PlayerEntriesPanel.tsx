import NeonPanel from "../../components/NeonPanel";
import NeonButton from "../../components/NeonButton";
import RoundSummary from "./RoundSummary";
import type { HorseRaceEntry } from "./types";
import type { RoundStatus } from "../../game-engine/types/gameTypes";

interface PlayerEntriesPanelProps {
  entries: HorseRaceEntry[];
  roundStatus: RoundStatus;
  onRemove: (id: string) => void;
  onClear: () => void;
}

function PlayerEntriesPanel({ entries, roundStatus, onRemove, onClear }: PlayerEntriesPanelProps) {
  const canEdit = roundStatus === "OPEN";

  return (
    <NeonPanel className="entries-panel">
      <div className="entries-panel__top">
        <RoundSummary entries={entries} />
        <NeonButton
          color="pink"
          className="entries-panel__clear-btn"
          onClick={onClear}
          disabled={!canEdit || entries.length === 0}
        >
          Clear Entries
        </NeonButton>
      </div>

      <div className="entries-panel__header">
        <span>Player</span>
        <span>Horse</span>
        <span>Points</span>
        <span>Action</span>
      </div>
      <div className="entries-panel__body">
        {entries.length === 0 ? (
          <p className="entries-panel__empty">No entries yet.</p>
        ) : (
          entries.map((entry) => (
            <div className="entries-panel__row" key={entry.id}>
              <span>{entry.playerName}</span>
              <span>{entry.horse}</span>
              <span>{entry.points}</span>
              <button
                type="button"
                className="entries-panel__remove-btn"
                onClick={() => onRemove(entry.id)}
                disabled={!canEdit}
                aria-label={`Remove ${entry.playerName}`}
              >
                ✕
              </button>
            </div>
          ))
        )}
      </div>
    </NeonPanel>
  );
}

export default PlayerEntriesPanel;
