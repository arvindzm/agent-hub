import { Schema, model, type Document, type Types } from 'mongoose';
import type { UserRole } from '@agent-hub/shared';

export interface UserDocument extends Document {
  _id: Types.ObjectId;
  email: string;
  name: string;
  passwordHash: string;
  role: UserRole;
  emailVerified: boolean;
  emailVerificationTokenHash?: string;
  emailVerificationExpiresAt?: Date;
  keepAgentsActiveOnClose: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDocument>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['owner'], default: 'owner', required: true },
    emailVerified: { type: Boolean, default: false, required: true },
    emailVerificationTokenHash: { type: String },
    emailVerificationExpiresAt: { type: Date },
    keepAgentsActiveOnClose: { type: Boolean, default: false, required: true },
  },
  { timestamps: true },
);

export const UserModel = model<UserDocument>('User', userSchema);
