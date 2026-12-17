import { Router } from 'express';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { AuditLogModel } from '../models/AuditLog.js';

export function createAuditRouter(): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const logs = await AuditLogModel.find({ ownerId }).sort({ createdAt: -1 }).limit(150);
      res.json({
        logs: logs.map((log) => ({
          id: String(log._id),
          actorType: log.actorType,
          action: log.action,
          targetType: log.targetType,
          targetId: log.targetId,
          metadata: log.metadata,
          createdAt: log.createdAt.toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
