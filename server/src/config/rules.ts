import type { PayoutConfig } from "./defaults.js";

/**
 * Plain-language published rules, generated from the config version so the text
 * always matches the active result engine and its values (architecture §4.5).
 */
export function defaultRulesText(c: PayoutConfig): { title: string; body: string } {
  const n = c.numbers.max - c.numbers.min + 1;
  const common = [
    `1. Points are virtual. They cannot be bought, sold, redeemed or exchanged for money or prizes.`,
    `2. Every machine plays the same round and sees the same winning number.`,
    `3. Numbers are ${c.numbers.min}–${c.numbers.max}. Points you bid are deducted when the bid is placed. You can cancel a bid until bidding closes; cancelled points are refunded once.`,
    `4. A winning bid is credited ${c.multiplier}× its points. The original bid is not returned separately (a winning 10-point bid credits ${10 * c.multiplier} points: a net gain of ${10 * (c.multiplier - 1)}).`,
  ];

  if (c.resultEngine === "TARGET_BALANCED_V1") {
    return {
      title: "Spin Wheel — Strategy Game Rules (results depend on bids)",
      body: [
        ...common,
        `5. THE WHEEL IS NOT RANDOM. The winning number is chosen by a published rule that depends on the bids placed on all machines.`,
        `6. The rule: after bidding closes, the server works out, for each number ${c.numbers.min}–${c.numbers.max}, what every participating machine's cumulative payout (points paid out ÷ points bid since the machine started) would become if that number won. It picks the number that keeps machines closest to a payout of ${c.targetPayoutPct}% (retention ${100 - c.targetPayoutPct}%): inside ${c.preferredBand.min}–${c.preferredBand.max}% is best, outside ${c.acceptableBand.min}–${c.acceptableBand.max}% is penalised most. Larger machines (by points bid) count more.`,
        `7. What this means for players: when machines have been paying out more than the target, numbers with more points on them are less likely to be chosen, and the reverse when they have paid out less. Strategy matters; outcomes are not equally likely.`,
        `8. A new machine is in warm-up until it has ${c.warmup.rounds} completed rounds with bids and ${c.warmup.minBetVolume} points bid; during warm-up only the ${c.acceptableBand.min}–${c.acceptableBand.max}% range applies and it counts ${Math.round(c.warmup.weight * 100)}% as much. Warm-up happens once per machine.`,
        `9. If several numbers are equally good under the rule, one of them is drawn at random. Before bidding opens each round shows a commitment code (SHA-256 of a secret seed); after the round the seed, every number's score and the machine totals used are published so anyone can recompute the result.`,
        `10. Payout figures are long-run targets measured per machine over many rounds. They are not guarantees for any round, day, machine or player.`,
      ].join("\n"),
    };
  }

  const expectedReturn = Math.round((c.multiplier / n) * 1000) / 10;
  return {
    title: "Spin Wheel — Rules and How Results Are Decided",
    body: [
      ...common,
      `5. The winning number is drawn at random by the server. Each number has the same 1 in ${n} chance, every round. The draw does not depend on bids, machines, players, balances or past results.`,
      `6. Fairness check: before bidding opens, each round shows a commitment code (SHA-256 of a secret seed). After the round, the seed is published; anyone can confirm it matches the commitment and recompute the number (HMAC-SHA256 of the seed and round ID).`,
      `7. On average, bids return ${expectedReturn}% of the points bid (${c.multiplier} × 1/${n}). Individual rounds, days, machines and players vary widely.`,
      `8. Operators see machine payout reports against a reference of ${c.targetPayoutPct}% (ranges ${c.preferredBand.min}–${c.preferredBand.max}% and ${c.acceptableBand.min}–${c.acceptableBand.max}%). These reports, and a machine's warm-up period (${c.warmup.rounds} rounds with bids and ${c.warmup.minBetVolume} points), do not affect results. They are not targets for any player and not guarantees.`,
      `9. Every round's result, seed, bids and payouts are recorded so it can be audited.`,
    ].join("\n"),
  };
}
