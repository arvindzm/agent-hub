import { redactSensitive } from '@agent-hub/shared';
import type { Types } from 'mongoose';
import { AuditLogModel } from '../models/AuditLog.js';

export interface WriteAuditInput {
  ownerId: Types.ObjectId | string;
  actorType: 'owner' | 'worker' | 'system';
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}

export async function writeAuditEvent(input: WriteAuditInput): Promise<void> {
  await AuditLogModel.create({
    ownerId: input.ownerId,
    actorType: input.actorType,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: input.metadata ? redactSensitive(input.metadata) : undefined,
  });
}
