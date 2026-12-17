import { describe, expect, it } from 'vitest';
import { FakeMausBotClient } from '@agent-hub/mausbot-client';
import type { TaskStatus } from '@agent-hub/shared';
import { loadWorkerConfig } from './config.js';
import { processWorkerJob, type WorkerStore } from './processor.js';

function createMemoryStore(options: {
  leaseValid?: boolean;
  initialTaskStatus?: TaskStatus;
  initialMausbotTaskId?: string;
  initialMausbotThreadId?: string;
  initialMausbotSinceMs?: number;
  simulateOutcome?: 'success' | 'failure' | 'approval_required' | 'cancel';
  nativeUnsupported?: boolean;
}) {
  let taskStatus: TaskStatus = options.initialTaskStatus ?? 'queued';
  let mausbotTaskId: string | undefined = options.initialMausbotTaskId;
  let mausbotThreadId: string | undefined = options.initialMausbotThreadId;
  let mausbotSinceMs: number | undefined = options.initialMausbotSinceMs;
  let mausbotBotTarget: string | undefined;
  let mausbotSendId: string | undefined;
  let approvalStatus: 'pending' | 'approved' | 'denied' | 'executed' = 'pending';
  const audits: string[] = [];
  let approvalIdSeq = 0;

  const store: WorkerStore = {
    async isOwnerLeaseValid() {
      return options.leaseValid ?? true;
    },
    async getTask() {
      return {
        id: 'task-1',
        prompt: 'Run test task',
        assignedAgentKey: 'email',
        status: taskStatus,
        simulateOutcome: options.simulateOutcome,
      };
    },
    async getRun() {
      return {
        id: 'run-1',
        mausbotTaskId,
        mausbotThreadId,
        mausbotSinceMs,
        mausbotBotTarget,
        mausbotSendId,
        status: taskStatus,
      };
    },
    async transitionTaskAndRunAtomic(input) {
      if (taskStatus !== input.expectedTaskStatus) return false;
      taskStatus = input.nextTaskStatus;
      if (input.mausbotTaskId) mausbotTaskId = input.mausbotTaskId;
      if (input.mausbotThreadId) mausbotThreadId = input.mausbotThreadId;
      if (input.mausbotSinceMs) mausbotSinceMs = input.mausbotSinceMs;
      if (input.mausbotBotTarget) mausbotBotTarget = input.mausbotBotTarget;
      if (input.mausbotSendId) mausbotSendId = input.mausbotSendId;
      return true;
    },
    async createApproval() {
      approvalIdSeq += 1;
      return { id: `appr-${approvalIdSeq}`, idempotencyKey: 'idem-key-1' };
    },
    async claimApprovedExecution() {
      if (options.nativeUnsupported) return 'unsupported_native';
      if (approvalStatus === 'executed') return 'already_executed';
      if (approvalStatus !== 'approved') return 'not_approved';
      approvalStatus = 'executed';
      return 'claimed';
    },
    async writeAudit(input) {
      audits.push(input.action);
    },
    async publishEvent() {},
  };

  return {
    store,
    getTaskStatus: () => taskStatus,
    setApprovalStatus: (s: 'pending' | 'approved' | 'denied' | 'executed') => {
      approvalStatus = s;
    },
    audits,
  };
}

