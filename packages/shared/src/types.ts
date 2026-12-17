import type { TaskStatus } from './taskStateMachine.js';

export type UserRole = 'owner';

export type AgentKey = 'manager' | 'research' | 'email' | 'sheets' | string;

export type AgentHealthStatus = 'healthy' | 'degraded' | 'offline' | 'needs_setup';

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_for_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'executed';

export type ApprovalRisk = 'low' | 'medium' | 'high';

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  emailVerified: boolean;
  keepAgentsActiveOnClose: boolean;
  createdAt: string;
}

export interface AgentDTO {
  id: string;
  key: AgentKey;
  name: string;
  role: string;
  description: string;
  permittedTools: string[];
  provider: string;
  model: string;
  health: AgentHealthStatus;
  memoryCount: number;
  mausbotBotId?: string;
  needsSetupReason?: string;
  updatedAt: string;
}

export interface MemoryDTO {
  id: string;
  agentKey: AgentKey;
  content: string;
  source: string;
  relevance: number;
  createdAt: string;
}

export interface TaskDTO {
  id: string;
  title: string;
  prompt: string;
  assignedAgentKey: AgentKey;
  status: TaskStatus;
  requiresApproval: boolean;
  latestRunId?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RunLogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface RunDTO {
  id: string;
  taskId: string;
  agentKey: string;
  status: RunStatus;
  mausbotTaskId?: string;
  mausbotBotTarget?: string;
  mausbotThreadId?: string;
  mausbotSinceMs?: number;
  mausbotSendId?: string;
  mausbotJobState?: string;
  output?: string;
  errorMessage?: string;
  logs: RunLogEntry[];
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
}

export interface ApprovalDTO {
  id: string;
  taskId: string;
  runId: string;
  agentKey: AgentKey;
  action: string;
  risk: ApprovalRisk;
  reason: string;
  payloadSummary: string;
  idempotencyKey: string;
  nativeApprovalUnsupported?: boolean;
  status: ApprovalStatus;
  decidedAt?: string;
  executedAt?: string;
  createdAt: string;
}

export interface AuditLogDTO {
  id: string;
  actorType: 'owner' | 'worker' | 'system';
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface AgentModeStateDTO {
  enabled: boolean;
  leaseActive: boolean;
  leaseExpiresAt: string | null;
  keepAgentsActiveOnClose: boolean;
  lastHeartbeatAt: string | null;
}

export interface StreamEvent {
  type:
    | 'task.updated'
    | 'run.log'
    | 'run.updated'
    | 'approval.created'
    | 'approval.updated'
    | 'agentMode.updated'
    | 'heartbeat';
  timestamp: string;
  payload: Record<string, unknown>;
}
