import { useEffect, useRef, useState } from "react";
import NeonPanel from "../../components/NeonPanel";
import horseRunningGif from "../../assets/horse_1_running.gif";
import { HORSES } from "./types";

// Must match `.race-horse-mover` width in global.css for each mode.
const HORSE_WIDTH_PX = 80;
const HORSE_WIDTH_PX_FULLSCREEN = 110;

interface RaceTrackProps {
  /** Progress percent (0-100) per horse, index 0 -> horse 1. */
  positions: number[];
  /** CSS transition duration (ms) applied to the current position change. */
  transitionMs: number;
  winningHorse: number | null;
  celebrating: boolean;
  /** Bigger horses/lanes filling the full page width while a race runs. */
  fullscreen?: boolean;
}

// Horses move purely via `transform: translateX()`, computed from the
// measured lane path width so a percent-progress value maps to pixels
// without animating any layout property.
function RaceTrack({ positions, transitionMs, winningHorse, celebrating, fullscreen = false }: RaceTrackProps) {
  const pathRef = useRef<HTMLDivElement | null>(null);
  const [pathWidth, setPathWidth] = useState(0);

  useEffect(() => {
    const el = pathRef.current;
    if (!el) return;

    const updateWidth = () => setPathWidth(el.clientWidth);
    updateWidth();

    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const horseWidthPx = fullscreen ? HORSE_WIDTH_PX_FULLSCREEN : HORSE_WIDTH_PX;
  const maxTravel = Math.max(0, pathWidth - horseWidthPx);

  return (
    <NeonPanel className={"race-track" + (fullscreen ? " race-track--fullscreen" : "")}>
      <div className="race-track__scroll">
      <div className="race-track__lanes">
        {HORSES.map((horse, index) => {
          const percent = positions[index] ?? 0;
          const translateX = (percent / 100) * maxTravel;
          const isWinner = celebrating && winningHorse === horse;

          return (
            <div className="race-lane" key={horse}>
              <span className="race-lane__badge">{horse}</span>
              <div className="race-lane__path" ref={index === 0 ? pathRef : undefined}>
                <div
                  className={"race-horse-mover" + (isWinner ? " race-horse-mover--winner" : "")}
                  style={{
                    transform: `translateX(${translateX}px)`,
                    transition: transitionMs > 0 ? `transform ${transitionMs}ms cubic-bezier(0.33, 0, 0.2, 1)` : "none",
                  }}
                >
                  <div className="race-horse">
                    <span className="race-horse__tag" aria-hidden="true">
                      {horse}
                    </span>
                    <span className="race-horse__shadow" aria-hidden="true" />
                    <img className="race-horse__img" src={horseRunningGif} alt="" draggable={false} />
                  </div>
                </div>

                {isWinner && (
                  <div
                    className="race-sparkles"
                    style={{ transform: `translateX(${translateX}px)` }}
                    aria-hidden="true"
                  >
                    <span className="race-sparkle race-sparkle--1" />
                    <span className="race-sparkle race-sparkle--2" />
                    <span className="race-sparkle race-sparkle--3" />
                    <span className="race-sparkle race-sparkle--4" />
                  </div>
                )}
              </div>
            </div>
          );
        })}
        <div className="race-track__start-line" aria-hidden="true">
          <span>START</span>
        </div>
        <div className={"race-track__finish-line" + (celebrating ? " race-track__finish-line--flash" : "")} aria-hidden="true">
          <span>FINISH</span>
        </div>
      </div>
      </div>
    </NeonPanel>
  );
}

export default RaceTrack;
