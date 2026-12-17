import { Router } from 'express';
import { createMemorySchema } from '@agent-hub/shared';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { AgentModel } from '../models/Agent.js';
import { MemoryModel, type MemoryDocument } from '../models/Memory.js';
import { writeAuditEvent } from '../services/auditService.js';

function toMemoryDTO(doc: MemoryDocument) {
  return {
    id: String(doc._id),
    agentKey: doc.agentKey,
    content: doc.content,
    source: doc.source,
    relevance: doc.relevance,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function createMemoriesRouter(): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const agentKey = typeof req.query.agentKey === 'string' ? req.query.agentKey : undefined;
      const filter: Record<string, unknown> = { ownerId };
      if (agentKey) filter.agentKey = agentKey;

      const memories = await MemoryModel.find(filter).sort({ createdAt: -1 }).limit(200);
      res.json({ memories: memories.map(toMemoryDTO) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const input = createMemorySchema.parse(req.body);

      const agent = await AgentModel.findOne({ ownerId, key: input.agentKey });
      if (!agent) {
        res.status(404).json({ error: `Unknown agent "${input.agentKey}"` });
        return;
      }

      const memory = await MemoryModel.create({
        ownerId,
        agentKey: input.agentKey,
        content: input.content,
        source: input.source,
        relevance: input.relevance,
      });

      const count = await MemoryModel.countDocuments({ ownerId, agentKey: input.agentKey });
      agent.memoryCount = count;
      await agent.save();

      await writeAuditEvent({
        ownerId,
        actorType: 'owner',
        action: 'memory.created',
        targetType: 'memory',
        targetId: String(memory._id),
        metadata: { agentKey: input.agentKey },
      });

      res.status(201).json({ memory: toMemoryDTO(memory) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const deleted = await MemoryModel.findOneAndDelete({ _id: req.params.id, ownerId });
      if (!deleted) {
        res.status(404).json({ error: 'Memory not found' });
        return;
      }

      const count = await MemoryModel.countDocuments({ ownerId, agentKey: deleted.agentKey });
      await AgentModel.updateOne(
        { ownerId, key: deleted.agentKey },
        { $set: { memoryCount: count } },
      );

      await writeAuditEvent({
        ownerId,
        actorType: 'owner',
        action: 'memory.deleted',
        targetType: 'memory',
        targetId: String(deleted._id),
        metadata: { agentKey: deleted.agentKey },
      });

      res.json({ deleted: true, id: String(deleted._id) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
