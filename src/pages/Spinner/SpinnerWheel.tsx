import { SEGMENT_COUNT, SEGMENT_ANGLE, getSegmentMidAngle } from "./wheelGeometry";

// Alternating gold/bronze, matching the reference jackpot wheel — a pure
// color choice, does not affect segment order/geometry/rotation math.
const SEGMENT_COLORS = ["gold", "bronze"] as const;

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

function buildStarPath(cx: number, cy: number, outerR: number, innerR: number, points: number): string {
  const step = Math.PI / points;
  let d = "";
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const angle = i * step - Math.PI / 2;
    const x = cx + r * Math.cos(angle);
    const y = cy + r * Math.sin(angle);
    d += `${i === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)} `;
  }
  return `${d}Z`;
}

const SIZE = 400;
const CENTER = SIZE / 2;

// Segment disc.
const OUTER_RADIUS = 155;
const NUMBER_RADIUS = 120;

// Rim layers, outside-in from the wheel's outer edge.
const OUTER_BEVEL_RADIUS = 190;
const RIM_LIGHT_RADIUS = 181;
const MAIN_RIM_RADIUS = 170;
const RIVET_RADIUS = 170;
const PINSTRIPE_OUTER_RADIUS = OUTER_RADIUS + 6;
const INNER_RING_RADIUS = OUTER_RADIUS + 2;

const RIM_LIGHT_COUNT = 16;
const RIVET_COUNT = 24;

const RIM_LIGHTS = Array.from({ length: RIM_LIGHT_COUNT }, (_, i) =>
  polarToCartesian(CENTER, CENTER, RIM_LIGHT_RADIUS, i * (360 / RIM_LIGHT_COUNT)),
);

const RIVETS = Array.from({ length: RIVET_COUNT }, (_, i) =>
  polarToCartesian(CENTER, CENTER, RIVET_RADIUS, i * (360 / RIVET_COUNT) + 360 / RIVET_COUNT / 2),
);

const SEGMENTS = Array.from({ length: SEGMENT_COUNT }, (_, i) => {
  const startAngle = i * SEGMENT_ANGLE;
  const endAngle = startAngle + SEGMENT_ANGLE;
  const midAngle = getSegmentMidAngle(i);
  return {
    // Wedge position stays 0-indexed (i); the displayed/comparable number
    // is the 1-indexed label (1-10).
    number: i + 1,
    color: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
    path: describeSlice(CENTER, CENTER, OUTER_RADIUS, startAngle, endAngle),
    midAngle,
    labelPos: polarToCartesian(CENTER, CENTER, NUMBER_RADIUS, midAngle),
  };
});

const STAR_PATH = buildStarPath(CENTER, CENTER, 19, 8, 5);

