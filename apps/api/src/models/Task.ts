import { Schema, model, type Document, type Types } from 'mongoose';
import { TASK_STATUSES, type TaskStatus } from '@agent-hub/shared';

export interface TaskDocument extends Document {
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
  createdAt: Date;
  updatedAt: Date;
}

const taskSchema = new Schema<TaskDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, trim: true },
    prompt: { type: String, required: true },
    assignedAgentKey: { type: String, required: true, default: 'manager' },
    status: { type: String, enum: TASK_STATUSES, default: 'draft', required: true, index: true },
    requiresApproval: { type: Boolean, default: false, required: true },
    latestRunId: { type: Schema.Types.ObjectId, ref: 'Run' },
    simulateOutcome: {
      type: String,
      enum: ['success', 'failure', 'approval_required', 'cancel'],
    },
    errorMessage: { type: String },
  },
  { timestamps: true },
);

export const TaskModel = model<TaskDocument>('Task', taskSchema);
