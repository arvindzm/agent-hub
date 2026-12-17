import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { Router, type Response } from 'express';
import { loginSchema, registerSchema, verifyEmailSchema } from '@agent-hub/shared';
import type { MausBotClient } from '@agent-hub/mausbot-client';
import type { ApiConfig } from '../config.js';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  hashToken,
  requireOwnerAuth,
  signCsrfToken,
  type AuthenticatedRequest,
} from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { createAuthRateLimiter } from '../middleware/rateLimit.js';
import { SessionModel } from '../models/Session.js';
import { UserModel, type UserDocument } from '../models/User.js';
import { ensureOwnerDefaultAgents } from '../seed.js';
import type { AgentModeService } from '../services/agentModeService.js';
import { writeAuditEvent } from '../services/auditService.js';
import type { Mailer } from '../services/mailer.js';
import type { TaskQueueAdapter } from '../services/queue.js';

function toUserDTO(user: UserDocument) {
  return {
    id: String(user._id),
    email: user.email,
    name: user.name,
    role: user.role,
    emailVerified: user.emailVerified,
    keepAgentsActiveOnClose: user.keepAgentsActiveOnClose,
    createdAt: user.createdAt.toISOString(),
  };
}

export interface AuthRouterDeps {
  config: ApiConfig;
  mailer: Mailer;
  mausbotClient: MausBotClient;
  agentModeService: AgentModeService;
  taskQueue: TaskQueueAdapter;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const limiter = createAuthRateLimiter();

  function setSessionCookies(
    res: Response,
    rawToken: string,
    csrfToken: string,
    expiresAt: Date,
  ): void {
    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      secure: deps.config.COOKIE_SECURE,
      sameSite: deps.config.COOKIE_SAME_SITE,
      expires: expiresAt,
      path: '/',
    });
    res.cookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure: deps.config.COOKIE_SECURE,
      sameSite: deps.config.COOKIE_SAME_SITE,
      expires: expiresAt,
      path: '/',
    });
  }

  async function issueSession(res: Response, user: UserDocument): Promise<string> {
    const rawToken = randomBytes(32).toString('hex');
    const csrfSecret = randomBytes(32).toString('hex');
    const expiresAt = new Date(
      Date.now() + deps.config.SESSION_TTL_HOURS * 60 * 60 * 1000,
    );

    const session = await SessionModel.create({
      userId: user._id,
      tokenHash: hashToken(rawToken),
      csrfSecret,
      expiresAt,
    });

    const csrfToken = signCsrfToken(String(session._id), csrfSecret);
    setSessionCookies(res, rawToken, csrfToken, expiresAt);
    return csrfToken;
  }

  router.get('/status', async (_req, res) => {
    const ownerCount = await UserModel.countDocuments({ role: 'owner' });
    res.json({
      hasOwner: ownerCount > 0,
      emailVerificationRequired: deps.config.EMAIL_VERIFICATION_REQUIRED,
    });
  });

  router.post('/register', limiter, async (req, res, next) => {
    try {
      const existingOwner = await UserModel.countDocuments({ role: 'owner' });
      if (existingOwner > 0) {
        res.status(409).json({
          error: 'Single-owner instance already initialized. Please sign in.',
        });
        return;
      }

      const input = registerSchema.parse(req.body);
      const passwordHash = await argon2.hash(input.password, {
        type: argon2.argon2id,
      });

      const rawVerifyToken = randomBytes(24).toString('hex');
      const emailVerified = !deps.config.EMAIL_VERIFICATION_REQUIRED;

      const user = await UserModel.create({
        email: input.email.toLowerCase(),
        name: input.name,
        passwordHash,
        role: 'owner',
        emailVerified,
        emailVerificationTokenHash: hashToken(rawVerifyToken),
        emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        keepAgentsActiveOnClose: false,
      });

      await ensureOwnerDefaultAgents(user._id, deps.mausbotClient);
      await writeAuditEvent({
        ownerId: user._id,
        actorType: 'owner',
        action: 'auth.owner_registered',
        targetType: 'user',
        targetId: String(user._id),
      });

      const verifyUrl = `${deps.config.APP_ORIGIN}/verify-email?token=${rawVerifyToken}`;
      await deps.mailer.sendVerificationEmail(user.email, verifyUrl);

      const csrfToken = await issueSession(res, user);
      res.status(201).json({
        user: toUserDTO(user),
        csrfToken,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', limiter, async (req, res, next) => {
    try {
      const input = loginSchema.parse(req.body);
      const user = await UserModel.findOne({ email: input.email.toLowerCase() });

      if (!user || !(await argon2.verify(user.passwordHash, input.password))) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }

      if (deps.config.EMAIL_VERIFICATION_REQUIRED && !user.emailVerified) {
        res.status(403).json({
          error: 'Email verification required before signing in.',
        });
        return;
      }

      await ensureOwnerDefaultAgents(user._id, deps.mausbotClient);
      await writeAuditEvent({
        ownerId: user._id,
        actorType: 'owner',
        action: 'auth.login',
        targetType: 'user',
        targetId: String(user._id),
      });

      const csrfToken = await issueSession(res, user);
      res.json({ user: toUserDTO(user), csrfToken });
    } catch (err) {
      next(err);
    }
  });

  router.post('/verify-email', limiter, async (req, res, next) => {
    try {
      const input = verifyEmailSchema.parse(req.body);
      const tokenHash = hashToken(input.token);
      const user = await UserModel.findOne({
        emailVerificationTokenHash: tokenHash,
        emailVerificationExpiresAt: { $gt: new Date() },
      });

      if (!user) {
        res.status(400).json({ error: 'Invalid or expired verification token' });
        return;
      }

      user.emailVerified = true;
      user.emailVerificationTokenHash = undefined;
      user.emailVerificationExpiresAt = undefined;
      await user.save();

      await writeAuditEvent({
        ownerId: user._id,
        actorType: 'owner',
        action: 'auth.email_verified',
        targetType: 'user',
        targetId: String(user._id),
      });

      res.json({ verified: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/refresh', requireOwnerAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const session = req.sessionDoc!;
      const user = req.owner!;
      const newExpiresAt = new Date(
        Date.now() + deps.config.SESSION_TTL_HOURS * 60 * 60 * 1000,
      );
      session.expiresAt = newExpiresAt;
      await session.save();

      const csrfToken = signCsrfToken(String(session._id), session.csrfSecret);
      const rawToken = req.cookies?.[SESSION_COOKIE_NAME] as string;
      setSessionCookies(res, rawToken, csrfToken, newExpiresAt);

      res.json({ user: toUserDTO(user), csrfToken });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', requireOwnerAuth, requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const owner = req.owner!;
      const session = req.sessionDoc!;

      session.revokedAt = new Date();
      await session.save();

      await deps.agentModeService.disableAndInterruptOnLogout(
        owner._id,
        deps.mausbotClient,
        deps.taskQueue,
      );

      await writeAuditEvent({
        ownerId: owner._id,
        actorType: 'owner',
        action: 'auth.logout',
        targetType: 'session',
        targetId: String(session._id),
      });

      res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      res.clearCookie(CSRF_COOKIE_NAME, { path: '/' });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireOwnerAuth, (req: AuthenticatedRequest, res) => {
    const session = req.sessionDoc!;
    const csrfToken = signCsrfToken(String(session._id), session.csrfSecret);
    res.json({ user: toUserDTO(req.owner!), csrfToken });
  });

  return router;
}
