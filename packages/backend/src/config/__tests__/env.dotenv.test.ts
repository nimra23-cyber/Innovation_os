/**
 * loadDotEnv() must read `.env` only in development:
 *  - production: variables come from the host's real environment.
 *  - test: tests must never pick up a developer's local credentials.
 *
 * The `dotenv` package is replaced at the library boundary so the test can observe
 * whether a file read was attempted, without touching any real `.env` file.
 */
const config = jest.fn();
jest.mock('dotenv', () => ({ config: (...args: unknown[]) => config(...args) }));

type MutableEnv = Record<string, string | undefined>;

function withNodeEnv<T>(value: string | undefined, fn: () => T): T {
  const env = process.env as MutableEnv;
  const previous = env.NODE_ENV;
  if (value === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previous;
  }
}

function freshLoadDotEnv(): () => void {
  let fn!: () => void;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    fn = (require('../env') as typeof import('../env')).loadDotEnv;
  });
  return fn;
}

beforeEach(() => config.mockClear());

describe('loadDotEnv()', () => {
  it('does not read .env when NODE_ENV=test', () => {
    withNodeEnv('test', () => freshLoadDotEnv()());
    expect(config).not.toHaveBeenCalled();
  });

  it('does not read .env when NODE_ENV=production', () => {
    withNodeEnv('production', () => freshLoadDotEnv()());
    expect(config).not.toHaveBeenCalled();
  });

  it('reads packages/backend/.env in development, exactly once', () => {
    withNodeEnv('development', () => {
      const load = freshLoadDotEnv();
      load();
      load();
    });
    expect(config).toHaveBeenCalledTimes(1);
    const { path: envPath } = config.mock.calls[0][0] as { path: string };
    expect(envPath.replace(/\\/g, '/')).toMatch(/packages\/backend\/\.env$/);
  });

  it('reads .env when NODE_ENV is unset (plain local run)', () => {
    withNodeEnv(undefined, () => freshLoadDotEnv()());
    expect(config).toHaveBeenCalledTimes(1);
  });
});
