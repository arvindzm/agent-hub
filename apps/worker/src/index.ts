import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import mongoose from 'mongoose';
import { redactSensitive, type StreamEvent } from '@agent-hub/shared';
import { createMausBotClient } from '@agent-hub/mausbot-client';
import { loadWorkerConfig } from './config.js';
import {
  AgentModeStateModel,
  ApprovalModel,
  AuditLogModel,
  RunModel,
  TaskModel,
  UserModel,
} from './models.js';
import { processWorkerJob, type WorkerJobData, type WorkerStore } from './processor.js';

const TASK_QUEUE_NAME = 'agent-hub-tasks';
const STREAM_CHANNEL = 'agent-hub:events';

async function main() {
  const config = loadWorkerConfig();
  await mongoose.connect(config.MONGO_URI);

  const connection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  const publisher = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

  const mausbotClient = createMausBotClient({
    mode: config.MAUSBOT_MODE,
    liveEnabled: config.MAUSBOT_LIVE_ENABLED,
    cliPath: config.MAUSBOT_CLI_PATH,
    serverUrl: config.OPENMAUSBOT_URL,
    tokenFile: config.OPENMAUSBOT_TOKEN_FILE,
    timeoutMs: config.MAUSBOT_REQUEST_TIMEOUT_MS,
    taskTimeoutMs: config.MAUSBOT_TASK_TIMEOUT_MS,
  });

  const store: WorkerStore = {
    async isOwnerLeaseValid(ownerId, now = new Date()) {
      const [user, state] = await Promise.all([
        UserModel.findById(ownerId).select('role keepAgentsActiveOnClose'),
        AgentModeStateModel.findOne({ ownerId }),
      ]);
      if (!user || user.role !== 'owner' || !state || !state.enabled) {
        return false;
      }
      if (user.keepAgentsActiveOnClose) {
        return true;
      }
      return Boolean(state.leaseExpiresAt && state.leaseExpiresAt.getTime() > now.getTime());
    },

    async getTask(ownerId, taskId) {
      const t = await TaskModel.findOne({ _id: taskId, ownerId });
      if (!t) return null;
      return {
        id: String(t._id),
        prompt: t.prompt,
        assignedAgentKey: t.assignedAgentKey,
        status: t.status,
        simulateOutcome: t.simulateOutcome,
      };
    },

    async getRun(ownerId, runId) {
      const r = await RunModel.findOne({ _id: runId, ownerId });
      if (!r) return null;
      return {
        id: String(r._id),
        mausbotTaskId: r.mausbotTaskId,
        mausbotBotTarget: r.mausbotBotTarget,
        mausbotThreadId: r.mausbotThreadId,
        mausbotSinceMs: r.mausbotSinceMs,
        mausbotSendId: r.mausbotSendId,
        status: r.status,
      };
    },

    async transitionTaskAndRunAtomic(input) {
      const taskUpdate: Record<string, unknown> = { status: input.nextTaskStatus };
      if (input.requiresApproval !== undefined) taskUpdate.requiresApproval = input.requiresApproval;
      if (input.errorMessage !== undefined) taskUpdate.errorMessage = input.errorMessage;

      const updatedTask = await TaskModel.findOneAndUpdate(
        { _id: input.taskId, ownerId: input.ownerId, status: input.expectedTaskStatus },
        { $set: taskUpdate },
        { new: true },
      );

      if (!updatedTask) {
        return false;
      }

      const runUpdate: Record<string, unknown> = { status: input.nextRunStatus };
      if (input.mausbotTaskId !== undefined) runUpdate.mausbotTaskId = input.mausbotTaskId;
      if (input.mausbotBotTarget !== undefined) runUpdate.mausbotBotTarget = input.mausbotBotTarget;
      if (input.mausbotThreadId !== undefined) runUpdate.mausbotThreadId = input.mausbotThreadId;
      if (input.mausbotSinceMs !== undefined) runUpdate.mausbotSinceMs = input.mausbotSinceMs;
      if (input.mausbotSendId !== undefined) runUpdate.mausbotSendId = input.mausbotSendId;
      if (input.mausbotJobState !== undefined) runUpdate.mausbotJobState = input.mausbotJobState;
      if (input.output !== undefined) runUpdate.output = input.output;
      if (input.errorMessage !== undefined) runUpdate.errorMessage = input.errorMessage;
      if (input.logs !== undefined) runUpdate.logs = input.logs;
      if (input.startedAt !== undefined) runUpdate.startedAt = input.startedAt;
      if (input.finishedAt !== undefined) runUpdate.finishedAt = input.finishedAt;

      await RunModel.updateOne(
        { _id: input.runId, ownerId: input.ownerId },
        { $set: runUpdate },
      );

      return true;
    },

    async createApproval(input) {
      const doc = await ApprovalModel.create(input);
      return { id: String(doc._id), idempotencyKey: doc.idempotencyKey };
    },

    async claimApprovedExecution(input) {
      const existing = await ApprovalModel.findOne({
        _id: input.approvalId,
        ownerId: input.ownerId,
      });
      if (existing?.nativeApprovalUnsupported) {
        return 'unsupported_native';
      }

      const claimed = await ApprovalModel.findOneAndUpdate(
        {
          _id: input.approvalId,
          ownerId: input.ownerId,
          idempotencyKey: input.idempotencyKey,
          status: 'approved',
          nativeApprovalUnsupported: { $ne: true },
        },
        { $set: { status: 'executed', executedAt: new Date() } },
        { new: true },
      );

      if (claimed) return 'claimed';

      if (existing?.status === 'executed') {
        return 'already_executed';
      }
      return 'not_approved';
    },

    async writeAudit(input) {
      await AuditLogModel.create({
        ownerId: input.ownerId,
        actorType: 'worker',
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        metadata: input.metadata ? redactSensitive(input.metadata) : undefined,
      });
    },

    async publishEvent(ownerId, event: StreamEvent) {
      await publisher.publish(STREAM_CHANNEL, JSON.stringify({ ownerId, event }));
    },
  };

  const worker = new Worker<WorkerJobData>(
    TASK_QUEUE_NAME,
    async (job) => {
      await processWorkerJob(
        job.data,
        store,
        mausbotClient,
        config.POLL_INTERVAL_MS,
        config.WORKER_MAX_POLLS,
      );
    },
    { connection, concurrency: 4 },
  );

  // Recover any in-flight running tasks persisted in MongoDB after a worker restart
  const recoveryQueue = new Queue<WorkerJobData>(TASK_QUEUE_NAME, { connection });
  const inFlightRuns = await RunModel.find({ status: 'running' }).limit(50);
  for (const r of inFlightRuns) {
    await recoveryQueue.add(
      'execute',
      {
        ownerId: String(r.ownerId),
        taskId: String(r.taskId),
        runId: String(r._id),
        agentKey: r.agentKey,
        action: 'execute',
      },
      { jobId: `recover-${String(r._id)}-${Date.now()}` },
    );
  }
  await recoveryQueue.close();

  console.log(JSON.stringify({ level: 'info', service: 'worker', message: 'Worker started' }));

  const shutdown = async () => {
    await worker.close();
    await connection.quit().catch(() => undefined);
    await publisher.quit().catch(() => undefined);
    await mongoose.disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