describe('worker processor', () => {
  it('skips dispatch when owner lease is invalid', async () => {
    const mem = createMemoryStore({ leaseValid: false });
    const client = new FakeMausBotClient();

    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'email',
        action: 'execute',
      },
      mem.store,
      client,
      5,
    );

    expect(mem.getTaskStatus()).toBe('queued');
    expect(mem.audits).toContain('worker.skipped_invalid_lease');
  });

  it('pauses at waiting_for_approval and executes approved action idempotently', async () => {
    const mem = createMemoryStore({
      leaseValid: true,
      simulateOutcome: 'approval_required',
    });
    const client = new FakeMausBotClient();

    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'email',
        action: 'execute',
      },
      mem.store,
      client,
      5,
    );

    expect(mem.getTaskStatus()).toBe('waiting_for_approval');
    expect(mem.audits).toContain('approval.requested');

    // Attempt resume WITHOUT approval -> blocked
    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'email',
        action: 'resume_after_approval',
        approvalId: 'appr-1',
        approved: true,
        idempotencyKey: 'idem-key-1',
      },
      mem.store,
      client,
      5,
    );
    expect(mem.audits).toContain('approval.blocked_unapproved');
    expect(mem.getTaskStatus()).toBe('waiting_for_approval');

    // Approve once -> executed & completed
    mem.setApprovalStatus('approved');
    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'email',
        action: 'resume_after_approval',
        approvalId: 'appr-1',
        approved: true,
        idempotencyKey: 'idem-key-1',
      },
      mem.store,
      client,
      5,
    );
    expect(mem.getTaskStatus()).toBe('completed');
    expect(mem.audits).toContain('approval.executed');

    // Retry same job -> idempotent skip
    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'email',
        action: 'resume_after_approval',
        approvalId: 'appr-1',
        approved: true,
        idempotencyKey: 'idem-key-1',
      },
      mem.store,
      client,
      5,
    );
    expect(mem.audits).toContain('approval.idempotent_skip');
  });

  it('never auto-resumes native MausBot approvals (Single App Only v1)', async () => {
    const mem = createMemoryStore({
      leaseValid: true,
      initialTaskStatus: 'waiting_for_approval',
      nativeUnsupported: true,
    });
    const client = new FakeMausBotClient();
    const submitted = await client.submitTask({
      taskId: 'task-1',
      runId: 'run-1',
      agentKey: 'manager',
      prompt: 'Test',
    });

    // Inject mausbotTaskId by mocking getRun
    mem.store.getRun = async () => ({
      id: 'run-1',
      mausbotTaskId: submitted.mausbotTaskId,
      status: 'waiting_for_approval',
    });

    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'manager',
        action: 'resume_after_approval',
        approvalId: 'appr-native',
        approved: true,
        idempotencyKey: 'idem-native',
      },
      mem.store,
      client,
      5,
    );

    expect(mem.getTaskStatus()).toBe('waiting_for_approval');
    expect(mem.audits).toContain('approval.native_unsupported_blocked');
  });

  it('recovers in-flight running task after worker restart using persisted thread metadata', async () => {
    const client = new FakeMausBotClient();
    const submitted = await client.submitTask({
      taskId: 'task-1',
      runId: 'run-1',
      agentKey: 'research',
      prompt: 'Persist across restart',
      simulateOutcome: 'success',
    });

    const mem = createMemoryStore({
      leaseValid: true,
      initialTaskStatus: 'running',
      initialMausbotTaskId: submitted.mausbotTaskId,
      initialMausbotThreadId: submitted.threadId,
      initialMausbotSinceMs: submitted.sinceMs,
    });

    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'research',
        action: 'execute',
      },
      mem.store,
      client,
      5,
    );

    expect(mem.audits).toContain('worker.recovered_running_task');
    expect(mem.getTaskStatus()).toBe('completed');
  });

  it('interrupts OpenMausBot thread and marks failed when worker reaches max lifetime', async () => {
    const client = new FakeMausBotClient();
    const submitted = await client.submitTask({
      taskId: 'task-1',
      runId: 'run-1',
      agentKey: 'research',
      prompt: 'Long job',
      simulateOutcome: 'success',
    });

    const interruptedTargets: unknown[] = [];
    const origInterrupt = client.interruptTask.bind(client);
    client.interruptTask = async (target) => {
      interruptedTargets.push(target);
      return origInterrupt(target);
    };
    // Always return running to simulate exceeding maxPolls
    client.getTaskStatus = async () => ({
      mausbotTaskId: submitted.mausbotTaskId!,
      threadId: submitted.threadId,
      sinceMs: submitted.sinceMs,
      state: 'running',
      jobState: 'running',
      progressLogs: [{ timestamp: new Date().toISOString(), level: 'info', message: 'Still running; wait window timed out.' }],
    });

    const mem = createMemoryStore({
      leaseValid: true,
      initialTaskStatus: 'running',
      initialMausbotTaskId: submitted.mausbotTaskId,
      initialMausbotThreadId: submitted.threadId,
      initialMausbotSinceMs: submitted.sinceMs,
    });

    await processWorkerJob(
      {
        ownerId: 'owner-1',
        taskId: 'task-1',
        runId: 'run-1',
        agentKey: 'research',
        action: 'execute',
      },
      mem.store,
      client,
      1,
      2, // maxPolls = 2
    );

    expect(mem.getTaskStatus()).toBe('failed');
    expect(mem.audits).toContain('worker.max_lifetime_interrupted');
    expect(interruptedTargets).toHaveLength(1);
    expect(interruptedTargets[0]).toMatchObject({ threadId: submitted.threadId });
  });

  it('defaults WORKER_MAX_POLLS to 30 and parses positive integer overrides', () => {
    const defaultCfg = loadWorkerConfig({});
    expect(defaultCfg.WORKER_MAX_POLLS).toBe(30);

    const customCfg = loadWorkerConfig({ WORKER_MAX_POLLS: '12' });
    expect(customCfg.WORKER_MAX_POLLS).toBe(12);
  });
});
