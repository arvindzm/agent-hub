import { Router } from 'express';
import type { MausBotClient } from '@agent-hub/mausbot-client';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { AgentModel, type AgentDocument } from '../models/Agent.js';
import { MemoryModel } from '../models/Memory.js';
import { writeAuditEvent } from '../services/auditService.js';

function toAgentDTO(agent: AgentDocument, memoryCountOverride?: number) {
  return {
    id: String(agent._id),
    key: agent.key,
    name: agent.name,
    role: agent.role,
    description: agent.description,
    permittedTools: agent.permittedTools,
    provider: agent.provider,
    model: agent.modelName,
    health: agent.health,
    memoryCount: memoryCountOverride ?? agent.memoryCount,
    mausbotBotId: agent.mausbotBotId,
    needsSetupReason: agent.needsSetupReason,
    updatedAt: agent.updatedAt.toISOString(),
  };
}

export function createAgentsRouter(mausbotClient: MausBotClient): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const agents = await AgentModel.find({ ownerId }).sort({ key: 1 });
      const counts = await MemoryModel.aggregate<{ _id: string; count: number }>([
        { $match: { ownerId } },
        { $group: { _id: '$agentKey', count: { $sum: 1 } } },
      ]);
      const countMap = new Map(counts.map((c) => [c._id, c.count]));
      res.json({
        agents: agents.map((a) => toAgentDTO(a, countMap.get(a.key) ?? 0)),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:key', async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const agent = await AgentModel.findOne({ ownerId, key: req.params.key });
      if (!agent) {
        res.status(404).json({ error: 'Agent not found' });
        return;
      }
      const memoryCount = await MemoryModel.countDocuments({ ownerId, agentKey: agent.key });
      res.json({ agent: toAgentDTO(agent, memoryCount) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:key/reconcile', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const agent = await AgentModel.findOne({ ownerId, key: req.params.key });
      if (!agent) {
        res.status(404).json({ error: 'Agent not found' });
        return;
      }

      const result = await mausbotClient.reconcileBot({
        agentKey: agent.key,
        name: agent.name,
        role: agent.role,
        permittedTools: agent.permittedTools,
        provider: agent.provider,
        model: agent.modelName,
      });

      if (result.status === 'ok' && result.bot) {
        agent.health = result.bot.health;
        agent.mausbotBotId = result.bot.botId;
        agent.needsSetupReason = undefined;
      } else {
        agent.health = 'needs_setup';
        agent.needsSetupReason = result.needsSetupReason;
      }
      await agent.save();

      await writeAuditEvent({
        ownerId,
        actorType: 'owner',
        action: 'agent.reconciled',
        targetType: 'agent',
        targetId: agent.key,
        metadata: { status: result.status },
      });

      res.json({ agent: toAgentDTO(agent) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
