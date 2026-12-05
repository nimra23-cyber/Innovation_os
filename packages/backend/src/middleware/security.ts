import { randomUUID } from 'crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { parseOrigins, type Env } from '../config/env';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Correlation id, echoed in the `X-Request-Id` response header. */
      id?: string;
    }
  }
}

/** Assigns a correlation id to every request (never trusts a client-supplied value). */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  req.id = randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

/**
 * Security headers for a JSON/SSE API.
 * - CSP denies everything (an API serves no documents).
 * - Cross-Origin-Resource-Policy is "cross-origin" because the browser app lives on another origin.
 * - HSTS only in production (the header is ignored over plain HTTP anyway).
 */
export function securityHeaders(env: Env): RequestHandler {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: env.NODE_ENV === 'production' ? { maxAge: 15_552_000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
  });
}

/**
 * Strict CORS allow-list built from FRONTEND_URL (comma-separated origins).
 * - Production: only listed origins (env validation guarantees the list is non-empty and https).
 * - Development with FRONTEND_URL unset: localhost origins only. There is never a "*" fallback.
 * - Requests without an Origin header (curl, health probes, server-to-server) are not CORS requests.
 */
export function corsPolicy(env: Env): RequestHandler {
  const allowed = new Set(parseOrigins(env.FRONTEND_URL));
  const allowLocalhost = env.NODE_ENV !== 'production' && allowed.size === 0;

  return cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowed.has(origin)) return callback(null, true);
      if (allowLocalhost && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false); // no CORS headers → the browser blocks the response
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    credentials: false,
    maxAge: 600,
  });
}

function limiter(env: Env, limit: number): RequestHandler {
  return rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        error: { message: 'Too many requests. Please wait a moment and try again.', code: 'RATE_LIMITED' },
      });
    },
  });
}

export interface RateLimiters {
  /** Applied to every /api route. */
  general: RequestHandler;
  /** POST /api/projects: each call triggers several paid AI requests. */
  create: RequestHandler;
  /** Agent retry and report regeneration: also trigger AI requests. */
  action: RequestHandler;
}

export function createRateLimiters(env: Env): RateLimiters {
  return {
    general: limiter(env, env.RATE_LIMIT_MAX),
    create: limiter(env, env.RATE_LIMIT_CREATE_MAX),
    action: limiter(env, env.RATE_LIMIT_ACTION_MAX),
  };
}

/**
 * Responds 503 when a request takes longer than `ms`. SSE streams are exempt (they are meant to be long-lived).
 * This bounds the response only; it does not cancel in-flight work, which is why slow work runs in the background.
 */
export function requestTimeout(ms: number): RequestHandler {
  return (req, res, next) => {
    if (req.path.startsWith('/api/sse')) return next();

    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.status(503).json({ error: { message: 'The request timed out.', code: 'REQUEST_TIMEOUT' } });
      }
    }, ms);
    timer.unref();

    const clear = () => clearTimeout(timer);
    res.once('finish', clear);
    res.once('close', clear);
    next();
  };
}

/** JSON 404 for unknown API paths. */
export function apiNotFound(_req: Request, res: Response): void {
  res.status(404).json({ error: { message: 'Not found' } });
}
