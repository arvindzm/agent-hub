import type { AgentHealthStatus, AgentKey, ApprovalRisk } from '@agent-hub/shared';

export type MausBotReadinessState =
  | 'engine_unavailable'
  | 'server_not_connected'
  | 'provider_login_missing'
  | 'codex_connected'
  | 'claude_connected'
  | 'ready';

export interface MausBotHealthResult {
  mode: 'fake' | 'live';
  status: AgentHealthStatus;
  readiness: MausBotReadinessState;
  canDispatch?: boolean;
  providers?: {
    codex: boolean;
    claude: boolean;
  };
  version?: string;
  message: string;
  needsSetupReason?: string;
}

export interface MausBotRecord {
  botId: string;
  agentKey: AgentKey;
  name: string;
  role: string;
  permittedTools: string[];
  provider: string;
  model: string;
  health: AgentHealthStatus;
  needsSetupReason?: string;
}

export interface ReconcileBotInput {
  agentKey: AgentKey;
  name: string;
  role: string;
  permittedTools: string[];
  provider: string;
  model: string;
}

export interface ReconcileBotResult {
  status: 'ok' | 'needs_setup';
  bot?: MausBotRecord;
  needsSetupReason?: string;
}

export type MausBotSimulationOutcome =
  | 'success'
  | 'failure'
  | 'approval_required'
  | 'cancel';

export interface SubmitMausBotTaskInput {
  taskId: string;
  runId: string;
  agentKey: AgentKey;
  prompt: string;
  sendId?: string;
  simulateOutcome?: MausBotSimulationOutcome;
}

export interface SubmitMausBotTaskResult {
  status: 'accepted' | 'needs_setup';
  mausbotTaskId?: string;
  botTarget?: string;
  threadId?: string;
  sinceMs?: number;
  sendId?: string;
  needsSetupReason?: string;
}

export interface MausBotStatusQuery {
  mausbotTaskId: string;
  botTarget?: string;
  threadId?: string;
  sinceMs?: number;
}

export interface MausBotInterruptTarget {
  mausbotTaskId: string;
  botTarget?: string;
  threadId?: string;
}

export interface MausBotApprovalRequest {
  action: string;
  risk: ApprovalRisk;
  reason: string;
  payloadSummary: string;
  nativeApprovalUnsupported?: boolean;
}

export type MausBotTaskState =
  | 'queued'
  | 'running'
  | 'waiting_for_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'needs_setup';

export interface MausBotTaskStatusResult {
  mausbotTaskId: string;
  threadId?: string;
  sinceMs?: number;
  jobState?: string;
  state: MausBotTaskState;
  progressLogs: Array<{
    timestamp: string;
    level: 'info' | 'warn' | 'error';
    message: string;
  }>;
  output?: string;
  errorMessage?: string;
  approvalRequest?: MausBotApprovalRequest;
  needsSetupReason?: string;
}

export interface InterruptMausBotTaskResult {
  mausbotTaskId: string;
  status: 'interrupted' | 'already_finished' | 'not_found' | 'needs_setup';
  message: string;
}

export interface ResumeMausBotTaskInput {
  mausbotTaskId: string;
  idempotencyKey: string;
  approved: boolean;
}

export interface MausBotClient {
  readonly mode: 'fake' | 'live';
  health(): Promise<MausBotHealthResult>;
  listBots(): Promise<MausBotRecord[]>;
  reconcileBot(input: ReconcileBotInput): Promise<ReconcileBotResult>;
  submitTask(input: SubmitMausBotTaskInput): Promise<SubmitMausBotTaskResult>;
  getTaskStatus(target: string | MausBotStatusQuery): Promise<MausBotTaskStatusResult>;
  interruptTask(target: string | MausBotInterruptTarget): Promise<InterruptMausBotTaskResult>;
  resumeAfterApproval?(input: ResumeMausBotTaskInput): Promise<MausBotTaskStatusResult>;
}
