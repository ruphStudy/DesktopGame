import NeonPanel from "../../components/NeonPanel";
import { CARDS } from "./types";

interface LuckyCardTableProps {
  selected: number | null;
  onSelect: (value: number) => void;
  disabled?: boolean;
  /** Per-card CSS transform (index 0-9), driven by the shuffle plan. */
  cardTransforms: string[];
  /** CSS transition duration (ms) applied to the current transform change. */
  transitionMs: number;
  winningCard: number | null;
  /** True only for the ~2-4s celebration window right after reveal — drives
   * the pulsing glow + sparkle burst; the base flip/highlight stays after
   * this settles back to false. */
  celebrating?: boolean;
}

// Each card's `.lucky-card__inner` is a 3D flip scaffold (front + back
// faces, `transform-style: preserve-3d`). During the shuffle it's driven by
// `cardTransforms` (translate/rotate/scale only); once `winningCard` is set
// that one card's transform switches to `rotateY(180deg)` to flip it, while
// the rest are visually de-emphasized and stay face-down.
function LuckyCardTable({
  selected,
  onSelect,
  disabled = false,
  cardTransforms,
  transitionMs,
  winningCard,
  celebrating = false,
}: LuckyCardTableProps) {
  return (
    <NeonPanel className="lucky-card-table">
      <div className="lucky-card-grid">
        {CARDS.map((card) => {
          const isWinner = winningCard === card;
          const isDimmed = winningCard !== null && !isWinner;
          const isCelebrating = celebrating && isWinner;
          const transform = isWinner ? "rotateY(180deg)" : cardTransforms[card] ?? "none";

          return (
            <button
              type="button"
              key={card}
              className={
                "lucky-card" +
                (selected === card ? " lucky-card--selected" : "") +
                (isWinner ? " lucky-card--winner" : "") +
                (isDimmed ? " lucky-card--dimmed" : "") +
                (isCelebrating ? " lucky-card--celebrating" : "")
              }
              onClick={() => onSelect(card)}
              disabled={disabled}
              aria-label={`Select card ${card}`}
              aria-pressed={selected === card}
            >
              <div
                className="lucky-card__inner"
                style={{
                  transform,
                  transition: transitionMs > 0 ? `transform ${transitionMs}ms ease-in-out` : "none",
                }}
              >
                <div className="lucky-card__face lucky-card__face--back">
                  <span className="lucky-card__suit" aria-hidden="true">
                    ♠
                  </span>
                  <span className="lucky-card__number">{card}</span>
                  <span className="lucky-card__suit lucky-card__suit--bottom" aria-hidden="true">
                    ♠
                  </span>
                </div>
                <div className="lucky-card__face lucky-card__face--front" aria-hidden="true">
                  {isWinner && <span className="lucky-card__front-number">{card}</span>}
                </div>
              </div>

              {isCelebrating && (
                <div className="lucky-card-sparkles" aria-hidden="true">
                  <span className="lucky-card-sparkle lucky-card-sparkle--1" />
                  <span className="lucky-card-sparkle lucky-card-sparkle--2" />
                  <span className="lucky-card-sparkle lucky-card-sparkle--3" />
                  <span className="lucky-card-sparkle lucky-card-sparkle--4" />
                </div>
              )}
            </button>
          );
        })}
      </div>
    </NeonPanel>
  );
}

export default LuckyCardTable;
