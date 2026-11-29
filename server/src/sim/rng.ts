import { createHash, createHmac } from "node:crypto";

// Deterministic randomness for simulated player behaviour (not for results: results come
// from the production engine). Every draw is keyed by (run seed, label), so a run, or a
// resumed run, is reproducible from its seed alone.

export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;
  constructor(seed: string, label: string) {
    const h = createHash("sha256").update(`${seed}|${label}`).digest();
    this.a = h.readUInt32LE(0);
    this.b = h.readUInt32LE(4);
    this.c = h.readUInt32LE(8);
    this.d = h.readUInt32LE(12);
  }
  /** sfc32, uniform in [0, 1). */
  next(): number {
    this.a >>>= 0; this.b >>>= 0; this.c >>>= 0; this.d >>>= 0;
    const t = (this.a + this.b) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.d = (this.d + 1) | 0;
    const r = (t + this.d) | 0;
    this.c = (this.c + r) | 0;
    return (r >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.next() * xs.length)];
  }
  /** Log-uniform integer (many small bids, few big ones). */
  logInt(min: number, max: number): number {
    return Math.max(min, Math.min(max, Math.round(Math.exp(Math.log(min) + this.next() * (Math.log(max) - Math.log(min))))));
  }
}

/** Stable UUID (v4 layout) for simulation entities so runs replay identically. */
export function detUuid(seed: string, label: string): string {
  const h = createHash("sha256").update(`uuid|${seed}|${label}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Round server seed: same 32-byte hex format as generateSeed(), derived from the run seed. */
export function roundSeed(seed: string, roundIndex: number): string {
  return createHmac("sha256", `sim-round-seed|${seed}`).update(String(roundIndex)).digest("hex");
}
