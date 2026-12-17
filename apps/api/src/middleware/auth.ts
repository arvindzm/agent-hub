import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { SessionModel, type SessionDocument } from '../models/Session.js';
import { UserModel, type UserDocument } from '../models/User.js';

export const SESSION_COOKIE_NAME = 'agent_hub_session';
export const CSRF_COOKIE_NAME = 'agent_hub_csrf';

export interface AuthenticatedRequest extends Request {
  owner?: UserDocument;
  sessionDoc?: SessionDocument;
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function signCsrfToken(sessionId: string, csrfSecret: string): string {
  const sig = createHmac('sha256', csrfSecret).update(sessionId).digest('hex');
  return `${sessionId}.${sig}`;
}

export function verifyCsrfToken(token: string, csrfSecret: string, expectedSessionId: string): boolean {
  const expected = signCsrfToken(expectedSessionId, csrfSecret);
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function requireOwnerAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const rawToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (!rawToken) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const tokenHash = hashToken(rawToken);
  const session = await SessionModel.findOne({
    tokenHash,
    revokedAt: { $exists: false },
    expiresAt: { $gt: new Date() },
  });

  if (!session) {
    res.status(401).json({ error: 'Session invalid or expired' });
    return;
  }

  const user = await UserModel.findById(session.userId);
  if (!user || user.role !== 'owner') {
    res.status(403).json({ error: 'Owner role required' });
    return;
  }

  req.owner = user;
  req.sessionDoc = session;
  next();
}
