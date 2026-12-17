import { Schema, model, type Document, type Types } from 'mongoose';

export interface AgentModeStateDocument extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  enabled: boolean;
  leaseExpiresAt: Date | null;
  lastHeartbeatAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const agentModeStateSchema = new Schema<AgentModeStateDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    enabled: { type: Boolean, default: false, required: true },
    leaseExpiresAt: { type: Date, default: null },
    lastHeartbeatAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const AgentModeStateModel = model<AgentModeStateDocument>(
  'AgentModeState',
  agentModeStateSchema,
);
