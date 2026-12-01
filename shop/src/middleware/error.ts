import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { HttpError } from '../lib/errors.js';

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: { message: `Route ${req.method} ${req.path} not found`, code: 'NOT_FOUND' } });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  const requestId = res.getHeader('x-request-id');
  if (err instanceof ZodError) {
    const issues = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    const first = issues[0];
    return res.status(400).json({
      error: { message: first ? `${first.path ? `${first.path}: ` : ''}${first.message}` : 'Invalid input', code: 'VALIDATION_ERROR', details: issues },
    });
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: { message: err.message, code: err.code, details: err.details } });
  const e = err as { code?: string; type?: string };
  if (e?.type === 'entity.too.large') return res.status(413).json({ error: { message: 'Request is too large', code: 'TOO_LARGE' } });
  if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: { message: 'Malformed JSON body', code: 'BAD_JSON' } });
  if (typeof e?.code === 'string' && /^23[0-9A-Z]{3}$/.test(e.code))
    return res.status(409).json({ error: { message: e.code === '23505' ? 'A record with the same unique value already exists' : 'The operation violates a data constraint', code: 'CONSTRAINT' } });
  if (typeof e?.code === 'string' && /^22[0-9A-Z]{3}$/.test(e.code))
    return res.status(400).json({ error: { message: 'A value in the request is out of range or invalid', code: 'INVALID_VALUE' } });
  // Logged with the request id, without the body (it may hold personal data).
  // The path comes from the request: never part of the format string.
  console.error('[error] %s %s %s', String(requestId ?? ''), req.method, req.path, err);
  res.status(500).json({ error: { message: 'Internal server error', code: 'INTERNAL', requestId } });
}
