import type { Pool, PoolClient } from "../db/pool.js";
import { totals, type Totals } from "./metrics.js";

// Period reports for a set of machines (operator scope or one machine).
// Opening = cumulative at the start of the period (carry-forward from the latest
// daily row before it, so days without activity are handled), period = sums of
// daily rows inside it, closing = opening + period. Read-only.

export type Bucket = "day" | "week" | "month";

const DAY_MS = 86_400_000;
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function bucketStart(day: string, bucket: Bucket): string {
  if (bucket === "day") return day;
  if (bucket === "month") return `${day.slice(0, 7)}-01`;
  const ms = toMs(day);
  const dow = (new Date(ms).getUTCDay() + 6) % 7; // Monday = 0 (ISO week)
  return toDay(ms - dow * DAY_MS);
}

function nextBucket(start: string, bucket: Bucket): string {
  if (bucket === "day") return toDay(toMs(start) + DAY_MS);
  if (bucket === "week") return toDay(toMs(start) + 7 * DAY_MS);
  const [y, m] = start.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

export interface PeriodRow {
  start: string;
  end: string; // inclusive, clipped to the requested range
  opening: Totals;
  period: Totals & { rounds: number };
  closing: Totals;
}

export interface MachineRangeRow {
  machineId: string;
  name: string;
  machineCode: string;
  opening: Totals;
  period: Totals & { rounds: number };
  closing: Totals;
}

export interface PeriodReport {
  bucket: Bucket;
  from: string;
  to: string;
  machines: MachineRangeRow[];
  combined: { opening: Totals; period: Totals & { rounds: number }; closing: Totals };
  periods: PeriodRow[];
  unit: "virtual points";
}

export async function buildPeriodReport(
  db: Pool | PoolClient,
  scope: { operatorId: string | null; machineId?: string | null },
  bucket: Bucket,
  from: string,
  to: string,
): Promise<PeriodReport> {
  if (toMs(from) > toMs(to)) throw Object.assign(new Error("from must be on or before to"), { statusCode: 400 });
  if ((toMs(to) - toMs(from)) / DAY_MS > 3660) throw Object.assign(new Error("range too long (max 10 years)"), { statusCode: 400 });

  const { rows: machines } = await db.query(
    `SELECT id, name, machine_code FROM machines
      WHERE ($1::uuid IS NULL OR operator_id = $1) AND ($2::uuid IS NULL OR id = $2) ORDER BY name`,
    [scope.operatorId, scope.machineId ?? null],
  );
  const ids = machines.map((m) => m.id as string);
  const { rows: openings } = await db.query(
    `SELECT DISTINCT ON (machine_id) machine_id, closing_cum_bet, closing_cum_won
       FROM machine_daily_totals WHERE machine_id = ANY($1::uuid[]) AND account_day < $2
      ORDER BY machine_id, account_day DESC`,
    [ids, from],
  );
  const { rows: days } = await db.query(
    `SELECT machine_id, account_day, day_bet, day_won, rounds_with_bets
       FROM machine_daily_totals WHERE machine_id = ANY($1::uuid[]) AND account_day BETWEEN $2 AND $3
      ORDER BY account_day`,
    [ids, from, to],
  );

  const open = new Map(openings.map((o) => [o.machine_id as string, { bet: o.closing_cum_bet as number, won: o.closing_cum_won as number }]));
  const perMachine = new Map(ids.map((id) => [id, { bet: 0, won: 0, rounds: 0 }]));
  const perBucket = new Map<string, { bet: number; won: number; rounds: number }>();
  for (const d of days) {
    const pm = perMachine.get(d.machine_id)!;
    pm.bet += d.day_bet;
    pm.won += d.day_won;
    pm.rounds += d.rounds_with_bets;
    const k = bucketStart(d.account_day, bucket);
    const b = perBucket.get(k) ?? { bet: 0, won: 0, rounds: 0 };
    b.bet += d.day_bet;
    b.won += d.day_won;
    b.rounds += d.rounds_with_bets;
    perBucket.set(k, b);
  }

  const machineRows: MachineRangeRow[] = machines.map((m) => {
    const o = open.get(m.id) ?? { bet: 0, won: 0 };
    const p = perMachine.get(m.id)!;
    return {
      machineId: m.id,
      name: m.name,
      machineCode: m.machine_code,
      opening: totals(o.bet, o.won),
      period: { ...totals(p.bet, p.won), rounds: p.rounds },
      closing: totals(o.bet + p.bet, o.won + p.won),
    };
  });

  let runBet = [...open.values()].reduce((s, o) => s + o.bet, 0);
  let runWon = [...open.values()].reduce((s, o) => s + o.won, 0);
  const openingAll = totals(runBet, runWon);
  const periods: PeriodRow[] = [];
  let pBet = 0;
  let pWon = 0;
  let pRounds = 0;
  for (let start = bucketStart(from, bucket); toMs(start) <= toMs(to); start = nextBucket(start, bucket)) {
    const b = perBucket.get(start) ?? { bet: 0, won: 0, rounds: 0 };
    const opening = totals(runBet, runWon);
    runBet += b.bet;
    runWon += b.won;
    pBet += b.bet;
    pWon += b.won;
    pRounds += b.rounds;
    const end = toDay(Math.min(toMs(nextBucket(start, bucket)) - DAY_MS, toMs(to)));
    periods.push({
      start: toMs(start) < toMs(from) ? from : start,
      end,
      opening,
      period: { ...totals(b.bet, b.won), rounds: b.rounds },
      closing: totals(runBet, runWon),
    });
  }

  return {
    bucket,
    from,
    to,
    machines: machineRows,
    combined: { opening: openingAll, period: { ...totals(pBet, pWon), rounds: pRounds }, closing: totals(runBet, runWon) },
    periods,
    unit: "virtual points",
  };
}
