import { CARD_COUNT } from "./types";

/**
 * Generates a fair random winning card in [0, CARD_COUNT).
 * Uses the Web Crypto API with rejection sampling to avoid modulo bias.
 * Falls back to Math.random only if the Web Crypto API is unavailable.
 */
export function generateWinningCard(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const maxUint32 = 0xffffffff;
    const rejectionLimit = maxUint32 - (maxUint32 % CARD_COUNT);
    const buffer = new Uint32Array(1);

    let value: number;
    do {
      crypto.getRandomValues(buffer);
      value = buffer[0];
    } while (value >= rejectionLimit);

    return value % CARD_COUNT;
  }

  return Math.floor(Math.random() * CARD_COUNT);
}
