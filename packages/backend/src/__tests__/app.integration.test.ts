/**
 * Integration tests for the HTTP surface built by createApp().
 *
 * The real middleware stack (request id, logger, Helmet, CORS, rate limiters, body parsing,
 * routers, error handler) and the real SSE router/broadcaster are exercised. The only injected
 * pieces are the `AppDeps` probes (database ping, hook count, AI-configured flag, project lookup),
 * which is exactly what the dependency-injection seam in createApp() exists for.
 *
 * Documented middleware order (see createApp in server.ts):
 *   requestId → requestLogger → securityHeaders → cors → /health,/ready → requestTimeout
 *   → general limiter (/api) → express.json(100kb) → strict limiters → routers → 404 → errorHandler
 */
import * as http from 'http';
import type { AddressInfo } from 'net';
import express from 'express';
import request from 'supertest';
import { parseEnv, type Env } from '../config/env';
import { errorHandler } from '../middleware/errorHandler';
import { requestTimeout } from '../middleware/security';
import type { AppDeps } from '../server';

// Prisma is never queried in this file (no route that touches the database is called).
// LOG_LEVEL=silent and the credential isolation come from jest.env.ts (jest `setupFiles`).

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { createApp } = require('../server') as typeof import('../server');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { sseBroadcaster } = require('../services/SSEBroadcaster') as typeof import('../services/SSEBroadcaster');

// ─── Helpers ──────────────────────────────────────────────────────────────────

const FRONTEND = 'https://app.example.com';

function makeEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'file:./test.db',
    FRONTEND_URL: FRONTEND,
    ...overrides,
  } as unknown as NodeJS.ProcessEnv);
}

function makeProductionEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pw@db.example.com:5432/app',
    FRONTEND_URL: FRONTEND,
    GEMINI_API_KEY: 'fake-key-for-tests',
    GEMINI_MODEL: 'fake-model',
    ...overrides,
  } as unknown as NodeJS.ProcessEnv);
}

function makeDevelopmentEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    NODE_ENV: 'development',
    DATABASE_URL: 'file:./dev.db',
    GEMINI_API_KEY: 'fake-key-for-tests',
    GEMINI_MODEL: 'fake-model',
    ...overrides,
  } as unknown as NodeJS.ProcessEnv);
}

