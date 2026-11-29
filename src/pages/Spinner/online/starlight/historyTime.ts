// Date/time formatting for round history, always in the server's accounting timezone.

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmtFor(timeZone: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = timeZone + JSON.stringify(opts);
  let f = fmtCache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-GB", { ...opts, timeZone });
    } catch {
      f = new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: "UTC" });
    }
    fmtCache.set(key, f);
  }
  return f;
}

/** 14:05:32 in the accounting timezone. */
export const timeOf = (ms: number, tz: string) => fmtFor(tz, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(ms);

/** 29 Nov 14:05 in the accounting timezone. */
export const shortDateTimeOf = (ms: number, tz: string) =>
  fmtFor(tz, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(ms);

/** Accounting day (YYYY-MM-DD) of an instant in the timezone. */
export function accountDayOf(ms: number, tz: string): string {
  const parts = fmtFor(tz, { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** "Today", "Yesterday" or "Sat, 29 Nov 2026" for an accounting day string. */
export function dayLabel(day: string, todayDay: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const [ty, tm, td] = todayDay.split("-").map(Number);
  const diff = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(y, m - 1, d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return fmtFor("UTC", { weekday: "short", day: "2-digit", month: "short", year: "numeric" }).format(Date.UTC(y, m - 1, d));
}
