import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";

// Socket.IO namespaces from the protocol (shared/protocol NAMESPACES).
// Authentication arrives in Sprint 3; until then every connection is refused.
export const TERMINAL_NAMESPACE = "/terminal";
export const DASHBOARD_NAMESPACE = "/dashboard";

export function attachSocketServer(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    serveClient: false,
    cors: { origin: false },
    pingInterval: 10_000,
    pingTimeout: 10_000,
  });

  const refuseUntilAuth = (_socket: unknown, next: (err?: Error) => void) =>
    next(new Error("NOT_AUTHENTICATED"));

  io.of("/").use(refuseUntilAuth);
  io.of(TERMINAL_NAMESPACE).use(refuseUntilAuth);
  io.of(DASHBOARD_NAMESPACE).use(refuseUntilAuth);
  return io;
}