const healthyDeps = (): AppDeps => ({
  checkDatabase: async () => undefined,
  hooksLoaded: () => 5,
  aiConfigured: () => true,
  projectExists: async (id) => id === 'proj_1' || id === 'proj_2',
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ─── Application startup ──────────────────────────────────────────────────────

describe('createApp()', () => {
  it('builds an Express app and serves requests without listening on a port', async () => {
    const app = createApp(makeEnv(), healthyDeps());
    expect(typeof app).toBe('function');
    expect(typeof app.listen).toBe('function');

    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
  });

  it('applies TRUST_PROXY from the environment and disables x-powered-by', () => {
    const app = createApp(makeEnv({ TRUST_PROXY: '1' }), healthyDeps());
    expect(app.get('trust proxy')).toBe(1);
    expect(app.get('x-powered-by')).toBe(false);
  });

  it('keeps separate rate-limit state per app instance', async () => {
    const a = createApp(makeEnv({ RATE_LIMIT_MAX: '1' }), healthyDeps());
    const b = createApp(makeEnv({ RATE_LIMIT_MAX: '1' }), healthyDeps());

    expect((await request(a).get('/api/nope')).status).toBe(404);
    expect((await request(a).get('/api/nope')).status).toBe(429);
    expect((await request(b).get('/api/nope')).status).toBe(404);
  });
});

// ─── Health and readiness ─────────────────────────────────────────────────────

describe('GET /health and /ready', () => {
  it('/health returns 200 with status ok and an uptime', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps())).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.uptimeSeconds).toBe('number');
  });

  it('/health does not call any dependency (liveness only)', async () => {
    const deps = healthyDeps();
    const checkDatabase = jest.fn(deps.checkDatabase);
    await request(createApp(makeEnv(), { ...deps, checkDatabase })).get('/health');
    expect(checkDatabase).not.toHaveBeenCalled();
  });

  it('/ready returns 200 when database, hooks and AI provider are all healthy', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps())).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ready',
      checks: { database: 'ok', hooks: 'ok', ai: 'ok' },
    });
  });

  it('/ready returns 503 when the database check fails, without leaking the error', async () => {
    const deps = {
      ...healthyDeps(),
      checkDatabase: async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2');
      },
    };
    const res = await request(createApp(makeEnv(), deps)).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('not_ready');
    expect(res.body.checks.database).toBe('fail');
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|hunter2|10\.0\.0\.5/);
  });

  it('/ready returns 503 when no hooks are loaded', async () => {
    const res = await request(createApp(makeEnv(), { ...healthyDeps(), hooksLoaded: () => 0 })).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.hooks).toBe('fail');
  });

  it('/ready returns 503 when no AI provider is configured', async () => {
    const res = await request(createApp(makeEnv(), { ...healthyDeps(), aiConfigured: () => false })).get('/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.ai).toBe('fail');
  });

  it('/ready returns 503 (not a hang) when the database check never resolves', async () => {
    jest.useFakeTimers();
    try {
      const deps = { ...healthyDeps(), checkDatabase: () => new Promise<void>(() => undefined) };
      const server = http.createServer(createApp(makeEnv(), deps));
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const port = (server.address() as AddressInfo).port;

      const pending = new Promise<{ status: number; body: string }>((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port, path: '/ready' }, (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          })
          .on('error', reject);
      });

      // Let the request arrive, then move the clock past the 3 s readiness DB timeout.
      await jest.advanceTimersByTimeAsync(100);
      await jest.advanceTimersByTimeAsync(3_500);
      const result = await pending;
      server.close();

      expect(result.status).toBe(503);
      expect(JSON.parse(result.body).checks.database).toBe('fail');
    } finally {
      jest.useRealTimers();
    }
  });
});

// ─── Helmet and request id ────────────────────────────────────────────────────

describe('security headers (Helmet)', () => {
  it('sets a deny-all CSP, nosniff, no-referrer and cross-origin resource policy', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps())).get('/health');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('does not send HSTS outside production', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps())).get('/health');
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  it('sends HSTS in production', async () => {
    const res = await request(createApp(makeProductionEnv(), healthyDeps())).get('/health');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=15552000/);
    expect(res.headers['strict-transport-security']).toMatch(/includeSubDomains/);
  });

  it('keeps the security headers on 404, 400 and 429 responses', async () => {
    const app = createApp(makeEnv({ RATE_LIMIT_MAX: '2' }), healthyDeps());
    const notFound = await request(app).get('/api/nope');
    const badJson = await request(app)
      .post('/api/projects')
      .set('Content-Type', 'application/json')
      .send('{not json');
    const limited = await request(app).get('/api/nope');

    expect(notFound.status).toBe(404);
    expect(badJson.status).toBe(400);
    expect(limited.status).toBe(429);
    for (const res of [notFound, badJson, limited]) {
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    }
  });

  it('assigns a fresh UUID request id to every response and ignores a client-supplied one', async () => {
    const app = createApp(makeEnv(), healthyDeps());
    const a = await request(app).get('/health').set('X-Request-Id', 'attacker-chosen');
    const b = await request(app).get('/health');
    expect(a.headers['x-request-id']).toMatch(UUID);
    expect(b.headers['x-request-id']).toMatch(UUID);
    expect(a.headers['x-request-id']).not.toBe('attacker-chosen');
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });
});

// ─── Rate limiting ────────────────────────────────────────────────────────────

