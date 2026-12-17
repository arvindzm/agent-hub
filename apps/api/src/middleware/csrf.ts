import type { NextFunction, Response } from 'express';
import {
  CSRF_COOKIE_NAME,
  verifyCsrfToken,
  type AuthenticatedRequest,
} from './auth.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function requireCsrf(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  if (SAFE_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  if (!req.sessionDoc) {
    res.status(401).json({ error: 'Authentication required before CSRF validation' });
    return;
  }

  const headerToken = req.header('x-csrf-token');
  const cookieToken = req.cookies?.[CSRF_COOKIE_NAME] as string | undefined;

  if (!headerToken || !cookieToken || headerToken !== cookieToken) {
    res.status(403).json({ error: 'CSRF token missing or mismatched' });
    return;
  }

  const valid = verifyCsrfToken(
    headerToken,
    req.sessionDoc.csrfSecret,
    String(req.sessionDoc._id),
  );

  if (!valid) {
    res.status(403).json({ error: 'Invalid CSRF token signature' });
    return;
  }

  next();
}
