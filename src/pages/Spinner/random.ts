import { SEGMENT_COUNT } from "./wheelGeometry";

/**
 * Generates a fair random winning number in [1, SEGMENT_COUNT].
 * Uses the Web Crypto API (always available in the Chromium renderer,
 * independent of Electron's nodeIntegration/contextIsolation settings) with
 * rejection sampling to avoid modulo bias. Falls back to Math.random only if
 * the Web Crypto API is somehow unavailable.
 */
export function generateWinningNumber(): number {
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const maxUint32 = 0xffffffff;
    const rejectionLimit = maxUint32 - (maxUint32 % SEGMENT_COUNT);
    const buffer = new Uint32Array(1);

    let value: number;
    do {
      crypto.getRandomValues(buffer);
      value = buffer[0];
    } while (value >= rejectionLimit);

    return (value % SEGMENT_COUNT) + 1;
  }

  return Math.floor(Math.random() * SEGMENT_COUNT) + 1;
}
