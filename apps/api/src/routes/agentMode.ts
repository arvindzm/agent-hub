import { Router } from 'express';
import { agentModeToggleSchema } from '@agent-hub/shared';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import type { AgentModeService } from '../services/agentModeService.js';

export function createAgentModeRouter(agentModeService: AgentModeService): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', async (req: AuthenticatedRequest, res, next) => {
    try {
      const state = await agentModeService.getState(req.owner!._id);
      res.json(state);
    } catch (err) {
      next(err);
    }
  });

  router.post('/toggle', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const { enabled } = agentModeToggleSchema.parse(req.body);
      const state = await agentModeService.setEnabled(req.owner!._id, enabled, 'owner');
      res.json(state);
    } catch (err) {
      next(err);
    }
  });

  router.post('/heartbeat', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const state = await agentModeService.renewHeartbeat(req.owner!._id);
      res.json(state);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
