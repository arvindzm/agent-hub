import { Schema, model, type Document, type Types } from 'mongoose';
import type { ApprovalRisk, ApprovalStatus } from '@agent-hub/shared';

export interface ApprovalDocument extends Document {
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
  nativeApprovalUnsupported: boolean;
  status: ApprovalStatus;
  note?: string;
  decidedAt?: Date;
  executedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const approvalSchema = new Schema<ApprovalDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    taskId: { type: Schema.Types.ObjectId, ref: 'Task', required: true, index: true },
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true, index: true },
    agentKey: { type: String, required: true },
    action: { type: String, required: true },
    risk: { type: String, enum: ['low', 'medium', 'high'], required: true },
    reason: { type: String, required: true },
    payloadSummary: { type: String, required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    nativeApprovalUnsupported: { type: Boolean, default: false, required: true },
    status: {
      type: String,
      enum: ['pending', 'approved', 'denied', 'executed'],
      default: 'pending',
      required: true,
      index: true,
    },
    note: { type: String },
    decidedAt: { type: Date },
    executedAt: { type: Date },
  },
  { timestamps: true },
);

export const ApprovalModel = model<ApprovalDocument>('Approval', approvalSchema);
