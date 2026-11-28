import { useEffect, useMemo, useSyncExternalStore } from "react";
import { OnlineSpinnerController, type KeyValueStore, type TerminalBridge } from "./controller";

// sessionStorage keeps the player session across reloads of this window only (not app restarts).
const sessionStore: KeyValueStore = {
  get(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) window.sessionStorage.removeItem(key);
      else window.sessionStorage.setItem(key, value);
    } catch {
      /* storage unavailable: in-memory only */
    }
  },
};

export function getTerminalBridge(): TerminalBridge | null {
  return (window.api?.terminal as unknown as TerminalBridge | undefined) ?? null;
}

/** One controller per mounted Online Spinner screen; started on mount, stopped on unmount. */
export function useOnlineSpinner(): OnlineSpinnerController | null {
  const controller = useMemo(() => {
    const bridge = getTerminalBridge();
    return bridge ? new OnlineSpinnerController(bridge, sessionStore) : null;
  }, []);
  useEffect(() => {
    if (!controller) return;
    void controller.start();
    return () => controller.stop();
  }, [controller]);
  return controller;
}

const EMPTY_SUBSCRIBE = () => () => undefined;

export function useControllerState(controller: OnlineSpinnerController | null) {
  return useSyncExternalStore(controller ? controller.subscribe : EMPTY_SUBSCRIBE, () => controller?.getState() ?? null);
}
