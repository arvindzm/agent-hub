import { Schema, model, type Document, type Types } from 'mongoose';

export interface MemoryDocument extends Document {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  agentKey: string;
  content: string;
  source: string;
  relevance: number;
  createdAt: Date;
  updatedAt: Date;
}

const memorySchema = new Schema<MemoryDocument>(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    agentKey: { type: String, required: true, index: true },
    content: { type: String, required: true },
    source: { type: String, required: true, default: 'manual' },
    relevance: { type: Number, required: true, min: 0, max: 1, default: 0.8 },
  },
  { timestamps: true },
);

export const MemoryModel = model<MemoryDocument>('Memory', memorySchema);
