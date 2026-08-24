// Lightweight sound effects synthesized at runtime via the standard Web Audio
// API. No audio assets, no network requests, no extra dependency.

type AudioContextCtor = typeof AudioContext;

let audioCtx: AudioContext | null = null;

function getContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor: AudioContextCtor | undefined =
    window.AudioContext || (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  if (!Ctor) return null;

  if (!audioCtx) audioCtx = new Ctor();
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(frequency: number, durationMs: number, type: OscillatorType = "sine", volume = 0.07) {
  const ctx = getContext();
  if (!ctx) return;

  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = type;
  oscillator.frequency.value = frequency;
  oscillator.connect(gain);
  gain.connect(ctx.destination);

  const now = ctx.currentTime;
  const endTime = now + durationMs / 1000;
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, endTime);

  oscillator.start(now);
  oscillator.stop(endTime);
}

export function playSpinStartSound(): void {
  playTone(220, 180, "triangle", 0.07);
  window.setTimeout(() => playTone(330, 160, "triangle", 0.06), 90);
}

export function playWinSound(hasWinner: boolean): void {
  if (hasWinner) {
    playTone(523.25, 150, "square", 0.06);
    window.setTimeout(() => playTone(659.25, 150, "square", 0.06), 120);
    window.setTimeout(() => playTone(783.99, 220, "square", 0.07), 240);
  } else {
    playTone(196, 260, "sine", 0.05);
  }
}
