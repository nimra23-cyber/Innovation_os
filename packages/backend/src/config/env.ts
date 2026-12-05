import * as path from 'path';
import * as dotenv from 'dotenv';
import { z } from 'zod';

/**
 * Centralized, validated environment configuration.
 *
 * - Validation errors list variable NAMES and reasons only. Values are never
 *   included in messages or logs.
 * - `.env` is loaded explicitly (never overriding real environment variables)
 *   and only in development. It is skipped in production (the host injects
 *   variables) and in test (tests must never read a developer's credentials).
 */

const intFromEnv = (def: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(def);

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined));

const providerName = z.enum(['gemini', 'openai-compatible']);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: intFromEnv(3001, 1, 65535),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  // Database
  DATABASE_URL: z.string().min(1, 'is required'),
  DIRECT_URL: optionalString,

  // HTTP surface
  FRONTEND_URL: optionalString, // comma-separated list of allowed browser origins
  TRUST_PROXY: intFromEnv(0, 0, 10), // number of reverse-proxy hops (Render/Fly: 1)
  REQUEST_TIMEOUT_MS: intFromEnv(30_000, 1_000, 300_000),
  SHUTDOWN_GRACE_MS: intFromEnv(20_000, 1_000, 120_000),
  SSE_HEARTBEAT_MS: intFromEnv(25_000, 5_000, 120_000),
  SSE_MAX_CONNECTIONS: intFromEnv(500, 1, 100_000),
  SSE_MAX_PER_PROJECT: intFromEnv(10, 1, 1_000),

  // Rate limiting (per client IP)
  RATE_LIMIT_WINDOW_MS: intFromEnv(15 * 60_000, 1_000, 24 * 3_600_000),
  RATE_LIMIT_MAX: intFromEnv(300, 1, 100_000),
  RATE_LIMIT_CREATE_MAX: intFromEnv(5, 1, 10_000), // POST /api/projects per window
  RATE_LIMIT_ACTION_MAX: intFromEnv(10, 1, 10_000), // retry / regenerate per window

  // Content locations (default: resolved relative to the monorepo root)
  STEERING_DIR: optionalString,
  HOOKS_DIR: optionalString,

  // AI providers
  LLM_PRIMARY_PROVIDER: providerName.optional(),
  LLM_FALLBACK_PROVIDER: z.union([providerName, z.literal('none')]).optional(),
  LLM_TIMEOUT_MS: intFromEnv(60_000, 1_000, 600_000),
  LLM_MAX_RETRIES: intFromEnv(3, 0, 10),
  LLM_RETRY_BASE_MS: intFromEnv(1_000, 50, 60_000),
  LLM_MAX_CONCURRENCY: intFromEnv(2, 1, 20),

  GEMINI_API_KEY: optionalString,
  GEMINI_MODEL: optionalString,
  OPENAI_COMPATIBLE_API_URL: optionalString,
  OPENAI_API_KEY: optionalString,
  OPENAI_MODEL: optionalString,

  // Optional pricing (USD per 1M tokens). Cost is only estimated when set.
  GEMINI_PRICE_INPUT_PER_1M: z.coerce.number().nonnegative().optional(),
  GEMINI_PRICE_OUTPUT_PER_1M: z.coerce.number().nonnegative().optional(),
  OPENAI_PRICE_INPUT_PER_1M: z.coerce.number().nonnegative().optional(),
  OPENAI_PRICE_OUTPUT_PER_1M: z.coerce.number().nonnegative().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n - ${issues.join('\n - ')}`);
    this.name = 'EnvValidationError';
  }
}

let dotenvLoaded = false;

/** Loads packages/backend/.env into process.env (never overrides existing values). */
export function loadDotEnv(): void {
  // Production: the host injects variables. Test: never read a developer's real credentials.
  if (dotenvLoaded || process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test') {
    return;
  }
  dotenvLoaded = true;
  // src/config → ../../.env and dist/config → ../../.env both resolve to packages/backend/.env
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
}

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = EnvSchema.safeParse(source);
  const issues: string[] = [];

  if (!result.success) {
    for (const issue of result.error.issues) {
      issues.push(`${issue.path.join('.') || '(root)'}: ${issue.message}`);
    }
    throw new EnvValidationError(issues);
  }

  const env = result.data;

  const hasGemini = Boolean(env.GEMINI_API_KEY);
  const hasOpenAI = Boolean(env.OPENAI_COMPATIBLE_API_URL);

  if (env.NODE_ENV !== 'test') {
    if (!hasGemini && !hasOpenAI) {
      issues.push(
        'GEMINI_API_KEY or OPENAI_COMPATIBLE_API_URL: at least one AI provider must be configured'
      );
    }
    if (hasGemini && !env.GEMINI_MODEL) {
      issues.push('GEMINI_MODEL: is required when GEMINI_API_KEY is set');
    }
    if (hasOpenAI && !env.OPENAI_API_KEY) {
      issues.push('OPENAI_API_KEY: is required when OPENAI_COMPATIBLE_API_URL is set');
    }
    if (hasOpenAI && !env.OPENAI_MODEL) {
      issues.push('OPENAI_MODEL: is required when OPENAI_COMPATIBLE_API_URL is set');
    }
    if (env.LLM_PRIMARY_PROVIDER === 'gemini' && !hasGemini) {
      issues.push('LLM_PRIMARY_PROVIDER=gemini requires GEMINI_API_KEY');
    }
    if (env.LLM_PRIMARY_PROVIDER === 'openai-compatible' && !hasOpenAI) {
      issues.push('LLM_PRIMARY_PROVIDER=openai-compatible requires OPENAI_COMPATIBLE_API_URL');
    }
    if (env.LLM_FALLBACK_PROVIDER === 'gemini' && !hasGemini) {
      issues.push('LLM_FALLBACK_PROVIDER=gemini requires GEMINI_API_KEY');
    }
    if (env.LLM_FALLBACK_PROVIDER === 'openai-compatible' && !hasOpenAI) {
      issues.push('LLM_FALLBACK_PROVIDER=openai-compatible requires OPENAI_COMPATIBLE_API_URL');
    }
  }

  if (env.OPENAI_COMPATIBLE_API_URL) {
    try {
      const u = new URL(env.OPENAI_COMPATIBLE_API_URL);
      if (u.protocol !== 'https:' && env.NODE_ENV === 'production') {
        issues.push('OPENAI_COMPATIBLE_API_URL: must use https in production');
      }
    } catch {
      issues.push('OPENAI_COMPATIBLE_API_URL: must be a valid URL');
    }
  }

  if (env.NODE_ENV === 'production') {
    if (!env.FRONTEND_URL) {
      issues.push('FRONTEND_URL: is required in production (comma-separated allowed origins)');
    }
    if (env.DATABASE_URL.startsWith('file:')) {
      issues.push('DATABASE_URL: SQLite file databases are not supported in production');
    }
  }

  if (env.FRONTEND_URL) {
    for (const origin of parseOrigins(env.FRONTEND_URL)) {
      try {
        const u = new URL(origin);
        if (u.pathname !== '/' || u.search || u.hash) {
          issues.push(`FRONTEND_URL: "${origin}" must be an origin only (no path or query)`);
        }
        if (env.NODE_ENV === 'production' && (origin === '*' || u.protocol !== 'https:')) {
          issues.push('FRONTEND_URL: production origins must use https and must not be "*"');
        }
      } catch {
        issues.push('FRONTEND_URL: contains an invalid origin');
      }
    }
  }

  if (issues.length > 0) throw new EnvValidationError(issues);
  return env;
}

export function parseOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

let cached: Env | null = null;

export function loadEnv(): Env {
  loadDotEnv();
  cached = parseEnv(process.env);
  return cached;
}

export function getEnv(): Env {
  return cached ?? loadEnv();
}

/** For tests only. */
export function resetEnvCache(): void {
  cached = null;
}

/** Safe-to-log summary: booleans and non-secret settings only. */
export function describeEnv(env: Env): Record<string, unknown> {
  return {
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    frontendOrigins: parseOrigins(env.FRONTEND_URL).length,
    database: env.DATABASE_URL.startsWith('file:') ? 'sqlite-file' : 'url-configured',
    geminiConfigured: Boolean(env.GEMINI_API_KEY),
    openaiCompatibleConfigured: Boolean(env.OPENAI_COMPATIBLE_API_URL),
    trustProxy: env.TRUST_PROXY,
  };
}
