import pino from 'pino';

const isProduction = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';

/**
 * Error serializer that keeps diagnostics but never dumps arbitrary enumerable
 * properties. Some errors (e.g. AgentParseError) carry the raw model output,
 * which can contain user-submitted idea text; that must not reach the logs.
 */
function safeError(err: unknown): Record<string, unknown> | unknown {
  if (!(err instanceof Error)) return err;
  const out: Record<string, unknown> = { type: err.name, message: err.message, stack: err.stack };
  const agentType = (err as { agentType?: unknown }).agentType;
  if (typeof agentType === 'string') out.agentType = agentType;
  return out;
}

const logger = pino({
  level: process.env.LOG_LEVEL ?? (isTest ? 'warn' : 'info'),
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      '*.apiKey',
      '*.api_key',
      '*.authorization',
      '*.password',
      '*.token',
      '*.secret',
    ],
    censor: '[REDACTED]',
  },
  serializers: { err: safeError, error: safeError },
  ...(!isProduction &&
    !isTest && {
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
    }),
});

export { logger };
export default logger;
