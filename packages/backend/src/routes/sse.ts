import { Router } from 'express';
import type { Env } from '../config/env';
import { NotFoundError } from '../lib/errors';
import { sseBroadcaster } from '../services/SSEBroadcaster';

export interface SseDeps {
  projectExists: (projectId: string) => Promise<boolean>;
}

const PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * GET /api/sse/:projectId : live agent progress.
 *
 * - The project must exist (arbitrary ids cannot accumulate subscribers).
 * - Connection counts are capped globally and per project (503 beyond the cap).
 * - A comment-line ping every SSE_HEARTBEAT_MS keeps idle proxies from closing the stream.
 * - Heartbeat timers and subscriptions are always released when the client goes away.
 * - CORS headers come from the app-level cors() middleware; none are set here.
 */
export function createSseRouter(env: Env, deps: SseDeps): Router {
  const router = Router();

  router.get('/:projectId', async (req, res, next) => {
    try {
      const { projectId } = req.params;

      if (!PROJECT_ID_PATTERN.test(projectId) || !(await deps.projectExists(projectId))) {
        throw new NotFoundError('Project not found');
      }

      if (
        sseBroadcaster.total() >= env.SSE_MAX_CONNECTIONS ||
        sseBroadcaster.countFor(projectId) >= env.SSE_MAX_PER_PROJECT
      ) {
        res
          .status(503)
          .json({ error: { message: 'Too many live connections. Please try again shortly.' } });
        return;
      }

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no'); // disable proxy buffering (nginx and compatible)
      res.flushHeaders();

      sseBroadcaster.subscribe(projectId, res);

      res.write(
        'event: heartbeat\ndata: {"timestamp":"' + new Date().toISOString() + '"}\n\n'
      );

      const ping = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          cleanup();
        }
      }, env.SSE_HEARTBEAT_MS);
      ping.unref();

      let cleaned = false;
      function cleanup(): void {
        if (cleaned) return;
        cleaned = true;
        clearInterval(ping);
        sseBroadcaster.unsubscribe(projectId, res);
      }

      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
