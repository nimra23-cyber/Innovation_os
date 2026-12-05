/**
 * Jest `setupFiles` entry: runs in every test file BEFORE any application module is loaded.
 *
 * Why this exists
 * ---------------
 * Prisma Client reads `packages/backend/.env` and copies its values into `process.env` the moment a
 * `PrismaClient` is constructed, regardless of NODE_ENV and regardless of our own `loadDotEnv()`
 * (which correctly skips test). Left alone, any test that imports `lib/prisma` could silently run
 * with a developer's real AI credentials, or against their development database.
 *
 * Prisma's loader never overrides a variable that is already defined, so defining these names
 * here (empty = "not configured") makes the test environment hermetic. No value is ever read.
 */
import * as path from 'path';

const env = process.env as Record<string, string | undefined>;

env.NODE_ENV = 'test';
env.LOG_LEVEL ??= 'silent';

// Tests that touch a real database use the dedicated test database, never dev.db.
env.DATABASE_URL ??= `file:${path.resolve(__dirname, '../../../prisma/test.db')}`;

const NOT_CONFIGURED_IN_TESTS = [
  'DATABASE_PROVIDER',
  'DIRECT_URL',
  'FRONTEND_URL',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'OPENAI_COMPATIBLE_API_URL',
  'OPENAI_API_KEY',
  'OPENAI_MODEL',
  'LLM_PRIMARY_PROVIDER',
  'LLM_FALLBACK_PROVIDER',
  'FUNDING_AGENT_ENABLED',
  'MENTOR_AGENT_ENABLED',
  'PITCH_AGENT_ENABLED',
  'AI_ADVISOR_ENABLED',
  'AUTH_ENABLED',
];

for (const name of NOT_CONFIGURED_IN_TESTS) {
  if (!(name in env)) env[name] = '';
}
