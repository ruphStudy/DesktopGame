import Fastify, { type FastifyInstance } from "fastify";
import type { Server as SocketServer } from "socket.io";
import { registerHealthRoutes } from "./api/health.js";
import type { Env } from "./env.js";
import type { Pool } from "./db/pool.js";
import { attachSocketServer } from "./realtime/socket.js";

export interface AppContext {
  app: FastifyInstance;
  io: SocketServer;
}

export function buildApp(env: Env, pool: Pool): AppContext {
  const app = Fastify({
    logger: { level: env.LOG_LEVEL },
    bodyLimit: 64 * 1024,
  });

  registerHealthRoutes(app, pool, new Date());
  const io = attachSocketServer(app.server);
  return { app, io };
}
