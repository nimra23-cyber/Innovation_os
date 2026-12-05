import { describeEnv, EnvValidationError, parseEnv, parseOrigins } from '../env';

const base = {
  NODE_ENV: 'test',
  DATABASE_URL: 'file:./test.db',
} as unknown as NodeJS.ProcessEnv;

const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://user:pw@db.example.com:5432/app',
  FRONTEND_URL: 'https://app.example.com',
  GEMINI_API_KEY: 'test-key-not-real',
  GEMINI_MODEL: 'some-model',
} as unknown as NodeJS.ProcessEnv;

function issuesFor(source: NodeJS.ProcessEnv): string[] {
  try {
    parseEnv(source);
  } catch (err) {
    if (err instanceof EnvValidationError) return err.issues;
    throw err;
  }
  return [];
}

describe('parseEnv()', () => {
  it('applies safe defaults', () => {
    const env = parseEnv(base);
    expect(env.PORT).toBe(3001);
    expect(env.TRUST_PROXY).toBe(0);
    expect(env.RATE_LIMIT_CREATE_MAX).toBe(5);
    expect(env.LLM_MAX_RETRIES).toBe(3);
  });

  it('requires DATABASE_URL', () => {
    const issues = issuesFor({ NODE_ENV: 'test' } as unknown as NodeJS.ProcessEnv);
    expect(issues.join('\n')).toMatch(/DATABASE_URL/);
  });

  it('rejects out-of-range numbers and invalid enums', () => {
    expect(issuesFor({ ...base, PORT: '70000' }).join('\n')).toMatch(/PORT/);
    expect(issuesFor({ ...base, LOG_LEVEL: 'loud' }).join('\n')).toMatch(/LOG_LEVEL/);
  });

  it('accepts a complete production configuration', () => {
    expect(issuesFor(production)).toEqual([]);
  });

  describe('production rules', () => {
    it('requires FRONTEND_URL', () => {
      const { FRONTEND_URL: _omit, ...rest } = production as Record<string, string>;
      expect(issuesFor(rest as unknown as NodeJS.ProcessEnv).join('\n')).toMatch(/FRONTEND_URL/);
    });

    it('rejects a wildcard or non-https origin', () => {
      expect(issuesFor({ ...production, FRONTEND_URL: '*' }).join('\n')).toMatch(/FRONTEND_URL/);
      expect(
        issuesFor({ ...production, FRONTEND_URL: 'http://app.example.com' }).join('\n')
      ).toMatch(/https/);
    });

    it('rejects an origin that contains a path', () => {
      expect(
        issuesFor({ ...production, FRONTEND_URL: 'https://app.example.com/app' }).join('\n')
      ).toMatch(/origin only/);
    });

    it('rejects SQLite file databases', () => {
      expect(issuesFor({ ...production, DATABASE_URL: 'file:./dev.db' }).join('\n')).toMatch(
        /SQLite/
      );
    });

    it('requires at least one AI provider', () => {
      const { GEMINI_API_KEY: _k, GEMINI_MODEL: _m, ...rest } = production as Record<string, string>;
      expect(issuesFor(rest as unknown as NodeJS.ProcessEnv).join('\n')).toMatch(/AI provider/);
    });

    it('requires a model whenever a provider key is set', () => {
      const { GEMINI_MODEL: _m, ...rest } = production as Record<string, string>;
      expect(issuesFor(rest as unknown as NodeJS.ProcessEnv).join('\n')).toMatch(/GEMINI_MODEL/);
    });

    it('requires an API key with an OpenAI-compatible URL and enforces https', () => {
      const { GEMINI_API_KEY: _k, GEMINI_MODEL: _m, ...rest } = production as Record<string, string>;
      const issues = issuesFor({
        ...rest,
        OPENAI_COMPATIBLE_API_URL: 'http://llm.example.com/v1',
      } as unknown as NodeJS.ProcessEnv).join('\n');
      expect(issues).toMatch(/OPENAI_API_KEY/);
      expect(issues).toMatch(/OPENAI_MODEL/);
      expect(issues).toMatch(/https/);
    });

    it('rejects a primary provider that is not configured', () => {
      expect(issuesFor({ ...production, LLM_PRIMARY_PROVIDER: 'openai-compatible' }).join('\n')).toMatch(
        /LLM_PRIMARY_PROVIDER/
      );
    });
  });

  it('never includes variable VALUES in error messages', () => {
    const secret = 'super-secret-sentinel-value-12345';
    const issues = issuesFor({
      ...production,
      FRONTEND_URL: `http://${secret}.example.com`,
      GEMINI_API_KEY: secret,
      PORT: secret,
      DATABASE_URL: `file:./${secret}.db`,
    });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.join('\n')).not.toContain(secret);
  });
});

describe('parseOrigins()', () => {
  it('splits, trims and strips trailing slashes', () => {
    expect(parseOrigins(' https://a.com/ , https://b.com ,, ')).toEqual([
      'https://a.com',
      'https://b.com',
    ]);
    expect(parseOrigins(undefined)).toEqual([]);
  });
});

describe('describeEnv()', () => {
  it('summarises configuration without exposing secrets', () => {
    const env = parseEnv({
      ...production,
      GEMINI_API_KEY: 'sentinel-secret-key',
    } as unknown as NodeJS.ProcessEnv);
    const text = JSON.stringify(describeEnv(env));
    expect(text).not.toContain('sentinel-secret-key');
    expect(text).not.toContain('db.example.com');
    expect(describeEnv(env)).toMatchObject({ geminiConfigured: true, nodeEnv: 'production' });
  });
});
