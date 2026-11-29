// Synthesized stage sounds from the reference design (Web Audio, no assets). Muted when the
// existing online Sound setting is off.

let ac: AudioContext | null = null;
let lastTick = 0;
let lastClink = 0;
let enabled = true;

export function setSoundEnabled(v: boolean) {
  enabled = v;
}

export function unlockAudio() {
  if (!ac) {
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) ac = new Ctor();
    } catch {
      ac = null;
    }
  }
  if (ac && ac.state === "suspended") ac.resume().catch(() => {});
}

function tone(f: number, d: number, type: OscillatorType = "sine", v = 0.08, delay = 0, to?: number) {
  if (!enabled) return;
  unlockAudio();
  if (!ac) return;
  const t = ac.currentTime + delay, o = ac.createOscillator(), g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + d);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(v, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  o.connect(g).connect(ac.destination);
  o.start(t);
  o.stop(t + d + 0.03);
}

export const snd = {
  tick() {
    const n = performance.now();
    if (n - lastTick < 28) return;
    lastTick = n;
    tone(1700, 0.03, "square", 0.03);
  },
  chip() {
    tone(900, 0.05, "triangle", 0.08);
    tone(1450, 0.05, "triangle", 0.05, 0.03);
  },
  start() {
    tone(180, 0.6, "sawtooth", 0.035, 0, 900);
  },
  win(big: boolean) {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.2, "triangle", 0.09, i * 0.1));
    if (big) [1047, 1319, 1568, 2093].forEach((f, i) => tone(f, 0.32, "square", 0.035, 0.45 + i * 0.12));
  },
  coin() {
    const n = performance.now();
    if (n - lastClink < 45) return;
    lastClink = n;
    tone(2300 + Math.random() * 700, 0.07, "triangle", 0.035);
  },
  lose() {
    tone(330, 0.35, "sine", 0.06, 0, 170);
  },
};
