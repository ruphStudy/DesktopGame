import { HORSE_COUNT } from "./types";

/**
 * Generates a fair random winning horse in [1, HORSE_COUNT].
 * Uses the Web Crypto API with rejection sampling to avoid modulo bias.
 * Falls back to Math.random only if the Web Crypto API is unavailable.
 */
export function generateWinningHorse(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const maxUint32 = 0xffffffff;
    const rejectionLimit = maxUint32 - (maxUint32 % HORSE_COUNT);
    const buffer = new Uint32Array(1);

    let value: number;
    do {
      crypto.getRandomValues(buffer);
      value = buffer[0];
    } while (value >= rejectionLimit);

    return (value % HORSE_COUNT) + 1;
  }

  return Math.floor(Math.random() * HORSE_COUNT) + 1;
}
