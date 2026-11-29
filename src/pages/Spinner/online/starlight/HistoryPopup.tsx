// Full round-history popup for the Starlight stage. Read-only: pages through the server's settled
// rounds (accounting timezone). The game keeps running underneath; nothing here touches bids.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { OnlineSpinnerController } from "../../../../online/controller";
import type { RoundHistoryItem, RoundHistoryRange } from "../../../../../shared/protocol/index";
import { colorOf } from "./wheel";
import { accountDayOf, dayLabel, timeOf } from "./historyTime";

const PAGE_SIZE = 50;
const FILTERS: [RoundHistoryRange, string][] = [
  ["today", "Today"],
  ["7d", "Last 7 Days"],
  ["30d", "Last 30 Days"],
];

type Load = "idle" | "loading" | "more" | "error";

export interface HistoryPopupProps {
  controller: OnlineSpinnerController;
  onClose: () => void;
  /** Changes when a new round settles, so an open popup refreshes its first page. */
  refreshKey: string | null;
  /** Live round status line (countdown keeps running while the popup is open). */
  status: string;
}

export default function HistoryPopup({ controller, onClose, refreshKey, status }: HistoryPopupProps) {
  const [range, setRange] = useState<RoundHistoryRange>("today");
  const [searchText, setSearchText] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<RoundHistoryItem[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [tz, setTz] = useState<string | null>(null);
  const [load, setLoad] = useState<Load>("loading");
  const [error, setError] = useState("");
  const [verifyText, setVerifyText] = useState<string | null>(null);
  const seq = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Escape closes; focus starts on the close button.
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // Debounced search.
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(searchText.replace(/^#/, "").trim()), 300);
    return () => window.clearTimeout(t);
  }, [searchText]);

  const fetchPage = useCallback(
    async (opts: { reset: boolean; silent?: boolean; from?: number | null }) => {
      const id = ++seq.current;
      if (!opts.silent) setLoad(opts.reset ? "loading" : "more");
      if (opts.reset && !opts.silent) {
        setItems([]); // a new filter/search never shows (or appends to) the previous result set
        setCursor(null);
      }
      const r = await controller.roundHistory({ range, limit: PAGE_SIZE, cursor: opts.reset ? undefined : opts.from ?? undefined, q: query || undefined });
      if (id !== seq.current) return; // a newer request superseded this one
      if (!r.ok) {
        setError(r.code === "VALIDATION_FAILED" ? "Search by round number, round ID or winning number." : "Couldn't load history. Check the connection and try again.");
        setLoad("error");
        return;
      }
      setTz(r.timeZone);
      setItems((prev) => (opts.reset ? r.items : [...prev, ...r.items.filter((x) => !prev.some((p) => p.roundId === x.roundId))]));
      setCursor(r.nextCursor);
      setLoad("idle");
      if (opts.reset && !opts.silent) scrollRef.current?.scrollTo({ top: 0 });
    },
    [controller, range, query],
  );

  // Filter or search changed: first page.
  useEffect(() => {
    void fetchPage({ reset: true });
  }, [fetchPage]);

  // A new round settled while open: refresh silently if only the first page is loaded.
  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false;
      return;
    }
    if (items.length <= PAGE_SIZE) void fetchPage({ reset: true, silent: true });
  }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lazy loading: fetch the next page when the sentinel scrolls into view.
  useEffect(() => {
    const el = sentinelRef.current;
    const root = scrollRef.current;
    if (!el || !root || cursor === null || load !== "idle") return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void fetchPage({ reset: false, from: cursor }), { root, rootMargin: "120px" });
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, load, fetchPage]);

  const verify = async (it: RoundHistoryItem) => {
    setVerifyText(`Verifying round #${it.roundNumber}…`);
    const r = await controller.verify(it.roundId);
    if (!r.ok) return setVerifyText(`Round #${it.roundNumber}: verification is not available right now.`);
    const v = r.verification;
    setVerifyText(
      `Round #${r.roundNumber} · number ${r.winningNumber} · ${r.engine}\n` +
        `Commitment matches revealed seed: ${v.commitmentOk ? "yes" : "no"}\n` +
        `Result recomputed independently: ${v.numberOk ? "yes" : "no"} (${v.recomputedNumber})\n` +
        (r.tieSet ? `Equal-score numbers drawn from: ${r.tieSet.join(", ")}\n` : "") +
        `Seed: ${r.seed}`,
    );
  };

  const zone = tz ?? "UTC";
  const today = accountDayOf(controller.serverNow(), zone);
  const groups: { day: string; rows: RoundHistoryItem[] }[] = [];
  for (const it of items) {
    const g = groups[groups.length - 1];
    if (g && g.day === it.accountDay) g.rows.push(it);
    else groups.push({ day: it.accountDay, rows: [it] });
  }

  return (
    <div className="sl-hpop-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sl-hpop sl-mframe" role="dialog" aria-modal="true" aria-labelledby="sl-hpop-title">
        <header className="sl-hpop-head">
          <h2 id="sl-hpop-title" className="sl-gold">Round History</h2>
          <span className="sl-hpop-live" role="status">{status}</span>
          <button ref={closeRef} type="button" className="sl-hpop-x" aria-label="Close history" onClick={onClose}>×</button>
        </header>

        <div className="sl-hpop-tools">
          <div className="sl-hpop-tabs" role="tablist" aria-label="Period">
            {FILTERS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={range === k} className={`sbtn${range === k ? " on" : ""}`} onClick={() => setRange(k)}>
                {label}
              </button>
            ))}
          </div>
          <input
            className="sl-hpop-search"
            type="search"
            placeholder="Search round # / ID / number"
            aria-label="Search history"
            value={searchText}
            maxLength={37}
            onChange={(e) => setSearchText(e.target.value.replace(/[^0-9a-fA-F#-]/g, ""))}
          />
        </div>

        <div className="sl-hpop-scroll" ref={scrollRef}>
          <table className="sl-hpop-table">
            <thead>
              <tr>
                <th>Round</th>
                <th>Round ID</th>
                <th>Date</th>
                <th>Time</th>
                <th className="c">Winning number</th>
                <th className="c">Fairness</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.day}>
                  <tr className="sl-hpop-day">
                    <td colSpan={6}>
                      {dayLabel(g.day, today)}
                      <small>{g.day}</small>
                    </td>
                  </tr>
                  {g.rows.map((it) => (
                    <tr key={it.roundId}>
                      <td className="rn">#{it.roundNumber}</td>
                      <td className="id" title={it.roundId}>{it.roundId.slice(0, 8)}</td>
                      <td>{g.day}</td>
                      <td className="tm">{timeOf(it.settledAt, zone)}</td>
                      <td className="c">
                        <span className={`sl-hb2 ${colorOf(it.winningNumber)}`}>{it.winningNumber}</span>
                      </td>
                      <td className="c">
                        <button type="button" className="sl-link" onClick={() => void verify(it)}>Verify</button>
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>

          {load === "loading" && <div className="sl-hpop-state"><span className="sl-hpop-spin" />Loading history…</div>}
          {load === "error" && (
            <div className="sl-hpop-state err">
              {error}
              <button type="button" className="sbtn" onClick={() => void fetchPage({ reset: items.length === 0, from: cursor })}>Retry</button>
            </div>
          )}
          {load === "idle" && items.length === 0 && (
            <div className="sl-hpop-state">{query ? `No rounds match “${query}” in this period.` : "No completed rounds in this period yet."}</div>
          )}
          {items.length > 0 && cursor !== null && load !== "error" && (
            <div className="sl-hpop-more" ref={sentinelRef}>
              {load === "more" ? <><span className="sl-hpop-spin" />Loading more…</> : <button type="button" className="sbtn" onClick={() => void fetchPage({ reset: false, from: cursor })}>Load more</button>}
            </div>
          )}
          {items.length > 0 && cursor === null && load === "idle" && <div className="sl-hpop-end">End of {FILTERS.find(([k]) => k === range)?.[1].toLowerCase()} history</div>}
        </div>

        <footer className="sl-hpop-foot">
          <span>{items.length} round{items.length === 1 ? "" : "s"} shown · Times in {zone}</span>
          {verifyText && (
            <pre className="sl-hpop-verify">
              {verifyText}
              <button type="button" className="sl-link" onClick={() => setVerifyText(null)}>Hide</button>
            </pre>
          )}
        </footer>
      </div>
    </div>
  );
}
