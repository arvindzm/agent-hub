import { randomUUID } from 'node:crypto';
import type {
  InterruptMausBotTaskResult,
  MausBotApprovalRequest,
  MausBotClient,
  MausBotHealthResult,
  MausBotInterruptTarget,
  MausBotRecord,
  MausBotSimulationOutcome,
  MausBotStatusQuery,
  MausBotTaskState,
  MausBotTaskStatusResult,
  ReconcileBotInput,
  ReconcileBotResult,
  ResumeMausBotTaskInput,
  SubmitMausBotTaskInput,
  SubmitMausBotTaskResult,
} from './types.js';

interface FakeTaskInternal {
  mausbotTaskId: string;
  agentKey: string;
  prompt: string;
  outcome: MausBotSimulationOutcome;
  pollCount: number;
  state: MausBotTaskState;
  logs: MausBotTaskStatusResult['progressLogs'];
  output?: string;
  errorMessage?: string;
  approvalRequest?: MausBotApprovalRequest;
  executedIdempotencyKeys: Set<string>;
}

const DEFAULT_BOTS: MausBotRecord[] = [
  {
    botId: 'fake-bot-manager',
    agentKey: 'manager',
    name: 'Manager',
    role: 'Orchestrator & Task Router',
    permittedTools: ['delegate_task', 'read_memory', 'write_memory'],
    provider: 'openmausbot-fake',
    model: 'fake-orchestrator-v1',
    health: 'healthy',
  },
  {
    botId: 'fake-bot-research',
    agentKey: 'research',
    name: 'Research',
    role: 'Web & Document Analyst',
    permittedTools: ['web_search', 'fetch_doc', 'read_memory', 'write_memory'],
    provider: 'openmausbot-fake',
    model: 'fake-research-v1',
    health: 'healthy',
  },
  {
    botId: 'fake-bot-email',
    agentKey: 'email',
    name: 'Email',
    role: 'Inbox Triage & Draft Composer',
    permittedTools: ['read_inbox', 'draft_email', 'send_email'],
    provider: 'openmausbot-fake',
    model: 'fake-comms-v1',
    health: 'healthy',
  },
  {
    botId: 'fake-bot-sheets',
    agentKey: 'sheets',
    name: 'Sheets',
    role: 'Spreadsheet & Ledger Operator',
    permittedTools: ['read_sheet', 'append_row', 'update_cell'],
    provider: 'openmausbot-fake',
    model: 'fake-tabular-v1',
    health: 'healthy',
  },
];

export class FakeMausBotClient implements MausBotClient {
  public readonly mode = 'fake' as const;
  private readonly bots = new Map<string, MausBotRecord>();
  private readonly tasks = new Map<string, FakeTaskInternal>();

  constructor(initialBots: MausBotRecord[] = DEFAULT_BOTS) {
    for (const bot of initialBots) {
      this.bots.set(bot.agentKey, { ...bot });
    }
  }

  async health(): Promise<MausBotHealthResult> {
    return {
      mode: 'fake',
      status: 'healthy',
      readiness: 'ready',
      providers: {
        codex: true,
        claude: true,
      },
      version: 'fake-1.0.0',
      message: 'FakeMausBotClient is active for local development and tests.',
    };
  }

  async listBots(): Promise<MausBotRecord[]> {
    return Array.from(this.bots.values()).map((bot) => ({ ...bot }));
  }

  async reconcileBot(input: ReconcileBotInput): Promise<ReconcileBotResult> {
    const existing = this.bots.get(input.agentKey);
    const bot: MausBotRecord = {
      botId: existing?.botId ?? `fake-bot-${input.agentKey}`,
      agentKey: input.agentKey,
      name: input.name,
      role: input.role,
      permittedTools: [...input.permittedTools],
      provider: input.provider,
      model: input.model,
      health: 'healthy',
    };
    this.bots.set(input.agentKey, bot);
    return { status: 'ok', bot };
  }

  async submitTask(input: SubmitMausBotTaskInput): Promise<SubmitMausBotTaskResult> {
    const mausbotTaskId = `fake-task-${randomUUID()}`;
    const outcome = this.resolveOutcome(input);

    const task: FakeTaskInternal = {
      mausbotTaskId,
      agentKey: input.agentKey,
      prompt: input.prompt,
      outcome,
      pollCount: 0,
      state: 'queued',
      logs: [
        {
          timestamp: new Date().toISOString(),
          level: 'info',
          message: `Queued task for agent "${input.agentKey}" (${mausbotTaskId}).`,
        },
      ],
      executedIdempotencyKeys: new Set(),
    };

    this.tasks.set(mausbotTaskId, task);
    return {
      status: 'accepted',
      mausbotTaskId,
      botTarget: input.agentKey,
      threadId: `fake-thread-${input.runId}`,
      sinceMs: Date.now(),
      sendId: input.sendId ?? `send-${input.runId}`,
    };
  }

