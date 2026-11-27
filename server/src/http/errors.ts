import type { FastifyInstance } from "fastify";
import { ZodError, type ZodTypeAny, type z } from "zod";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message ?? code);
  }
}

export const Errors = {
  notAuthenticated: () => new ApiError(401, "NOT_AUTHENTICATED"),
  invalidCredentials: () => new ApiError(401, "INVALID_CREDENTIALS"),
  forbidden: () => new ApiError(403, "FORBIDDEN"),
  notFound: (what = "resource") => new ApiError(404, "NOT_FOUND", `${what} not found`),
  conflict: (code: string, message?: string) => new ApiError(409, code, message),
  locked: (code: string, lockedUntil: Date) => new ApiError(423, code, undefined, { lockedUntil: lockedUntil.toISOString() }),
};

export function parseBody<S extends ZodTypeAny>(schema: S, value: unknown): z.infer<S> {
  return schema.parse(value);
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.code(err.status).send({ ok: false, code: err.code, message: err.message, ...err.details });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        ok: false,
        code: "VALIDATION_FAILED",
        issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.code(status).send({ ok: false, code: "BAD_REQUEST", message: (err as Error).message });
    }
    if ((err as { code?: string }).code === "23505") {
      return reply.code(409).send({ ok: false, code: "ALREADY_EXISTS" });
    }
    req.log.error(err);
    return reply.code(500).send({ ok: false, code: "INTERNAL_ERROR" });
  });
}
