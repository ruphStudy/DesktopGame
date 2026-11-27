/** Accounting day (YYYY-MM-DD) for an instant in the configured timezone; day starts 00:00 local. */
export function accountDayOf(at: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}