  async getTaskStatus(target: string | MausBotStatusQuery): Promise<MausBotTaskStatusResult> {
    const mausbotTaskId = typeof target === 'string' ? target : target.mausbotTaskId;
    const task = this.tasks.get(mausbotTaskId);
    if (!task) {
      return {
        mausbotTaskId,
        state: 'failed',
        progressLogs: [],
        errorMessage: `Task ${mausbotTaskId} not found in FakeMausBotClient.`,
      };
    }

    if (
      task.state === 'completed' ||
      task.state === 'failed' ||
      task.state === 'cancelled' ||
      task.state === 'waiting_for_approval'
    ) {
      return this.snapshot(task);
    }

    task.pollCount += 1;
    const now = new Date().toISOString();

    if (task.pollCount === 1) {
      task.state = 'running';
      task.logs.push({
        timestamp: now,
        level: 'info',
        message: `[${task.agentKey}] Analyzing prompt and loading permitted tools...`,
      });
      return this.snapshot(task);
    }

    if (task.pollCount === 2) {
      if (task.outcome === 'cancel') {
        task.state = 'cancelled';
        task.logs.push({
          timestamp: now,
          level: 'warn',
          message: `[${task.agentKey}] Simulated cancellation requested during execution.`,
        });
        return this.snapshot(task);
      }

      if (task.outcome === 'failure') {
        task.state = 'failed';
        task.errorMessage = 'Simulated tool execution error in FakeMausBotClient.';
        task.logs.push({
          timestamp: now,
          level: 'error',
          message: `[${task.agentKey}] Simulated failure: upstream tool returned error.`,
        });
        return this.snapshot(task);
      }

      if (task.outcome === 'approval_required') {
        task.state = 'waiting_for_approval';
        task.approvalRequest = {
          action:
            task.agentKey === 'email'
              ? 'send_email'
              : task.agentKey === 'sheets'
                ? 'update_sheet_rows'
                : 'execute_external_side_effect',
          risk: 'high',
          reason: 'Action modifies external state and requires explicit owner approval.',
          payloadSummary: `Agent "${task.agentKey}" requested permission for: ${task.prompt.slice(0, 120)}`,
        };
        task.logs.push({
          timestamp: now,
          level: 'warn',
          message: `[${task.agentKey}] Paused: waiting for owner approval (${task.approvalRequest.action}).`,
        });
        return this.snapshot(task);
      }

      task.logs.push({
        timestamp: now,
        level: 'info',
        message: `[${task.agentKey}] Synthesizing final response...`,
      });
      return this.snapshot(task);
    }

    task.state = 'completed';
    task.output = `[FakeMausBot:${task.agentKey}] Completed task: "${task.prompt.slice(0, 160)}"`;
    task.logs.push({
      timestamp: now,
      level: 'info',
      message: `[${task.agentKey}] Task completed successfully.`,
    });

    return this.snapshot(task);
  }

  async interruptTask(target: string | MausBotInterruptTarget): Promise<InterruptMausBotTaskResult> {
    const mausbotTaskId = typeof target === 'string' ? target : target.mausbotTaskId;
    const task = this.tasks.get(mausbotTaskId);
    if (!task) {
      return {
        mausbotTaskId,
        status: 'not_found',
        message: `Task ${mausbotTaskId} not found.`,
      };
    }

    if (
      task.state === 'completed' ||
      task.state === 'failed' ||
      task.state === 'cancelled'
    ) {
      return {
        mausbotTaskId,
        status: 'already_finished',
        message: `Task ${mausbotTaskId} already finished in state ${task.state}.`,
      };
    }

    task.state = 'cancelled';
    task.logs.push({
      timestamp: new Date().toISOString(),
      level: 'warn',
      message: `[${task.agentKey}] Interrupted by owner / lease expiration.`,
    });

    return {
      mausbotTaskId,
      status: 'interrupted',
      message: `Task ${mausbotTaskId} interrupted.`,
    };
  }

  async resumeAfterApproval(input: ResumeMausBotTaskInput): Promise<MausBotTaskStatusResult> {
    const task = this.tasks.get(input.mausbotTaskId);
    if (!task) {
      return {
        mausbotTaskId: input.mausbotTaskId,
        state: 'failed',
        progressLogs: [],
        errorMessage: `Task ${input.mausbotTaskId} not found.`,
      };
    }

    const now = new Date().toISOString();

    if (!input.approved) {
      task.state = 'cancelled';
      task.logs.push({
        timestamp: now,
        level: 'warn',
        message: `[${task.agentKey}] Owner denied approval; task cancelled.`,
      });
      return this.snapshot(task);
    }

    if (task.executedIdempotencyKeys.has(input.idempotencyKey)) {
      task.logs.push({
        timestamp: now,
        level: 'info',
        message: `[${task.agentKey}] Idempotent replay detected (${input.idempotencyKey}); skipping duplicate side effect.`,
      });
      return this.snapshot(task);
    }

    task.executedIdempotencyKeys.add(input.idempotencyKey);
    task.state = 'completed';
    task.output = `[FakeMausBot:${task.agentKey}] Approved action executed once (key=${input.idempotencyKey}).`;
    task.logs.push({
      timestamp: now,
      level: 'info',
      message: `[${task.agentKey}] Approved action executed safely and completed.`,
    });

    return this.snapshot(task);
  }

  private resolveOutcome(input: SubmitMausBotTaskInput): MausBotSimulationOutcome {
    if (input.simulateOutcome) {
      return input.simulateOutcome;
    }
    const lower = input.prompt.toLowerCase();
    if (lower.includes('[fail]')) return 'failure';
    if (lower.includes('[cancel]')) return 'cancel';
    if (
      lower.includes('[approve]') ||
      lower.includes('send email') ||
      lower.includes('update sheet')
    ) {
      return 'approval_required';
    }
    return 'success';
  }

  private snapshot(task: FakeTaskInternal): MausBotTaskStatusResult {
    return {
      mausbotTaskId: task.mausbotTaskId,
      state: task.state,
      progressLogs: [...task.logs],
      output: task.output,
      errorMessage: task.errorMessage,
      approvalRequest: task.approvalRequest ? { ...task.approvalRequest } : undefined,
    };
  }
}