describe('rate limiting', () => {
  it('returns 429 with a stable error body after the general limit is exceeded', async () => {
    const app = createApp(makeEnv({ RATE_LIMIT_MAX: '3' }), healthyDeps());

    for (let i = 0; i < 3; i++) {
      expect((await request(app).get('/api/nope')).status).toBe(404);
    }
    const res = await request(app).get('/api/nope');

    expect(res.status).toBe(429);
    expect(res.body).toEqual({
      error: { message: 'Too many requests. Please wait a moment and try again.', code: 'RATE_LIMITED' },
    });
    expect(res.headers['ratelimit-limit']).toBeDefined();
    expect(res.headers['ratelimit-remaining']).toBe('0');
    expect(res.headers['x-ratelimit-limit']).toBeUndefined(); // legacy headers are disabled
  });

  it('never throttles /health or /ready, even when the general limit is exhausted', async () => {
    const app = createApp(makeEnv({ RATE_LIMIT_MAX: '1' }), healthyDeps());
    await request(app).get('/api/nope');
    expect((await request(app).get('/api/nope')).status).toBe(429);

    for (let i = 0; i < 5; i++) {
      expect((await request(app).get('/health')).status).toBe(200);
      expect((await request(app).get('/ready')).status).toBe(200);
    }
  });

  it('applies the strict limit to POST /api/projects before the body is validated', async () => {
    const app = createApp(makeEnv({ RATE_LIMIT_CREATE_MAX: '2' }), healthyDeps());

    // Two invalid submissions are validated (400) and still count against the strict limit.
    expect((await request(app).post('/api/projects').send({})).status).toBe(400);
    expect((await request(app).post('/api/projects').send({})).status).toBe(400);
    const third = await request(app).post('/api/projects').send({});

    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe('RATE_LIMITED');
  });

  it('does not apply the strict create limit to read requests', async () => {
    const app = createApp(makeEnv({ RATE_LIMIT_CREATE_MAX: '1' }), healthyDeps());
    for (let i = 0; i < 4; i++) {
      expect((await request(app).get('/api/nope')).status).toBe(404);
    }
  });

  it('keeps CORS and request-id headers on 429 responses so the browser can read them', async () => {
    const app = createApp(makeEnv({ RATE_LIMIT_MAX: '1' }), healthyDeps());
    await request(app).get('/api/nope').set('Origin', FRONTEND);
    const res = await request(app).get('/api/nope').set('Origin', FRONTEND);

    expect(res.status).toBe(429);
    expect(res.headers['access-control-allow-origin']).toBe(FRONTEND);
    expect(res.headers['x-request-id']).toMatch(UUID);
  });
});

// ─── CORS ─────────────────────────────────────────────────────────────────────