// Fixed (non-rotating) decorative sparkle glyphs scattered around the wheel face.
const WHEEL_SPARKLES = [
  { x: CENTER - 118, y: CENTER - 120, size: 14, delay: "0s" },
  { x: CENTER + 110, y: CENTER - 90, size: 10, delay: "0.9s" },
  { x: CENTER - 90, y: CENTER + 130, size: 11, delay: "1.6s" },
  { x: CENTER + 125, y: CENTER + 105, size: 9, delay: "2.3s" },
  { x: CENTER + 4, y: CENTER - 62, size: 8, delay: "1.1s" },
  { x: CENTER - 46, y: CENTER + 44, size: 7, delay: "2.7s" },
];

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
      >
        <span className="spinner-wheel-pointer__bead spinner-wheel-pointer__bead--left" />
        <span className="spinner-wheel-pointer__bead spinner-wheel-pointer__bead--right" />
        <span className="spinner-wheel-pointer__gem">
          <span className="spinner-wheel-pointer__gem-shine" />
        </span>
      </div>

      {WHEEL_SPARKLES.map((s, i) => (
        <span
          key={i}
          className="wheel-sparkle"
          style={{ left: `${(s.x / SIZE) * 100}%`, top: `${(s.y / SIZE) * 100}%`, fontSize: s.size, animationDelay: s.delay }}
          aria-hidden="true"
        >
          ✦
        </span>
      ))}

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
        aria-label="Spinner wheel with numbers 1 to 10"
      >
        <defs>
          <linearGradient id="spinnerRimGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#fffbe8" />
            <stop offset="12%" stopColor="#ffe873" />
            <stop offset="28%" stopColor="#ffc400" />
            <stop offset="42%" stopColor="#a86a00" />
            <stop offset="52%" stopColor="#ffe873" />
            <stop offset="66%" stopColor="#ffc400" />
            <stop offset="80%" stopColor="#8a5a00" />
            <stop offset="92%" stopColor="#ffe873" />
            <stop offset="100%" stopColor="#fffbe8" />
          </linearGradient>
          <linearGradient id="spinnerSegmentGoldGradient" x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stopColor="#fffbe8" />
            <stop offset="22%" stopColor="#ffe873" />
            <stop offset="48%" stopColor="#ffc400" />
            <stop offset="74%" stopColor="#c98600" />
            <stop offset="100%" stopColor="#7a4e00" />
          </linearGradient>
          <linearGradient id="spinnerSegmentBronzeGradient" x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stopColor="#9c7638" />
            <stop offset="26%" stopColor="#5c3c14" />
            <stop offset="58%" stopColor="#2e1c08" />
            <stop offset="100%" stopColor="#120a02" />
          </linearGradient>
          <linearGradient id="spinnerNumberGradient" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#fffdf0" />
            <stop offset="40%" stopColor="#ffe76a" />
            <stop offset="100%" stopColor="#c98a00" />
          </linearGradient>
          <radialGradient id="spinnerHubGradient" cx="50%" cy="32%" r="65%">
            <stop offset="0%" stopColor="#fff7d1" />
            <stop offset="45%" stopColor="#ffd700" />
            <stop offset="100%" stopColor="#f5a400" />
          </radialGradient>
          <radialGradient id="spinnerMedallionOuterGradient" cx="42%" cy="28%" r="75%">
            <stop offset="0%" stopColor="#fffbe8" />
            <stop offset="35%" stopColor="#ffd700" />
            <stop offset="70%" stopColor="#c98600" />
            <stop offset="100%" stopColor="#6b4500" />
          </radialGradient>
          <radialGradient id="spinnerMedallionInnerGradient" cx="42%" cy="28%" r="75%">
            <stop offset="0%" stopColor="#fff3b0" />
            <stop offset="55%" stopColor="#ffb300" />
            <stop offset="100%" stopColor="#8a5600" />
          </radialGradient>
        </defs>

        {/* Layer 1: outermost dark bevel edge. */}
        <circle cx={CENTER} cy={CENTER} r={OUTER_BEVEL_RADIUS} className="spinner-wheel__outer-bevel" />

        {/* Layer 2: bright bulb ring, mounted on the fixed frame. */}
        <g className="spinner-wheel__lights">
          {RIM_LIGHTS.map((pos, i) => (
            <circle
              key={i}
              cx={pos.x}
              cy={pos.y}
              r={5.5}
              className={"spinner-wheel__light" + (i % 2 === 0 ? " spinner-wheel__light--a" : " spinner-wheel__light--b")}
            />
          ))}
        </g>

        {/* Layer 3: thick metallic gold rim band. */}
        <circle cx={CENTER} cy={CENTER} r={MAIN_RIM_RADIUS} className="spinner-wheel__rim" />

        {/* Layer 4: small dark rivets inset within the rim band. */}
        <g className="spinner-wheel__rivets">
          {RIVETS.map((pos, i) => (
            <circle key={i} cx={pos.x} cy={pos.y} r={2} />
          ))}
        </g>

        {/* Layer 5: thin maroon pinstripe accent. */}
        <circle cx={CENTER} cy={CENTER} r={PINSTRIPE_OUTER_RADIUS} className="spinner-wheel__pinstripe" />

        {/* Layer 6: cream bevel highlight, then the segment disc itself. */}
        <circle cx={CENTER} cy={CENTER} r={INNER_RING_RADIUS} className="spinner-wheel__inner-ring" />
        <circle cx={CENTER} cy={CENTER} r={OUTER_RADIUS} className="spinner-wheel__base" />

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
            <g key={`label-${seg.number}`} transform={`rotate(${seg.midAngle}, ${seg.labelPos.x}, ${seg.labelPos.y})`}>
              <text x={seg.labelPos.x + 2} y={seg.labelPos.y + 3} className="spinner-wheel__label-shadow">
                {seg.number}
              </text>
              <text x={seg.labelPos.x} y={seg.labelPos.y} className="spinner-wheel__label">
                {seg.number}
              </text>
            </g>
          ))}
          <circle cx={CENTER} cy={CENTER} r={40} className="spinner-wheel__hub" />
        </g>

        {/* Fixed (non-rotating) premium center medallion: layered gold rings, a
            maroon pinstripe, a star emblem, laurel-leaf accents and shine. */}
        <circle cx={CENTER} cy={CENTER} r={38} className="spinner-wheel__medallion-outer" />
        <circle cx={CENTER} cy={CENTER} r={33} className="spinner-wheel__medallion-pinstripe" />
        <circle cx={CENTER} cy={CENTER} r={29} className="spinner-wheel__medallion-ring" />
        <circle cx={CENTER} cy={CENTER} r={24} className="spinner-wheel__medallion-inner" />
        <g className="spinner-wheel__medallion-leaves" aria-hidden="true">
          <ellipse cx={CENTER - 17} cy={CENTER + 12} rx={8} ry={2.6} transform={`rotate(-30 ${CENTER - 17} ${CENTER + 12})`} />
          <ellipse cx={CENTER - 22} cy={CENTER + 6} rx={6} ry={2} transform={`rotate(-55 ${CENTER - 22} ${CENTER + 6})`} />
          <ellipse cx={CENTER + 17} cy={CENTER + 12} rx={8} ry={2.6} transform={`rotate(30 ${CENTER + 17} ${CENTER + 12})`} />
          <ellipse cx={CENTER + 22} cy={CENTER + 6} rx={6} ry={2} transform={`rotate(55 ${CENTER + 22} ${CENTER + 6})`} />
        </g>
        <path d={STAR_PATH} className="spinner-wheel__medallion-star" />
        <ellipse
          cx={CENTER - 9}
          cy={CENTER - 17}
          rx={10}
          ry={4}
          className="spinner-wheel__medallion-shine"
          transform={`rotate(-20 ${CENTER - 9} ${CENTER - 17})`}
        />
        <text x={CENTER + 26} y={CENTER - 24} className="spinner-wheel__medallion-sparkle">
          ✦
        </text>
        <text x={CENTER - 30} y={CENTER + 30} className="spinner-wheel__medallion-sparkle spinner-wheel__medallion-sparkle--b">
          ✦
        </text>
      </svg>
    </div>
  );
}

export default SpinnerWheel;
