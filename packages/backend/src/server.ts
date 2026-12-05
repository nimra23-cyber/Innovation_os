// MUST be first: loads .env before any module reads process.env at import time.
import './config/bootstrap';

import express, { type Express } from 'express';
import type { Server } from 'http';
import { describeEnv, EnvValidationError, loadEnv, type Env } from './config/env';
import {
  apiNotFound,
  corsPolicy,
  createRateLimiters,
  requestId,
  requestTimeout,
  securityHeaders,
} from './middleware/security';
import { requestLogger } from './middleware/requestLogger';
import { errorHandler } from './middleware/errorHandler';
import { projectsRouter } from './routes/projects';
import { reportsRouter } from './routes/reports';
import { createSseRouter, type SseDeps } from './routes/sse';
import { configRouter } from './routes/config';
import { healthRouter, type HealthDeps } from './routes/health';
import logger from './lib/logger';
import { prisma } from './lib/prisma';
import { hooksEngine } from './services/HooksEngine';
import { agentOrchestrator } from './services/AgentOrchestrator';
import { reportGenerator } from './services/ReportGenerator';
import { sseBroadcaster } from './services/SSEBroadcaster';

export type AppDeps = HealthDeps & SseDeps;

export function defaultDeps(env: Env): AppDeps {
  return {
    checkDatabase: async () => {
      await prisma.$queryRaw`SELECT 1`;
    },
    hooksLoaded: () => hooksEngine.enabledCount(),
    aiConfigured: () => Boolean(env.GEMINI_API_KEY || env.OPENAI_COMPATIBLE_API_URL),
    projectExists: async (id) => (await prisma.projectWorkspace.count({ where: { id } })) > 0,
  };
}

/**
 * Builds the Express app. Middleware order is deliberate:
 *
 *  1. requestId        correlation id on every request and response
 *  2. requestLogger    logs on response finish (includes the id)
 *  3. securityHeaders  Helmet (headers are also present on error and 429 responses)
 *  4. cors             allow-list; handles preflight so 429/4xx responses stay readable by the browser
 *  5. health routes    /health and /ready, BEFORE rate limiting and body parsing so probes are never throttled
 *  6. requestTimeout   bounds non-SSE responses
 *  7. general limiter  per-IP limit for everything under /api
 *  8. express.json     100 kb body cap, after limiting so floods are rejected cheaply
 *  9. strict limiters  routes that trigger paid AI calls (create, retry, regenerate)
 * 10. routers, 404, errorHandler (last)
 */
export function createApp(env: Env, deps: AppDeps = defaultDeps(env)): Express {
  const app = express();
  const limiters = createRateLimiters(env);

  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(requestId);
  app.use(requestLogger);
  app.use(securityHeaders(env));
  app.use(corsPolicy(env));

  app.use(healthRouter(deps));

  app.use(requestTimeout(env.REQUEST_TIMEOUT_MS));
  app.use('/api', limiters.general);
  app.use(express.json({ limit: '100kb' }));

  app.post('/api/projects', limiters.create);
  app.post('/api/projects/:id/agents/:agentType/retry', limiters.action);
  app.post('/api/reports/:projectId/regenerate', limiters.action);

  app.use('/api/projects', projectsRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api/sse', createSseRouter(env, deps));
  app.use('/api/config', configRouter);

  app.use('/api', apiNotFound);
  app.use(errorHandler);

  return app;
}

function installShutdown(server: Server, env: Env): void {
  let shuttingDown = false;

  const stop = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down: no longer accepting connections');

    const force = setTimeout(() => {
      logger.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, env.SHUTDOWN_GRACE_MS);
    force.unref();

    sseBroadcaster.closeAll();
    server.close((err) => {
      prisma
        .$disconnect()
        .catch((e: unknown) => logger.error({ err: e }, 'Error disconnecting from the database'))
        .finally(() => process.exit(err ? 1 : 0));
    });
    server.closeIdleConnections?.();
  };

  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'Unhandled promise rejection');
    process.exit(1);
  });
}

export async function main(): Promise<void> {
  let env: Env;
  try {
    env = loadEnv();
  } catch (err) {
    if (err instanceof EnvValidationError) {
      // Variable names and reasons only. Values are never printed.
      logger.fatal({ issues: err.issues }, 'Invalid environment configuration');
    } else {
      logger.fatal({ err }, 'Failed to load environment');
    }
    process.exit(1);
  }

  logger.info(describeEnv(env), 'Starting InnovationOS backend');

  hooksEngine.setOrchestrator(agentOrchestrator);
  hooksEngine.setReportGenerator(reportGenerator);
  await hooksEngine.loadHooks();

  if (hooksEngine.enabledCount() === 0) {
    // The agent pipeline is driven entirely by hooks. Without them no project would ever be analysed.
    logger.error('No enabled hooks were loaded. Check HOOKS_DIR / the .kiro/hooks directory.');
    if (env.NODE_ENV === 'production') process.exit(1);
  }

  const app = createApp(env);
  const server = app.listen(env.PORT, '0.0.0.0', () => {
    logger.info({ port: env.PORT }, 'Server listening');
  });

  // Longer than common load-balancer idle timeouts (60 s) to avoid sporadic 502s on reused connections.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  installShutdown(server, env);
}

if (require.main === module) {
  void main();
}
