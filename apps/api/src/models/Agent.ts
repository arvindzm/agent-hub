import { Schema, model, type Document, type Types } from 'mongoose';
import type { AgentHealthStatus } from '@agent-hub/shared';

export interface AgentDocument extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  key: string;
  name: string;
  role: string;
  description: string;
  permittedTools: string[];
  provider: string;
  modelName: string;
  health: AgentHealthStatus;
  memoryCount: number;
  mausbotBotId?: string;
  needsSetupReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const agentSchema = new Schema<AgentDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    key: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, required: true, trim: true },
    description: { type: String, required: true, trim: true },
    permittedTools: { type: [String], default: [] },
    provider: { type: String, required: true, default: 'openmausbot' },
    modelName: { type: String, required: true, default: 'default' },
    health: {
      type: String,
      enum: ['healthy', 'degraded', 'offline', 'needs_setup'],
      default: 'healthy',
    },
    memoryCount: { type: Number, default: 0 },
    mausbotBotId: { type: String },
    needsSetupReason: { type: String },
  },
  { timestamps: true },
);

agentSchema.index({ ownerId: 1, key: 1 }, { unique: true });

export const AgentModel = model<AgentDocument>('Agent', agentSchema);
