import { useEffect, useRef, useState } from "react";

interface UseCountdownOptions {
  /** Round length in seconds. */
  duration: number;
  /** Countdown only ticks while true (e.g. round is OPEN). */
  active: boolean;
  /** Called once when the deadline is reached. */
  onExpire: () => void;
}

interface UseCountdownResult {
  remainingSeconds: number;
  /** Restarts the deadline at `duration` seconds from now. */
  reset: () => void;
  /** Restarts the deadline at a custom number of seconds from now. */
  start: (seconds?: number) => void;
  /** Freezes the displayed value without clearing the deadline. */
  stop: () => void;
}

/**
 * Deadline-based countdown (stores an absolute end time, not a tick counter)
 * so drift doesn't accumulate across renders/tab-throttling. Only runs its
 * interval while `active` is true.
 */
export function useCountdown({ duration, active, onExpire }: UseCountdownOptions): UseCountdownResult {
  const [remainingSeconds, setRemainingSeconds] = useState(duration);

  const endsAtRef = useRef(Date.now() + duration * 1000);
  const onExpireRef = useRef(onExpire);
  const stoppedRef = useRef(false);

  useEffect(() => {
    onExpireRef.current = onExpire;
  });

  function start(seconds: number = duration) {
    stoppedRef.current = false;
    endsAtRef.current = Date.now() + seconds * 1000;
    setRemainingSeconds(seconds);
  }

  function reset() {
    start(duration);
  }

  function stop() {
    stoppedRef.current = true;
  }

  useEffect(() => {
    if (!active) return;

    function tick() {
      if (stoppedRef.current) return;
      const remaining = Math.max(0, Math.round((endsAtRef.current - Date.now()) / 1000));
      setRemainingSeconds(remaining);
      if (remaining <= 0) {
        onExpireRef.current();
      }
    }

    tick();
    const intervalId = window.setInterval(tick, 1000);
    return () => window.clearInterval(intervalId);
  }, [active]);

  return { remainingSeconds, reset, start, stop };
}
