import { Router } from 'express';
import { assertTaskTransition, createTaskSchema } from '@agent-hub/shared';
import type { MausBotClient } from '@agent-hub/mausbot-client';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import { AgentModel } from '../models/Agent.js';
import { RunModel, type RunDocument } from '../models/Run.js';
import { TaskModel, type TaskDocument } from '../models/Task.js';
import type { AgentModeService } from '../services/agentModeService.js';
import { writeAuditEvent } from '../services/auditService.js';
import type { EventBus } from '../services/eventBus.js';
import type { TaskQueueAdapter } from '../services/queue.js';

function toTaskDTO(task: TaskDocument) {
  return {
    id: String(task._id),
    title: task.title,
    prompt: task.prompt,
    assignedAgentKey: task.assignedAgentKey,
    status: task.status,
    requiresApproval: task.requiresApproval,
    latestRunId: task.latestRunId ? String(task.latestRunId) : undefined,
    errorMessage: task.errorMessage,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

function toRunDTO(run: RunDocument) {
  return {
    id: String(run._id),
    taskId: String(run.taskId),
    agentKey: run.agentKey,
    status: run.status,
    mausbotTaskId: run.mausbotTaskId,
    mausbotBotTarget: run.mausbotBotTarget,
    mausbotThreadId: run.mausbotThreadId,
    mausbotSinceMs: run.mausbotSinceMs,
    mausbotSendId: run.mausbotSendId,
    mausbotJobState: run.mausbotJobState,
    output: run.output,
    errorMessage: run.errorMessage,
    logs: run.logs,
    startedAt: run.startedAt?.toISOString(),
    finishedAt: run.finishedAt?.toISOString(),
    createdAt: run.createdAt.toISOString(),
  };
}

export interface TasksRouterDeps {
  agentModeService: AgentModeService;
  taskQueue: TaskQueueAdapter;
  mausbotClient: MausBotClient;
  eventBus: EventBus;
}

export function createTasksRouter(deps: TasksRouterDeps): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const agentKey = typeof req.query.agentKey === 'string' ? req.query.agentKey : undefined;
      const filter: Record<string, unknown> = { ownerId };
      if (agentKey) filter.assignedAgentKey = agentKey;

      const tasks = await TaskModel.find(filter).sort({ createdAt: -1 }).limit(100);
      const runs = await RunModel.find({ ownerId }).sort({ createdAt: -1 }).limit(50);

      res.json({
        tasks: tasks.map(toTaskDTO),
        recentRuns: runs.map(toRunDTO),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const input = createTaskSchema.parse(req.body);

      const agent = await AgentModel.findOne({ ownerId, key: input.assignedAgentKey });
      if (!agent) {
        res.status(404).json({ error: `Unknown agent "${input.assignedAgentKey}"` });
        return;
      }

      const modeState = await deps.agentModeService.getState(ownerId);
      const shouldQueue = input.dispatchNow && modeState.enabled && modeState.leaseActive;

      const task = await TaskModel.create({
        ownerId,
        title: input.title,
        prompt: input.prompt,
        assignedAgentKey: input.assignedAgentKey,
        status: shouldQueue ? 'queued' : 'draft',
        requiresApproval: false,
        simulateOutcome: input.simulateOutcome,
      });

      let runDto: ReturnType<typeof toRunDTO> | undefined;
      if (shouldQueue) {
        const run = await RunModel.create({
          ownerId,
          taskId: task._id,
          agentKey: task.assignedAgentKey,
          status: 'queued',
          logs: [
            {
              timestamp: new Date().toISOString(),
              level: 'info',
              message: `Task queued for agent "${task.assignedAgentKey}".`,
            },
          ],
        });
        task.latestRunId = run._id;
        await task.save();

        await deps.taskQueue.enqueueTask({
          ownerId: String(ownerId),
          taskId: String(task._id),
          runId: String(run._id),
          agentKey: task.assignedAgentKey,
          action: 'execute',
        });

        runDto = toRunDTO(run);
      }

      await writeAuditEvent({
        ownerId,
        actorType: 'owner',
        action: shouldQueue ? 'task.created_and_queued' : 'task.created_draft',
        targetType: 'task',
        targetId: String(task._id),
        metadata: { assignedAgentKey: task.assignedAgentKey },
      });

      const taskDto = toTaskDTO(task);
      deps.eventBus.emitToOwner(String(ownerId), {
        type: 'task.updated',
        timestamp: new Date().toISOString(),
        payload: { task: taskDto, run: runDto },
      });

      res.status(201).json({
        task: taskDto,
        run: runDto,
        warning:
          input.dispatchNow && !shouldQueue
            ? 'Agent Mode is off or lease expired; task saved as draft.'
            : undefined,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/dispatch', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const task = await TaskModel.findOne({ _id: req.params.id, ownerId });
      if (!task) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }

      const modeState = await deps.agentModeService.getState(ownerId);
      if (!modeState.enabled || !modeState.leaseActive) {
        res.status(409).json({
          error: 'Agent Mode must be enabled with an active lease to dispatch tasks.',
        });
        return;
      }

      assertTaskTransition(task.status, 'queued');

      const run = await RunModel.create({
        ownerId,
        taskId: task._id,
        agentKey: task.assignedAgentKey,
        status: 'queued',
        logs: [
          {
            timestamp: new Date().toISOString(),
            level: 'info',
            message: `Task dispatched to "${task.assignedAgentKey}".`,
          },
        ],
      });

      task.status = 'queued';
      task.latestRunId = run._id;
      await task.save();

      await deps.taskQueue.enqueueTask({
        ownerId: String(ownerId),
        taskId: String(task._id),
        runId: String(run._id),
        agentKey: task.assignedAgentKey,
        action: 'execute',
      });

      res.json({ task: toTaskDTO(task), run: toRunDTO(run) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/cancel', requireCsrf, async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const task = await TaskModel.findOne({ _id: req.params.id, ownerId });
      if (!task) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }

      assertTaskTransition(task.status, 'cancelled');
      task.status = 'cancelled';
      await task.save();

      if (task.latestRunId) {
        const run = await RunModel.findOne({ _id: task.latestRunId, ownerId });
        if (run) {
          if (run.mausbotTaskId || run.mausbotThreadId) {
            await deps.mausbotClient
              .interruptTask({
                mausbotTaskId: run.mausbotTaskId ?? run.mausbotThreadId!,
                botTarget: run.mausbotBotTarget ?? run.agentKey,
                threadId: run.mausbotThreadId,
              })
              .catch(() => undefined);
          }
          run.status = 'cancelled';
          run.finishedAt = new Date();
          run.logs.push({
            timestamp: new Date().toISOString(),
            level: 'warn',
            message: 'Cancelled by owner.',
          });
          await run.save();
        }
      }

      await writeAuditEvent({
        ownerId,
        actorType: 'owner',
        action: 'task.cancelled',
        targetType: 'task',
        targetId: String(task._id),
      });

      const dto = toTaskDTO(task);
      deps.eventBus.emitToOwner(String(ownerId), {
        type: 'task.updated',
        timestamp: new Date().toISOString(),
        payload: { task: dto },
      });

      res.json({ task: dto });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/runs', async (req: AuthenticatedRequest, res, next) => {
    try {
      const ownerId = req.owner!._id;
      const task = await TaskModel.findOne({ _id: req.params.id, ownerId });
      if (!task) {
        res.status(404).json({ error: 'Task not found' });
        return;
      }
      const runs = await RunModel.find({ ownerId, taskId: task._id }).sort({ createdAt: -1 });
      res.json({ runs: runs.map(toRunDTO) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
