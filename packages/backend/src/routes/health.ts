import { Router } from 'express';

export interface HealthDeps {
  /** Resolves when the database answers a trivial query; rejects otherwise. */
  checkDatabase: () => Promise<void>;
  /** Number of enabled hooks loaded (the agent pipeline cannot start with zero). */
  hooksLoaded: () => number;
  /** True when at least one AI provider is configured. */
  aiConfigured: () => boolean;
}

const DB_CHECK_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

/**
 * - GET /health : liveness. 200 while the process can serve requests. Touches no dependency.
 * - GET /ready  : readiness. 200 only when the database answers, hooks are loaded and an AI provider
 *                 is configured; otherwise 503 listing which check failed (names only, no error detail).
 */
export function healthRouter(deps: HealthDeps): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  router.get('/ready', async (_req, res) => {
    const checks: Record<string, 'ok' | 'fail'> = {
      database: 'fail',
      hooks: deps.hooksLoaded() > 0 ? 'ok' : 'fail',
      ai: deps.aiConfigured() ? 'ok' : 'fail',
    };

    try {
      await withTimeout(deps.checkDatabase(), DB_CHECK_TIMEOUT_MS);
      checks.database = 'ok';
    } catch {
      checks.database = 'fail';
    }

    const ready = Object.values(checks).every((c) => c === 'ok');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', checks });
  });

  return router;
}
