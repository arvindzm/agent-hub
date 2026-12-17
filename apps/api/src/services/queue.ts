import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const TASK_QUEUE_NAME = 'agent-hub-tasks';

export interface TaskJobPayload {
  ownerId: string;
  taskId: string;
  runId: string;
  agentKey: string;
  action: 'execute' | 'resume_after_approval';
  approvalId?: string;
  approved?: boolean;
  idempotencyKey?: string;
}

export interface TaskQueueAdapter {
  enqueueTask(payload: TaskJobPayload): Promise<void>;
  cancelQueuedForOwner(ownerId: string): Promise<number>;
  close(): Promise<void>;
}

export function createBullTaskQueue(redisUrl: string): TaskQueueAdapter {
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
  });
  const queue = new Queue<TaskJobPayload>(TASK_QUEUE_NAME, { connection });

  return {
    async enqueueTask(payload: TaskJobPayload) {
      const jobId =
        payload.action === 'resume_after_approval' && payload.idempotencyKey
          ? `resume-${payload.idempotencyKey}`
          : `task-${payload.taskId}-run-${payload.runId}`;

      await queue.add(payload.action, payload, {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      });
    },
    async cancelQueuedForOwner(ownerId: string): Promise<number> {
      const waiting = await queue.getJobs(['waiting', 'delayed']);
      let removed = 0;
      for (const job of waiting) {
        if (job.data.ownerId === ownerId) {
          await job.remove();
          removed += 1;
        }
      }
      return removed;
    },
    async close() {
      await queue.close();
      await connection.quit().catch(() => undefined);
    },
  };
}
