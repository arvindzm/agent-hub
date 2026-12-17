import { Schema, model, type Document, type Types } from 'mongoose';

export interface AuditLogDocument extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  actorType: 'owner' | 'worker' | 'system';
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const auditLogSchema = new Schema<AuditLogDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    actorType: { type: String, enum: ['owner', 'worker', 'system'], required: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, required: true },
    targetId: { type: String },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true },
);

export const AuditLogModel = model<AuditLogDocument>('AuditLog', auditLogSchema);
