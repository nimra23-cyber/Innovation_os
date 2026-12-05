import { Request, Response, NextFunction } from 'express';
import { ValidationError, NotFoundError, ConflictError } from '../lib/errors';
import logger from '../lib/logger';

interface HttpishError extends Error {
  type?: string;
  status?: number;
}

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  next: NextFunction,
): void {
  logger.error({ err, method: req.method, path: req.path, requestId: req.id }, err.message);

  if (err instanceof ValidationError) {
    res.status(400).json({
      error: {
        message: err.message,
        fields: err.fields,
      },
    });
    return;
  }

  if (err instanceof NotFoundError) {
    res.status(404).json({
      error: {
        message: err.message,
      },
    });
    return;
  }

  if (err instanceof ConflictError) {
    res.status(409).json({
      error: {
        message: err.message,
      },
    });
    return;
  }

  // Errors raised by express.json(): malformed or oversized bodies are client errors, not 500s.
  const httpErr = err as HttpishError;
  if (httpErr.type === 'entity.parse.failed') {
    res.status(400).json({ error: { message: 'Request body is not valid JSON' } });
    return;
  }
  if (httpErr.type === 'entity.too.large') {
    res.status(413).json({ error: { message: 'Request body is too large' } });
    return;
  }

  // Never leak internals. The correlation id lets support find the full error in the logs.
  res.status(500).json({
    error: {
      message: 'An unexpected error occurred',
      ...(req.id ? { requestId: req.id } : {}),
    },
  });
}
