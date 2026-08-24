export function SpinnerWheelIcon() {
  return (
    <svg viewBox="0 0 64 64" fill="none" className="icon-anim icon-anim--spin">
      <circle cx="32" cy="32" r="26" stroke="currentColor" strokeWidth="3" />
      <circle cx="32" cy="32" r="4" fill="currentColor" />
      <g stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <line x1="32" y1="6" x2="32" y2="18" />
        <line x1="32" y1="46" x2="32" y2="58" />
        <line x1="6" y1="32" x2="18" y2="32" />
        <line x1="46" y1="32" x2="58" y2="32" />
        <line x1="13" y1="13" x2="21" y2="21" />
        <line x1="43" y1="43" x2="51" y2="51" />
        <line x1="13" y1="51" x2="21" y2="43" />
        <line x1="43" y1="21" x2="51" y2="13" />
      </g>
    </svg>
  );
}

export function HorseRacingIcon() {
  return (
    <svg viewBox="0 0 64 64" fill="none" className="icon-anim icon-anim--bob">
      <path
        d="M20 54 C14 46 14 30 22 20 C26 14 38 14 42 20 C50 30 50 46 44 54"
        stroke="currentColor"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle cx="18" cy="52" r="2.5" fill="currentColor" />
      <circle cx="22" cy="58" r="2.5" fill="currentColor" />
      <circle cx="42" cy="58" r="2.5" fill="currentColor" />
      <circle cx="46" cy="52" r="2.5" fill="currentColor" />
    </svg>
  );
}

export function LuckyCardIcon() {
  return (
    <svg viewBox="0 0 64 64" fill="none" className="icon-anim icon-anim--tilt">
      <rect
        x="14"
        y="8"
        width="26"
        height="38"
        rx="4"
        stroke="currentColor"
        strokeWidth="3"
        transform="rotate(-8 27 27)"
      />
      <rect
        x="24"
        y="18"
        width="26"
        height="38"
        rx="4"
        fill="rgba(0,0,0,0.35)"
        stroke="currentColor"
        strokeWidth="3"
        transform="rotate(8 37 37)"
      />
      <path d="M37 30 L41 38 L33 38 Z" fill="currentColor" transform="rotate(8 37 37)" />
    </svg>
  );
}

export function LockedGameIcon() {
  return (
    <svg viewBox="0 0 64 64" fill="none" className="icon-anim icon-anim--pulse">
      <rect x="16" y="28" width="32" height="26" rx="4" stroke="currentColor" strokeWidth="3" />
      <path d="M22 28 V20 a10 10 0 0 1 20 0 V28" stroke="currentColor" strokeWidth="3" />
      <circle cx="32" cy="40" r="3" fill="currentColor" />
      <line x1="32" y1="43" x2="32" y2="47" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