describe('CORS', () => {
  it('allows a configured origin on simple requests', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps())).get('/health').set('Origin', FRONTEND);
    expect(res.headers['access-control-allow-origin']).toBe(FRONTEND);
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('rejects an unconfigured origin (no CORS headers are emitted)', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps()))
      .get('/health')
      .set('Origin', 'https://evil.example.com');
    expect(res.status).toBe(200); // CORS is enforced by the browser, not by blocking the server
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers a preflight from an allowed origin with the permitted methods and headers', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps()))
      .options('/api/projects')
      .set('Origin', FRONTEND)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Content-Type');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(FRONTEND);
    expect(res.headers['access-control-allow-methods']).toMatch(/POST/);
    expect(res.headers['access-control-allow-headers']).toMatch(/Content-Type/i);
    expect(res.headers['access-control-allow-methods']).not.toMatch(/DELETE|PUT|PATCH/);
  });

  it('does not grant a preflight to an unconfigured origin', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps()))
      .options('/api/projects')
      .set('Origin', 'https://evil.example.com')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('supports several configured origins and rejects look-alikes', async () => {
    const app = createApp(
      makeEnv({ FRONTEND_URL: 'https://a.example.com, https://b.example.com/' }),
      healthyDeps()
    );
    const a = await request(app).get('/health').set('Origin', 'https://a.example.com');
    const b = await request(app).get('/health').set('Origin', 'https://b.example.com');
    const lookalike = await request(app).get('/health').set('Origin', 'https://a.example.com.evil.io');
    expect(a.headers['access-control-allow-origin']).toBe('https://a.example.com');
    expect(b.headers['access-control-allow-origin']).toBe('https://b.example.com');
    expect(lookalike.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('never answers with a wildcard origin', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps())).get('/health').set('Origin', '*');
    expect(res.headers['access-control-allow-origin']).not.toBe('*');
  });

  it('allows localhost origins only in development with FRONTEND_URL unset', async () => {
    const dev = createApp(makeDevelopmentEnv(), healthyDeps());
    const allowed = await request(dev).get('/health').set('Origin', 'http://localhost:3000');
    const other = await request(dev).get('/health').set('Origin', 'https://evil.example.com');
    expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects localhost origins in production even though they are allowed in development', async () => {
    const res = await request(createApp(makeProductionEnv(), healthyDeps()))
      .get('/health')
      .set('Origin', 'http://localhost:3000');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

// ─── Error handling and request validation ────────────────────────────────────

describe('error handling', () => {
  it('returns a JSON 404 for unknown API paths', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps())).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { message: 'Not found' } });
  });

  it('returns 400 with field-level messages for an invalid project submission', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps()))
      .post('/api/projects')
      .send({ title: 'abc', industry: 'NotAnIndustry' });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Validation failed');
    expect(res.body.error.fields).toMatchObject({
      title: expect.any(String),
      industry: expect.any(String),
      description: expect.any(String),
    });
  });

  it('returns 400 (not 500) for a malformed JSON body without echoing the payload', async () => {
    const res = await request(createApp(makeEnv(), healthyDeps()))
      .post('/api/projects')
      .set('Content-Type', 'application/json')
      .send('{"title": "secret-ish value", ');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message: 'Request body is not valid JSON' } });
    expect(JSON.stringify(res.body)).not.toContain('secret-ish');
  });

  it('returns 413 for a body above the 100 kb limit', async () => {
    const res = await request(createApp(makeEnv({ RATE_LIMIT_CREATE_MAX: '50' }), healthyDeps()))
      .post('/api/projects')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ description: 'x'.repeat(150 * 1024) }));

    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: { message: 'Request body is too large' } });
  });

  it('sanitizes unexpected errors: generic message, correlation id, no stack, path, SQL or extra fields', async () => {
    const app = createApp(makeEnv(), healthyDeps());
    app.get('/__boom', (_req, _res, next) => {
      next(
        Object.assign(
          new Error('SELECT * FROM users WHERE password=hunter2 failed at C:\\secret\\path\\db.ts'),
          { raw: 'the founder idea text', code: 'P2002' }
        )
      );
    });
    // Routes added after createApp() sit behind its own errorHandler, so mount the real one again.
    app.use(errorHandler);

    const res = await request(app).get('/__boom');
    const body = JSON.stringify(res.body);

    expect(res.status).toBe(500);
    expect(res.body.error.message).toBe('An unexpected error occurred');
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    expect(Object.keys(res.body)).toEqual(['error']);
    expect(Object.keys(res.body.error).sort()).toEqual(['message', 'requestId']);
    expect(body).not.toMatch(/hunter2|SELECT|secret|stack|P2002|founder idea|\.ts/);
  });
});

// ─── SSE ──────────────────────────────────────────────────────────────────────

