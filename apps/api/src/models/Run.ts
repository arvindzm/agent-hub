import { Schema, model, type Document, type Types } from 'mongoose';
import type { RunLogEntry, RunStatus } from '@agent-hub/shared';

export interface RunDocument extends Document {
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
  createdAt: Date;
  updatedAt: Date;
}

const runLogSchema = new Schema<RunLogEntry>(
  {
    timestamp: { type: String, required: true },
    level: { type: String, enum: ['info', 'warn', 'error'], required: true },
    message: { type: String, required: true },
  },
  { _id: false },
);

const runSchema = new Schema<RunDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, ref: 'Task', required: true, index: true },
    agentKey: { type: String, required: true },
    status: {
      type: String,
      enum: ['queued', 'running', 'waiting_for_approval', 'completed', 'failed', 'cancelled'],
      default: 'queued',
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

export const RunModel = model<RunDocument>('Run', runSchema);
