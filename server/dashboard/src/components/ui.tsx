import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { errorText } from "../api";
import { pct, pts } from "../format";
import type { Totals } from "../api";

// Reusable building blocks shared by operator (Sprint 8) and admin (Sprint 9) screens.

export function useApi<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const d = await fn();
      if (id === seq.current) setData(d);
    } catch (e) {
      if (id === seq.current) setError(errorText(e));
    } finally {
      if (id === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, loading, reload: load, setData };
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className ?? ""}`}>
      {(title || actions) && (
        <header className="card__header">
          {title && <h2 className="card__title">{title}</h2>}
          {actions && <div className="card__actions">{actions}</div>}
        </header>
      )}
      <div className="card__body">{children}</div>
    </section>
  );
}

export function StatCard({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "good" | "bad" | "warn" | "muted" }) {
  return (
    <div className={`stat ${tone ? `stat--${tone}` : ""}`}>
      <div className="stat__label">{label}</div>
      <div className="stat__value">{value}</div>
      {sub && <div className="stat__sub">{sub}</div>}
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return <div className="state state--loading">{label}</div>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="state state--empty">{children}</div>;
}
export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state state--error" role="alert">
      {message}
      {onRetry && (
        <button className="btn btn--ghost btn--sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

/** Loading / error / empty wrapper. */
export function AsyncBlock<T>({ q, empty, children }: { q: { data: T | null; error: string | null; loading: boolean; reload: () => void }; empty?: (d: T) => boolean; children: (d: T) => ReactNode }) {
  if (q.error) return <ErrorBox message={q.error} onRetry={q.reload} />;
  if (q.loading && !q.data) return <Loading />;
  if (!q.data) return <Empty>No data.</Empty>;
  if (empty?.(q.data)) return <Empty>Nothing to show for this selection.</Empty>;
  return <>{children(q.data)}</>;
}

export function Button({ variant = "primary", size, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger"; size?: "sm" }) {
  return <button {...p} className={`btn btn--${variant} ${size ? `btn--${size}` : ""} ${p.className ?? ""}`} />;
}

export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal__backdrop" onClick={onClose} />
      <div className="modal__panel">
        <header className="modal__header">
          <h3>{title}</h3>
          <button className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__footer">{footer}</footer>}
      </div>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      {children}
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
}

export function Badge({ tone, children }: { tone: "good" | "bad" | "warn" | "muted" | "info"; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function Progress({ value, label }: { value: number; label?: string }) {
  return (
    <div className="progress" title={label}>
      <div className="progress__bar" style={{ width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%` }} />
    </div>
  );
}

export function Retained({ value }: { value: number }) {
  return <span className={value < 0 ? "neg" : undefined}>{pts(value)}</span>;
}

/** Bid / awarded / retained / payout / retention for one Totals object. */
export function TotalsCells({ t }: { t: Totals }) {
  return (
    <>
      <td className="num">{pts(t.bet)}</td>
      <td className="num">{pts(t.won)}</td>
      <td className="num">
        <Retained value={t.retained} />
      </td>
      <td className="num">{pct(t.payoutPct)}</td>
      <td className={`num ${t.retentionPct !== null && t.retentionPct < 0 ? "neg" : ""}`}>{pct(t.retentionPct)}</td>
    </>
  );
}

export const TOTALS_HEAD = ["Bid points", "Awarded points", "Retained points", "Payout %", "Retention %"];

export function PointsNote() {
  return <p className="note">All figures are virtual game points. They are not money and cannot be bought, withdrawn or redeemed.</p>;
}
