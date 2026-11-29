import type { PayoutConfig } from "../config/defaults.js";
import { Rng } from "./rng.js";

// Simulated bidding behaviour. Profiles only decide what players bid; results, payouts and
// accounting all go through the production bid service, result engine and settlement.

export type Profile = "casual" | "spread" | "concentrated" | "equal" | "large" | "inactive" | "dormant";
export const SCENARIOS = ["mixed", "concentrated", "equal", "inactive", "new-machines", "large-bids", "reconnects", "restarts"] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface MachinePlan {
  index: number;
  profile: Profile;
  joinDay: number; // 0 = from the start; >0 = new machine registered mid-run
  activity: number; // probability a given player bids in a round
}

export interface ScenarioEvents {
  reconnectRate: number; // share of placed bids re-sent with the same request id (terminal reconnect)
  restartRate: number; // share of rounds whose first settlement attempt crashes and is rolled back
}

export function planMachines(seed: string, scenario: Scenario, count: number, days: number): { machines: MachinePlan[]; events: ScenarioEvents } {
  const rng = new Rng(seed, `plan:${scenario}`);
  const base: Profile[] = ["casual", "casual", "casual", "spread", "spread", "concentrated", "equal", "large", "inactive", "casual"];
  const machines: MachinePlan[] = [];
  for (let i = 0; i < count; i++) {
    let profile: Profile;
    switch (scenario) {
      case "concentrated": profile = i % 5 === 4 ? "casual" : "concentrated"; break;
      case "equal": profile = i % 5 === 4 ? "casual" : "equal"; break;
      case "large-bids": profile = i % 2 ? "large" : "casual"; break;
      case "inactive": profile = i % 3 === 0 ? "inactive" : i % 10 === 9 ? "dormant" : "casual"; break;
      default: profile = base[i % base.length];
    }
    if (scenario === "mixed" && i === count - 1 && count >= 10) profile = "dormant"; // registered, never bids
    const newMachine = (scenario === "new-machines" && i % 3 === 2) || (scenario === "mixed" && i % 10 === 4);
    const joinDay = newMachine ? rng.int(Math.max(1, Math.floor(days / 4)), Math.max(1, Math.floor((days * 3) / 4))) : 0;
    machines.push({ index: i, profile, joinDay, activity: 0.35 + rng.next() * 0.5 });
  }
  const events: ScenarioEvents = {
    reconnectRate: scenario === "reconnects" ? 0.08 : scenario === "mixed" ? 0.01 : 0,
    restartRate: scenario === "restarts" ? 0.05 : scenario === "mixed" ? 0.005 : 0,
  };
  return { machines, events };
}

export interface PlannedBid {
  number: number;
  points: number;
}

/** Inactive profile: machine is idle on ~35% of days, decided per (machine, day). */
export function machineActiveOnDay(seed: string, m: MachinePlan, day: number): boolean {
  if (day < m.joinDay || m.profile === "dormant") return false;
  if (m.profile !== "inactive") return true;
  return !new Rng(seed, `idle:${m.index}:${day}`).chance(0.35);
}

/** Bids for one player in one round (respects config limits; balance is checked by the bid service). */
export function playerBids(rng: Rng, m: MachinePlan, hot: number, cfg: PayoutConfig): PlannedBid[] {
  if (!rng.chance(m.activity)) return [];
  const { min, max } = cfg.numbers;
  const lim = cfg.limits;
  const cap = (p: number) => Math.max(lim.minBet, Math.min(lim.maxBetPerNumber, p));
  const anyNum = () => rng.int(min, max);
  switch (m.profile) {
    case "casual":
      return Array.from({ length: rng.int(1, 2) }, () => ({ number: anyNum(), points: cap(rng.logInt(10, 200)) }));
    case "spread": {
      const nums = new Set<number>();
      const k = rng.int(3, 6);
      while (nums.size < k) nums.add(anyNum());
      return [...nums].map((number) => ({ number, points: cap(rng.logInt(10, 150)) }));
    }
    case "concentrated":
      return [{ number: hot, points: cap(rng.logInt(100, 800)) }];
    case "equal": {
      const p = cap(rng.pick([10, 20, 50]));
      return Array.from({ length: max - min + 1 }, (_, i) => ({ number: min + i, points: p }));
    }
    case "large":
      return rng.chance(0.15)
        ? [{ number: anyNum(), points: lim.maxBetPerNumber }, ...(rng.chance(0.5) ? [{ number: anyNum(), points: cap(Math.floor(lim.maxBetPerNumber / 2)) }] : [])]
        : [{ number: anyNum(), points: cap(rng.logInt(50, 500)) }];
    case "inactive":
      return [{ number: anyNum(), points: cap(rng.logInt(10, 200)) }];
    default:
      return [];
  }
}
