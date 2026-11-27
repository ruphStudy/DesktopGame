import type { PayoutConfig } from "./defaults.js";

/** Plain-language published result rules (architecture §4.5). Version 1 text. */
export function defaultRulesText(c: PayoutConfig): { title: string; body: string } {
  return {
    title: "Spin Wheel — How Results Are Decided",
    body: [
      `1. Points are virtual. They cannot be bought, sold or exchanged for money or prizes.`,
      `2. Every machine plays the same round and sees the same winning number.`,
      `3. Numbers are ${c.numbers.min}–${c.numbers.max}. A winning bid pays ${c.multiplier}× its points.`,
      `4. The wheel is NOT random. The winning number depends on the bids placed.`,
      `5. After bidding closes, the server checks each number and picks the one that keeps every machine's long-run payout closest to a target of ${c.targetPayoutPct}% of points bid (preferred range ${c.preferredBand.min}–${c.preferredBand.max}%, acceptable range ${c.acceptableBand.min}–${c.acceptableBand.max}%). Numbers that score equally are decided by a recorded random draw.`,
      `6. Payout is measured per machine from its first round and carries forward across days and months.`,
      `7. A new machine is in warm-up until it has ${c.warmup.rounds} completed rounds with bids and ${c.warmup.minBetVolume} points bid in total; during warm-up only the acceptable range is used. Warm-up happens once per machine and does not restart.`,
      `8. These are targets, not guarantees. Any single round, day or player can win more or less.`,
      `9. Every round's inputs and result are recorded so it can be audited.`,
    ].join("\n"),
  };
}
