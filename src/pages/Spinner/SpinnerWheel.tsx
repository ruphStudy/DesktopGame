import { SEGMENT_COUNT, SEGMENT_ANGLE, getSegmentMidAngle } from "./wheelGeometry";

// Deliberately vivid/varied — a classic rainbow prize wheel, not a
// monochrome gold treatment (segment order/geometry is unaffected).
const SEGMENT_COLORS = ["red", "purple", "blue", "cyan", "green", "orange", "pink", "yellow"] as const;

interface SpinnerWheelProps {
  rotation: number;
  spinning: boolean;
  spinDurationMs: number;
  winningNumber: number | null;
  celebrating: boolean;
  hasWinner: boolean;
  onSpinEnd: () => void;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const angleRad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(angleRad), y: cy + r * Math.sin(angleRad) };
}

function describeSlice(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  return `M ${cx} ${cy} L ${start.x} ${start.y} A ${r} ${r} 0 0 0 ${end.x} ${end.y} Z`;
}

const SIZE = 400;
const CENTER = SIZE / 2;
const OUTER_RADIUS = 186;
const NUMBER_RADIUS = 148;
const RIM_LIGHT_COUNT = 10;

const RIM_LIGHTS = Array.from({ length: RIM_LIGHT_COUNT }, (_, i) =>
  polarToCartesian(CENTER, CENTER, OUTER_RADIUS + 6, i * (360 / RIM_LIGHT_COUNT)),
);

const SEGMENTS = Array.from({ length: SEGMENT_COUNT }, (_, i) => {
  const startAngle = i * SEGMENT_ANGLE;
  const endAngle = startAngle + SEGMENT_ANGLE;
  const midAngle = getSegmentMidAngle(i);
  return {
    number: i,
    color: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
    path: describeSlice(CENTER, CENTER, OUTER_RADIUS, startAngle, endAngle),
    midAngle,
    labelPos: polarToCartesian(CENTER, CENTER, NUMBER_RADIUS, midAngle),
  };
});

function SpinnerWheel({
  rotation,
  spinning,
  spinDurationMs,
  winningNumber,
  celebrating,
  hasWinner,
  onSpinEnd,
}: SpinnerWheelProps) {
  return (
    <div
      className={
        "spinner-wheel-wrap" +
        (spinning ? " spinner-wheel-wrap--spinning" : "") +
        (celebrating ? " spinner-wheel-wrap--celebrating" : "")
      }
    >
      <div
        className={"spinner-wheel-pointer" + (spinning ? " spinner-wheel-pointer--active" : "")}
        aria-hidden="true"
      />
      {celebrating && hasWinner && (
        <div className="spinner-confetti" aria-hidden="true">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className={`spinner-confetti__slot spinner-confetti__slot--${i}`}>
              <span className="spinner-confetti__spark" />
            </div>
          ))}
        </div>
      )}
      <svg
        className="spinner-wheel"
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="img"
        aria-label="Spinner wheel with numbers 0 to 9"
      >
        <defs>
          <linearGradient id="spinnerRimGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#fff7d1" />
            <stop offset="25%" stopColor="#ffd700" />
            <stop offset="50%" stopColor="#ffb300" />
            <stop offset="75%" stopColor="#ff8a00" />
            <stop offset="100%" stopColor="#fff7d1" />
          </linearGradient>
          <radialGradient id="spinnerHubGradient" cx="50%" cy="32%" r="65%">
            <stop offset="0%" stopColor="#fff7d1" />
            <stop offset="45%" stopColor="#ffd700" />
            <stop offset="100%" stopColor="#f5a400" />
          </radialGradient>
          <radialGradient id="spinnerBadgeGradient" cx="50%" cy="32%" r="70%">
            <stop offset="0%" stopColor="#fff7d1" />
            <stop offset="55%" stopColor="#ffd700" />
            <stop offset="100%" stopColor="#f5a400" />
          </radialGradient>
        </defs>

        <circle cx={CENTER} cy={CENTER} r={OUTER_RADIUS + 6} className="spinner-wheel__rim" />
        <circle cx={CENTER} cy={CENTER} r={OUTER_RADIUS + 1} className="spinner-wheel__inner-ring" />
        <circle cx={CENTER} cy={CENTER} r={OUTER_RADIUS} className="spinner-wheel__base" />
        <g className="spinner-wheel__lights">
          {RIM_LIGHTS.map((pos, i) => (
            <circle key={i} cx={pos.x} cy={pos.y} r={4} className="spinner-wheel__light" />
          ))}
        </g>

        <g
          style={{
            transform: `rotate(${rotation}deg)`,
            transformOrigin: "50% 50%",
            transition: `transform ${spinDurationMs}ms cubic-bezier(0.12, 0.67, 0.1, 1)`,
          }}
          onTransitionEnd={(e) => {
            if (e.propertyName === "transform") onSpinEnd();
          }}
        >
          {SEGMENTS.map((seg) => (
            <path
              key={seg.number}
              d={seg.path}
              className={
                `spinner-wheel__segment spinner-wheel__segment--${seg.color}` +
                (!spinning && winningNumber === seg.number ? " spinner-wheel__segment--winner" : "") +
                (!spinning && celebrating && winningNumber === seg.number
                  ? " spinner-wheel__segment--celebrate"
                  : "")
              }
            />
          ))}
          {SEGMENTS.map((seg) => (
            <text
              key={`label-${seg.number}`}
              x={seg.labelPos.x}
              y={seg.labelPos.y}
              className="spinner-wheel__label"
              transform={`rotate(${seg.midAngle}, ${seg.labelPos.x}, ${seg.labelPos.y})`}
            >
              {seg.number}
            </text>
          ))}
          <circle cx={CENTER} cy={CENTER} r={44} className="spinner-wheel__hub" />
        </g>

        <circle cx={CENTER} cy={CENTER} r={28} className="spinner-wheel__badge" />
        <text x={CENTER} y={CENTER + 5} className="spinner-wheel__badge-label">
          SPIN
        </text>
      </svg>
    </div>
  );
}

export default SpinnerWheel;
