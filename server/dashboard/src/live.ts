import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { RoundSnapshot } from "./api";

// Authenticated /dashboard namespace (session cookie). Shared by all pages.
export interface MachineStatusEvt {
  machineId: string;
  operatorId: string;
  online: boolean;
  lastSeenAt: number;
}

type Listener = { status?: (e: MachineStatusEvt) => void; round?: (r: RoundSnapshot, serverTime: number) => void };

let socket: Socket | null = null;
const listeners = new Set<Listener>();
let connected = false;
const connListeners = new Set<(c: boolean) => void>();

export function connectLive(): void {
  if (socket) return;
  socket = io("/dashboard", { transports: ["websocket"], withCredentials: true });
  socket.on("connect", () => setConnected(true));
  socket.on("disconnect", () => setConnected(false));
  socket.on("machine:status", (e: MachineStatusEvt) => listeners.forEach((l) => l.status?.(e)));
  socket.on("round:state", (e: { round: RoundSnapshot; serverTime: number }) => listeners.forEach((l) => l.round?.(e.round, e.serverTime)));
}

export function disconnectLive(): void {
  socket?.disconnect();
  socket = null;
  setConnected(false);
}

function setConnected(c: boolean) {
  connected = c;
  connListeners.forEach((l) => l(c));
}

export function useLive(listener: Listener, deps: unknown[] = []): void {
  useEffect(() => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function useLiveConnected(): boolean {
  const [c, setC] = useState(connected);
  useEffect(() => {
    connListeners.add(setC);
    return () => {
      connListeners.delete(setC);
    };
  }, []);
  return c;
}
