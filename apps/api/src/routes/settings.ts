import { Router } from 'express';
import { updateSettingsSchema } from '@agent-hub/shared';
import type { MausBotClient } from '@agent-hub/mausbot-client';
import type { ApiConfig } from '../config.js';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { writeAuditEvent } from '../services/auditService.js';
import type { Mailer } from '../services/mailer.js';

export interface SettingsRouterDeps {
  config: ApiConfig;
  mailer: Mailer;
  mausbotClient: MausBotClient;
}

export function createSettingsRouter(deps: SettingsRouterDeps): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', async (req: AuthenticatedRequest, res, next) => {
    try {
      const owner = req.owner!;
      const mausbotHealth = await deps.mausbotClient.health();

      res.json({
        profile: {
          email: owner.email,
          name: owner.name,
          emailVerified: owner.emailVerified,
          keepAgentsActiveOnClose: owner.keepAgentsActiveOnClose,
        },
        emailStatus: {
          ...deps.mailer.getStatusSummary(),
          verificationRequired: deps.config.EMAIL_VERIFICATION_REQUIRED,
        },
        mausbot: mausbotHealth,
        agentModeConfig: {
          leaseTtlSeconds: deps.config.AGENT_LEASE_TTL_SECONDS,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const owner = req.owner!;
      const input = updateSettingsSchema.parse(req.body);

      if (input.name !== undefined) {
        owner.name = input.name;
      }
      if (input.keepAgentsActiveOnClose !== undefined) {
        owner.keepAgentsActiveOnClose = input.keepAgentsActiveOnClose;
      }
      await owner.save();

      await writeAuditEvent({
        ownerId: owner._id,
        actorType: 'owner',
        action: 'settings.updated',
        targetType: 'user',
        targetId: String(owner._id),
        metadata: {
          keepAgentsActiveOnClose: owner.keepAgentsActiveOnClose,
        },
      });

      res.json({
        profile: {
          email: owner.email,
          name: owner.name,
          emailVerified: owner.emailVerified,
          keepAgentsActiveOnClose: owner.keepAgentsActiveOnClose,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
