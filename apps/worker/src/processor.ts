import { randomUUID } from 'node:crypto';
import {
  assertTaskTransition,
  redactSensitive,
  type ApprovalRisk,
  type RunLogEntry,
  type StreamEvent,
  type TaskStatus,
} from '@agent-hub/shared';
import type { MausBotClient } from '@agent-hub/mausbot-client';

export interface WorkerJobData {
  ownerId: string;
  taskId: string;
  runId: string;
  agentKey: string;
  action: 'execute' | 'resume_after_approval';
  approvalId?: string;
  approved?: boolean;
  idempotencyKey?: string;
}

export interface WorkerStore {
  isOwnerLeaseValid(ownerId: string, now?: Date): Promise<boolean>;
  getTask(ownerId: string, taskId: string): Promise<{
    id: string;
    prompt: string;
    assignedAgentKey: string;
    status: TaskStatus;
    simulateOutcome?: 'success' | 'failure' | 'approval_required' | 'cancel';
  } | null>;
  getRun(ownerId: string, runId: string): Promise<{
    id: string;
    mausbotTaskId?: string;
    mausbotBotTarget?: string;
    mausbotThreadId?: string;
    mausbotSinceMs?: number;
    mausbotSendId?: string;
    status: string;
  } | null>;
  transitionTaskAndRunAtomic(input: {
    ownerId: string;
    taskId: string;
    runId: string;
    expectedTaskStatus: TaskStatus;
    nextTaskStatus: TaskStatus;
    nextRunStatus: string;
    mausbotTaskId?: string;
    mausbotBotTarget?: string;
    mausbotThreadId?: string;
    mausbotSinceMs?: number;
    mausbotSendId?: string;
    mausbotJobState?: string;
    output?: string;
    errorMessage?: string;
    requiresApproval?: boolean;
    logs?: RunLogEntry[];
    startedAt?: Date;
    finishedAt?: Date;
  }): Promise<boolean>;
  createApproval(input: {
    ownerId: string;
    taskId: string;
    runId: string;
    agentKey: string;
    action: string;
    risk: ApprovalRisk;
    reason: string;
    payloadSummary: string;
    idempotencyKey: string;
    nativeApprovalUnsupported?: boolean;
  }): Promise<{ id: string; idempotencyKey: string }>;
  claimApprovedExecution(input: {
    ownerId: string;
    approvalId: string;
    idempotencyKey: string;
  }): Promise<'claimed' | 'already_executed' | 'not_approved' | 'unsupported_native'>;
  writeAudit(input: {
    ownerId: string;
    action: string;
    targetType: string;
    targetId?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  publishEvent(ownerId: string, event: StreamEvent): Promise<void>;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function processWorkerJob(
  job: WorkerJobData,
  store: WorkerStore,
  mausbotClient: MausBotClient,
  pollIntervalMs = 200,
  maxPolls = 30,
): Promise<void> {
  const leaseOk = await store.isOwnerLeaseValid(job.ownerId);
  if (!leaseOk) {
    await store.writeAudit({
      ownerId: job.ownerId,
      action: 'worker.skipped_invalid_lease',
      targetType: 'task',
      targetId: job.taskId,
      metadata: { runId: job.runId, action: job.action },
    });
    return;
  }

  const task = await store.getTask(job.ownerId, job.taskId);
  const run = await store.getRun(job.ownerId, job.runId);
  if (!task || !run) {
    return;
  }

  if (job.action === 'resume_after_approval') {
    await handleApprovalResume(job, task, run, store, mausbotClient);
    return;
  }

  let mausbotTaskId = run.mausbotTaskId;
  let botTarget = run.mausbotBotTarget ?? task.assignedAgentKey;
  let threadId = run.mausbotThreadId;
  let sinceMs = run.mausbotSinceMs;

  if (task.status === 'running' && (threadId || mausbotTaskId)) {
    // Worker restart recovery: resume status checking from persisted MongoDB identifiers
    await store.writeAudit({
      ownerId: job.ownerId,
      action: 'worker.recovered_running_task',
      targetType: 'task',
      targetId: task.id,
      metadata: { runId: run.id, threadId, mausbotTaskId },
    });
  } else {
    if (task.status !== 'queued') {
      return;
    }

    assertTaskTransition('queued', 'running');

    const submitted = await mausbotClient.submitTask({
      taskId: task.id,
      runId: run.id,
      agentKey: task.assignedAgentKey,
      prompt: task.prompt,
      sendId: run.mausbotSendId ?? `ah-${run.id}`,
      simulateOutcome: task.simulateOutcome,
    });

    if (submitted.status === 'needs_setup' || !submitted.mausbotTaskId) {
      assertTaskTransition('queued', 'failed');
      await store.transitionTaskAndRunAtomic({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        expectedTaskStatus: 'queued',
        nextTaskStatus: 'failed',
        nextRunStatus: 'failed',
        errorMessage:
          submitted.needsSetupReason ?? 'MausBot client is not configured for live execution.',
        finishedAt: new Date(),
      });
      await store.writeAudit({
        ownerId: job.ownerId,
        action: 'worker.needs_setup',
        targetType: 'task',
        targetId: task.id,
        metadata: { reason: submitted.needsSetupReason },
      });
      return;
    }

    mausbotTaskId = submitted.mausbotTaskId;
    botTarget = submitted.botTarget ?? task.assignedAgentKey;
    threadId = submitted.threadId;
    sinceMs = submitted.sinceMs;

    const claimed = await store.transitionTaskAndRunAtomic({
      ownerId: job.ownerId,
      taskId: task.id,
      runId: run.id,
      expectedTaskStatus: 'queued',
      nextTaskStatus: 'running',
      nextRunStatus: 'running',
      mausbotTaskId,
      mausbotBotTarget: botTarget,
      mausbotThreadId: threadId,
      mausbotSinceMs: sinceMs,
      mausbotSendId: submitted.sendId,
      startedAt: new Date(),
    });

    if (!claimed) {
      return;
    }

    await store.publishEvent(job.ownerId, {
      type: 'task.updated',
      timestamp: new Date().toISOString(),
      payload: { taskId: task.id, runId: run.id, status: 'running' },
    });
  }

  const activeTaskId = mausbotTaskId ?? threadId!;

  // Poll/wait on MausBot adapter until terminal state or waiting_for_approval
  for (let i = 0; i < maxPolls; i += 1) {
    const stillValid = await store.isOwnerLeaseValid(job.ownerId);
    if (!stillValid) {
      await mausbotClient
        .interruptTask({
          mausbotTaskId: activeTaskId,
          botTarget,
          threadId,
        })
        .catch(() => undefined);
      assertTaskTransition('running', 'cancelled');
      await store.transitionTaskAndRunAtomic({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        expectedTaskStatus: 'running',
        nextTaskStatus: 'cancelled',
        nextRunStatus: 'cancelled',
        errorMessage: 'Agent Mode lease expired during execution.',
        finishedAt: new Date(),
      });
      await store.writeAudit({
        ownerId: job.ownerId,
        action: 'worker.lease_expired_cancelled',
        targetType: 'task',
        targetId: task.id,
      });
      return;
    }

    const status = await mausbotClient.getTaskStatus({
      mausbotTaskId: activeTaskId,
      botTarget,
      threadId,
      sinceMs,
    });

    if (status.state === 'waiting_for_approval' && status.approvalRequest) {
      assertTaskTransition('running', 'waiting_for_approval');
      const idempotencyKey = `approval-${task.id}-${run.id}-${randomUUID()}`;
      const approval = await store.createApproval({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        agentKey: task.assignedAgentKey,
        action: status.approvalRequest.action,
        risk: status.approvalRequest.risk,
        reason: status.approvalRequest.reason,
        payloadSummary: status.approvalRequest.payloadSummary,
        idempotencyKey,
        nativeApprovalUnsupported: status.approvalRequest.nativeApprovalUnsupported ?? false,
      });

      await store.transitionTaskAndRunAtomic({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        expectedTaskStatus: 'running',
        nextTaskStatus: 'waiting_for_approval',
        nextRunStatus: 'waiting_for_approval',
        mausbotJobState: status.jobState,
        requiresApproval: true,
        logs: status.progressLogs,
      });

      await store.writeAudit({
        ownerId: job.ownerId,
        action: 'approval.requested',
        targetType: 'approval',
        targetId: approval.id,
        metadata: { action: status.approvalRequest.action, idempotencyKey },
      });

      await store.publishEvent(job.ownerId, {
        type: 'approval.created',
        timestamp: new Date().toISOString(),
        payload: { approvalId: approval.id, taskId: task.id, runId: run.id },
      });
      return;
    }

    if (status.state === 'completed') {
      assertTaskTransition('running', 'completed');
      await store.transitionTaskAndRunAtomic({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        expectedTaskStatus: 'running',
        nextTaskStatus: 'completed',
        nextRunStatus: 'completed',
        output: status.output,
        logs: status.progressLogs,
        finishedAt: new Date(),
      });
      await store.writeAudit({
        ownerId: job.ownerId,
        action: 'task.completed',
        targetType: 'task',
        targetId: task.id,
      });
      await store.publishEvent(job.ownerId, {
        type: 'task.updated',
        timestamp: new Date().toISOString(),
        payload: { taskId: task.id, runId: run.id, status: 'completed' },
      });
      return;
    }

    if (status.state === 'failed' || status.state === 'needs_setup') {
      assertTaskTransition('running', 'failed');
      await store.transitionTaskAndRunAtomic({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        expectedTaskStatus: 'running',
        nextTaskStatus: 'failed',
        nextRunStatus: 'failed',
        errorMessage: status.errorMessage ?? status.needsSetupReason ?? 'Task failed',
        logs: status.progressLogs,
        finishedAt: new Date(),
      });
      await store.writeAudit({
        ownerId: job.ownerId,
        action: 'task.failed',
        targetType: 'task',
        targetId: task.id,
        metadata: redactSensitive({ error: status.errorMessage }),
      });
      await store.publishEvent(job.ownerId, {
        type: 'task.updated',
        timestamp: new Date().toISOString(),
        payload: { taskId: task.id, runId: run.id, status: 'failed' },
      });
      return;
    }

    if (status.state === 'cancelled') {
      assertTaskTransition('running', 'cancelled');
      await store.transitionTaskAndRunAtomic({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        expectedTaskStatus: 'running',
        nextTaskStatus: 'cancelled',
        nextRunStatus: 'cancelled',
        logs: status.progressLogs,
        finishedAt: new Date(),
      });
      await store.publishEvent(job.ownerId, {
        type: 'task.updated',
        timestamp: new Date().toISOString(),
        payload: { taskId: task.id, runId: run.id, status: 'cancelled' },
      });
      return;
    }

    await delay(pollIntervalMs);
  }

  // Worker job reached maximum configured lifetime; interrupt OpenMausBot thread cleanly
  await mausbotClient
    .interruptTask({
      mausbotTaskId: activeTaskId,
      botTarget,
      threadId,
    })
    .catch(() => undefined);

  assertTaskTransition('running', 'failed');
  await store.transitionTaskAndRunAtomic({
    ownerId: job.ownerId,
    taskId: task.id,
    runId: run.id,
    expectedTaskStatus: 'running',
    nextTaskStatus: 'failed',
    nextRunStatus: 'failed',
    errorMessage: 'Worker maximum task lifetime exceeded; interrupted OpenMausBot thread.',
    finishedAt: new Date(),
  });
  await store.writeAudit({
    ownerId: job.ownerId,
    action: 'worker.max_lifetime_interrupted',
    targetType: 'task',
    targetId: task.id,
    metadata: { threadId, mausbotTaskId: activeTaskId },
  });
  await store.publishEvent(job.ownerId, {
    type: 'task.updated',
    timestamp: new Date().toISOString(),
    payload: { taskId: task.id, runId: run.id, status: 'failed' },
  });
}

async function handleApprovalResume(
  job: WorkerJobData,
  task: { id: string; status: TaskStatus },
  run: { id: string; mausbotTaskId?: string },
  store: WorkerStore,
  mausbotClient: MausBotClient,
): Promise<void> {
  if (!job.approvalId || !job.idempotencyKey || !run.mausbotTaskId) {
    return;
  }

  if (!job.approved) {
    await mausbotClient.resumeAfterApproval?.({
      mausbotTaskId: run.mausbotTaskId,
      idempotencyKey: job.idempotencyKey,
      approved: false,
    });
    if (task.status === 'waiting_for_approval' || task.status === 'running') {
      assertTaskTransition(task.status, 'cancelled');
      await store.transitionTaskAndRunAtomic({
        ownerId: job.ownerId,
        taskId: task.id,
        runId: run.id,
        expectedTaskStatus: task.status,
        nextTaskStatus: 'cancelled',
        nextRunStatus: 'cancelled',
        finishedAt: new Date(),
      });
    }
    return;
  }

  const claim = await store.claimApprovedExecution({
    ownerId: job.ownerId,
    approvalId: job.approvalId,
    idempotencyKey: job.idempotencyKey,
  });

  if (claim === 'unsupported_native') {
    await store.writeAudit({
      ownerId: job.ownerId,
      action: 'approval.native_unsupported_blocked',
      targetType: 'approval',
      targetId: job.approvalId,
    });
    return;
  }

  if (claim === 'already_executed') {
    await store.writeAudit({
      ownerId: job.ownerId,
      action: 'approval.idempotent_skip',
      targetType: 'approval',
      targetId: job.approvalId,
      metadata: { idempotencyKey: job.idempotencyKey },
    });
    return;
  }

  if (claim !== 'claimed') {
    await store.writeAudit({
      ownerId: job.ownerId,
      action: 'approval.blocked_unapproved',
      targetType: 'approval',
      targetId: job.approvalId,
    });
    return;
  }

  if (task.status === 'waiting_for_approval') {
    assertTaskTransition('waiting_for_approval', 'running');
    await store.transitionTaskAndRunAtomic({
      ownerId: job.ownerId,
      taskId: task.id,
      runId: run.id,
      expectedTaskStatus: 'waiting_for_approval',
      nextTaskStatus: 'running',
      nextRunStatus: 'running',
    });
  }

  const result = await mausbotClient.resumeAfterApproval?.({
    mausbotTaskId: run.mausbotTaskId,
    idempotencyKey: job.idempotencyKey,
    approved: true,
  });

  assertTaskTransition('running', 'completed');

  await store.transitionTaskAndRunAtomic({
    ownerId: job.ownerId,
    taskId: task.id,
    runId: run.id,
    expectedTaskStatus: 'running',
    nextTaskStatus: 'completed',
    nextRunStatus: 'completed',
    output: result?.output ?? 'Approved action completed.',
    logs: result?.progressLogs,
    finishedAt: new Date(),
  });

  await store.writeAudit({
    ownerId: job.ownerId,
    action: 'approval.executed',
    targetType: 'approval',
    targetId: job.approvalId,
    metadata: { idempotencyKey: job.idempotencyKey },
  });

  await store.publishEvent(job.ownerId, {
    type: 'task.updated',
    timestamp: new Date().toISOString(),
    payload: { taskId: task.id, runId: run.id, status: 'completed' },
  });
}
