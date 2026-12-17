import { Router } from 'express';
import { approvalDecisionSchema } from '@agent-hub/shared';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { ApprovalModel, type ApprovalDocument } from '../models/Approval.js';
import { TaskModel } from '../models/Task.js';
import type { AgentModeService } from '../services/agentModeService.js';
import { writeAuditEvent } from '../services/auditService.js';
import type { EventBus } from '../services/eventBus.js';
import type { TaskQueueAdapter } from '../services/queue.js';

function toApprovalDTO(doc: ApprovalDocument) {
  return {
    id: String(doc._id),
    taskId: String(doc.taskId),
    runId: String(doc.runId),
    agentKey: doc.agentKey,
    action: doc.action,
    risk: doc.risk,
    reason: doc.reason,
    payloadSummary: doc.payloadSummary,
    idempotencyKey: doc.idempotencyKey,
    nativeApprovalUnsupported: doc.nativeApprovalUnsupported,
    status: doc.status,
    decidedAt: doc.decidedAt?.toISOString(),
    executedAt: doc.executedAt?.toISOString(),
    createdAt: doc.createdAt.toISOString(),
  };
}

export interface ApprovalsRouterDeps {
  agentModeService: AgentModeService;
  taskQueue: TaskQueueAdapter;
  eventBus: EventBus;
}

export function createApprovalsRouter(deps: ApprovalsRouterDeps): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const filter: Record<string, unknown> = { ownerId };
      if (status) filter.status = status;

      const approvals = await ApprovalModel.find(filter).sort({ createdAt: -1 }).limit(100);
      res.json({ approvals: approvals.map(toApprovalDTO) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/decide', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const input = approvalDecisionSchema.parse(req.body);

      const approval = await ApprovalModel.findOne({ _id: req.params.id, ownerId });
      if (!approval) {
        res.status(404).json({ error: 'Approval not found' });
        return;
      }

      if (approval.status !== 'pending') {
        res.status(409).json({
          error: `Approval already decided (${approval.status}).`,
        });
        return;
      }

      if (input.decision === 'approve_once' && approval.nativeApprovalUnsupported) {
        res.status(409).json({
          error:
            'Native OpenMausBot approvals are unsupported in Agent Hub v1 (MCP/CLI v1 boundary). Deny or cancel the task instead.',
        });
        return;
      }

      const modeState = await deps.agentModeService.getState(ownerId);
      if (input.decision === 'approve_once' && (!modeState.enabled || !modeState.leaseActive)) {
        res.status(409).json({
          error: 'Agent Mode must be active with a valid lease to execute approved actions.',
        });
        return;
      }

      const approved = input.decision === 'approve_once';
      approval.status = approved ? 'approved' : 'denied';
      approval.note = input.note;
      approval.decidedAt = new Date();
      await approval.save();

      if (approved) {
        await TaskModel.updateOne(
          { _id: approval.taskId, ownerId, status: 'waiting_for_approval' },
          { $set: { status: 'running' } },
        );
      }

      await deps.taskQueue.enqueueTask({
        ownerId: String(ownerId),
        taskId: String(approval.taskId),
        runId: String(approval.runId),
        agentKey: approval.agentKey,
        action: 'resume_after_approval',
        approvalId: String(approval._id),
        approved,
        idempotencyKey: approval.idempotencyKey,
      });

      await writeAuditEvent({
        ownerId,
        actorType: 'owner',
        action: approved ? 'approval.approved_once' : 'approval.denied',
        targetType: 'approval',
        targetId: String(approval._id),
        metadata: {
          action: approval.action,
          idempotencyKey: approval.idempotencyKey,
        },
      });

      const dto = toApprovalDTO(approval);
      deps.eventBus.emitToOwner(String(ownerId), {
        type: 'approval.updated',
        timestamp: new Date().toISOString(),
        payload: dto as unknown as Record<string, unknown>,
      });

      res.json({ approval: dto });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