describe('GET /api/sse/:projectId', () => {
  let server: http.Server | undefined;

  afterEach(async () => {
    sseBroadcaster.closeAll();
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  async function listen(env: Env): Promise<number> {
    server = http.createServer(createApp(env, healthyDeps()));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return (server.address() as AddressInfo).port;
  }

  function open(port: number, id: string, origin?: string): Promise<{ req: http.ClientRequest; res: http.IncomingMessage }> {
    return new Promise((resolve, reject) => {
      const req: http.ClientRequest = http.get(
        { host: '127.0.0.1', port, path: `/api/sse/${id}`, headers: origin ? { Origin: origin } : {} },
        (res) => resolve({ req, res })
      );
      req.on('error', reject);
    });
  }

  async function waitFor(predicate: () => boolean, ms = 2_000): Promise<void> {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > ms) throw new Error('condition not met in time');
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it('returns 404 for an unknown project and for a malformed id', async () => {
    const app = createApp(makeEnv(), healthyDeps());
    expect((await request(app).get('/api/sse/unknown_project')).status).toBe(404);
    expect((await request(app).get('/api/sse/bad%20id%3Cscript%3E')).status).toBe(404);
    expect(sseBroadcaster.total()).toBe(0);
  });

  it('streams events with the right headers and releases the subscription when the client leaves', async () => {
    const port = await listen(makeEnv());
    const { req, res } = await open(port, 'proj_1', FRONTEND);

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(res.headers['cache-control']).toMatch(/no-cache/);
    expect(res.headers['x-accel-buffering']).toBe('no');
    expect(res.headers['access-control-allow-origin']).toBe(FRONTEND);
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");

    const first: string = await new Promise((resolve) => res.once('data', (c) => resolve(String(c))));
    expect(first).toContain('event: heartbeat');
    expect(sseBroadcaster.countFor('proj_1')).toBe(1);

    // A broadcast reaches the connected client.
    const next: Promise<string> = new Promise((resolve) => res.once('data', (c) => resolve(String(c))));
    sseBroadcaster.broadcast('proj_1', 'agent_status', { agentType: 'validation', status: 'running' });
    expect(await next).toContain('event: agent_status');

    req.destroy();
    await waitFor(() => sseBroadcaster.countFor('proj_1') === 0);
    expect(sseBroadcaster.total()).toBe(0);
  });

  it('enforces the per-project connection cap with a 503', async () => {
    const port = await listen(makeEnv({ SSE_MAX_PER_PROJECT: '1' }));
    const first = await open(port, 'proj_1');
    expect(first.res.statusCode).toBe(200);

    const second = await open(port, 'proj_1');
    expect(second.res.statusCode).toBe(503);
    second.res.resume();

    // A different project is unaffected.
    const other = await open(port, 'proj_2');
    expect(other.res.statusCode).toBe(200);

    first.req.destroy();
    other.req.destroy();
    await waitFor(() => sseBroadcaster.total() === 0);
  });

  it('enforces the global connection cap with a 503', async () => {
    const port = await listen(makeEnv({ SSE_MAX_CONNECTIONS: '1', SSE_MAX_PER_PROJECT: '5' }));
    const first = await open(port, 'proj_1');
    const second = await open(port, 'proj_2');

    expect(first.res.statusCode).toBe(200);
    expect(second.res.statusCode).toBe(503);
    second.res.resume();

    first.req.destroy();
    await waitFor(() => sseBroadcaster.total() === 0);
  });
});

// ─── requestTimeout (real middleware, isolated) ───────────────────────────────

describe('requestTimeout()', () => {
  function slowApp(ms: number) {
    const app = express();
    app.use(requestTimeout(ms));
    const slow = (_req: express.Request, res: express.Response) => {
      setTimeout(() => {
        if (!res.headersSent) res.json({ ok: true });
      }, 250);
    };
    app.get('/slow', slow);
    app.get('/api/sse/slow', slow);
    app.get('/fast', (_req, res) => {
      res.json({ ok: true });
    });
    return app;
  }

  it('responds 503 REQUEST_TIMEOUT when a request takes too long', async () => {
    const res = await request(slowApp(50)).get('/slow');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('REQUEST_TIMEOUT');
  });

  it('does not interfere with fast requests', async () => {
    const res = await request(slowApp(50)).get('/fast');
    expect(res.status).toBe(200);
  });

  it('exempts SSE paths (long-lived by design)', async () => {
    const res = await request(slowApp(50)).get('/api/sse/slow');
    expect(res.status).toBe(200);
  });
});

// ─── Environment isolation ────────────────────────────────────────────────────

describe('environment behavior', () => {
  it('exposes no AI credentials to tests even though Prisma Client auto-loads packages/backend/.env', () => {
    // createApp()/server.ts were already imported above, which constructs a PrismaClient. Prisma copies
    // .env values into process.env unless the variable is already defined; jest.env.ts defines them empty.
    // The assertion compares against '' so no secret value is ever read into the test output.
    expect(process.env.NODE_ENV).toBe('test');
    for (const name of ['OPENAI_API_KEY', 'OPENAI_COMPATIBLE_API_URL', 'OPENAI_MODEL', 'GEMINI_API_KEY']) {
      expect(process.env[name] ?? '').toBe('');
    }
  });

  it('points tests at the dedicated test database, never the development database', () => {
    expect(process.env.DATABASE_URL).toMatch(/prisma[\\/]test\.db$/);
  });
});
