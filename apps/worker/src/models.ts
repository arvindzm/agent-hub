import { Schema, model, type Types } from 'mongoose';
import {
  TASK_STATUSES,
  type ApprovalRisk,
  type ApprovalStatus,
  type RunLogEntry,
  type RunStatus,
  type TaskStatus,
} from '@agent-hub/shared';

const userSchema = new Schema({
  role: { type: String, required: true },
  keepAgentsActiveOnClose: { type: Boolean, default: false },
});

const agentModeStateSchema = new Schema({
  ownerId: { type: Schema.Types.ObjectId, required: true, unique: true },
  enabled: { type: Boolean, default: false },
  leaseExpiresAt: { type: Date, default: null },
});

const taskSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, required: true, index: true },
    title: { type: String, required: true },
    prompt: { type: String, required: true },
    assignedAgentKey: { type: String, required: true },
    status: { type: String, enum: TASK_STATUSES, required: true },
    requiresApproval: { type: Boolean, default: false },
    latestRunId: { type: Schema.Types.ObjectId },
    simulateOutcome: { type: String },
    errorMessage: { type: String },
  },
  { timestamps: true },
);

const runLogSchema = new Schema<RunLogEntry>(
  {
    timestamp: { type: String, required: true },
    level: { type: String, enum: ['info', 'warn', 'error'], required: true },
    message: { type: String, required: true },
  },
  { _id: false },
);

const runSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, required: true, index: true },
    agentKey: { type: String, required: true },
    status: {
      type: String,
      enum: ['queued', 'running', 'waiting_for_approval', 'completed', 'failed', 'cancelled'],
      required: true,
    },
    mausbotTaskId: { type: String },
    mausbotBotTarget: { type: String },
    mausbotThreadId: { type: String },
    mausbotSinceMs: { type: Number },
    mausbotSendId: { type: String },
    mausbotJobState: { type: String },
    output: { type: String },
    errorMessage: { type: String },
    logs: { type: [runLogSchema], default: [] },
    startedAt: { type: Date },
    finishedAt: { type: Date },
  },
  { timestamps: true },
);

const approvalSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, required: true, index: true },
    runId: { type: Schema.Types.ObjectId, required: true, index: true },
    agentKey: { type: String, required: true },
    action: { type: String, required: true },
    risk: { type: String, enum: ['low', 'medium', 'high'], required: true },
    reason: { type: String, required: true },
    payloadSummary: { type: String, required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    nativeApprovalUnsupported: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['pending', 'approved', 'denied', 'executed'],
      default: 'pending',
    },
    decidedAt: { type: Date },
    executedAt: { type: Date },
  },
  { timestamps: true },
);

const auditLogSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, required: true, index: true },
    actorType: { type: String, required: true },
    action: { type: String, required: true },
    targetType: { type: String, required: true },
    targetId: { type: String },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true },
);

export interface TaskRow {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  title: string;
  prompt: string;
  assignedAgentKey: string;
  status: TaskStatus;
  requiresApproval: boolean;
  latestRunId?: Types.ObjectId;
  simulateOutcome?: 'success' | 'failure' | 'approval_required' | 'cancel';
  errorMessage?: string;
}

export interface RunRow {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  taskId: Types.ObjectId;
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
  startedAt?: Date;
  finishedAt?: Date;
}

export interface ApprovalRow {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  taskId: Types.ObjectId;
  runId: Types.ObjectId;
  agentKey: string;
  action: string;
  risk: ApprovalRisk;
  reason: string;
  payloadSummary: string;
  idempotencyKey: string;
  nativeApprovalUnsupported?: boolean;
  status: ApprovalStatus;
  executedAt?: Date;
}

export const UserModel = model('User', userSchema);
export const AgentModeStateModel = model('AgentModeState', agentModeStateSchema);
export const TaskModel = model<TaskRow>('Task', taskSchema);
export const RunModel = model<RunRow>('Run', runSchema);
export const ApprovalModel = model<ApprovalRow>('Approval', approvalSchema);
export const AuditLogModel = model('AuditLog', auditLogSchema);
