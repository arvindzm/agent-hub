import type { AgentModeStateDTO } from '@agent-hub/shared';
import type { MausBotClient } from '@agent-hub/mausbot-client';
import type { Types } from 'mongoose';
import { AgentModeStateModel } from '../models/AgentModeState.js';
import { RunModel } from '../models/Run.js';
import { TaskModel } from '../models/Task.js';
import { UserModel } from '../models/User.js';
import { writeAuditEvent } from './auditService.js';
import type { EventBus } from './eventBus.js';
import type { TaskQueueAdapter } from './queue.js';

export function isLeaseCurrentlyValid(
  state: { enabled: boolean; leaseExpiresAt: Date | null } | null,
  keepAgentsActiveOnClose: boolean,
  now: Date = new Date(),
): boolean {
  if (!state || !state.enabled) {
    return false;
  }
  if (keepAgentsActiveOnClose) {
    return true;
  }
  if (!state.leaseExpiresAt) {
    return false;
  }
  return state.leaseExpiresAt.getTime() > now.getTime();
}

export function toAgentModeDTO(
  state: {
    enabled: boolean;
    leaseExpiresAt: Date | null;
    lastHeartbeatAt: Date | null;
  } | null,
  keepAgentsActiveOnClose: boolean,
  now: Date = new Date(),
): AgentModeStateDTO {
  const leaseActive = isLeaseCurrentlyValid(state, keepAgentsActiveOnClose, now);
  return {
    enabled: state?.enabled ?? false,
    leaseActive,
    leaseExpiresAt: state?.leaseExpiresAt ? state.leaseExpiresAt.toISOString() : null,
    keepAgentsActiveOnClose,
    lastHeartbeatAt: state?.lastHeartbeatAt ? state.lastHeartbeatAt.toISOString() : null,
  };
}

export class AgentModeService {
  constructor(
    private readonly leaseTtlSeconds: number,
    private readonly eventBus: EventBus,
  ) {}

  async getState(ownerId: Types.ObjectId | string): Promise<AgentModeStateDTO> {
    const [state, user] = await Promise.all([
      AgentModeStateModel.findOne({ ownerId }),
      UserModel.findById(ownerId).select('keepAgentsActiveOnClose'),
    ]);
    return toAgentModeDTO(state, user?.keepAgentsActiveOnClose ?? false);
  }

  async setEnabled(
    ownerId: Types.ObjectId | string,
    enabled: boolean,
    actorType: 'owner' | 'system' = 'owner',
  ): Promise<AgentModeStateDTO> {
    const now = new Date();
    const leaseExpiresAt = enabled
      ? new Date(now.getTime() + this.leaseTtlSeconds * 1000)
      : null;

    const [state, user] = await Promise.all([
      AgentModeStateModel.findOneAndUpdate(
        { ownerId },
        {
          $set: {
            enabled,
            leaseExpiresAt,
            lastHeartbeatAt: enabled ? now : null,
          },
        },
        { upsert: true, new: true },
      ),
      UserModel.findById(ownerId).select('keepAgentsActiveOnClose'),
    ]);

    const dto = toAgentModeDTO(state, user?.keepAgentsActiveOnClose ?? false, now);

    await writeAuditEvent({
      ownerId,
      actorType,
      action: enabled ? 'agent_mode.enabled' : 'agent_mode.disabled',
      targetType: 'agent_mode',
      metadata: { leaseExpiresAt: dto.leaseExpiresAt },
    });

    this.eventBus.emitToOwner(String(ownerId), {
      type: 'agentMode.updated',
      timestamp: now.toISOString(),
      payload: dto as unknown as Record<string, unknown>,
    });

    return dto;
  }

  async renewHeartbeat(ownerId: Types.ObjectId | string): Promise<AgentModeStateDTO> {
    const now = new Date();
    const [existing, user] = await Promise.all([
      AgentModeStateModel.findOne({ ownerId }),
      UserModel.findById(ownerId).select('keepAgentsActiveOnClose'),
    ]);

    if (!existing || !existing.enabled) {
      return toAgentModeDTO(existing, user?.keepAgentsActiveOnClose ?? false, now);
    }

    existing.lastHeartbeatAt = now;
    existing.leaseExpiresAt = new Date(now.getTime() + this.leaseTtlSeconds * 1000);
    await existing.save();

    const dto = toAgentModeDTO(existing, user?.keepAgentsActiveOnClose ?? false, now);
    this.eventBus.emitToOwner(String(ownerId), {
      type: 'agentMode.updated',
      timestamp: now.toISOString(),
      payload: dto as unknown as Record<string, unknown>,
    });
    return dto;
  }

  async disableAndInterruptOnLogout(
    ownerId: Types.ObjectId | string,
    mausbotClient: MausBotClient,
    taskQueue: TaskQueueAdapter,
  ): Promise<void> {
    await this.setEnabled(ownerId, false, 'owner');
    const removedJobs = await taskQueue.cancelQueuedForOwner(String(ownerId));

    const activeTasks = await TaskModel.find({
      ownerId,
      status: { $in: ['queued', 'running', 'waiting_for_approval'] },
    });

    for (const task of activeTasks) {
      task.status = 'cancelled';
      await task.save();

      if (task.latestRunId) {
        const run = await RunModel.findOne({ _id: task.latestRunId, ownerId });
        if (run) {
          if (run.mausbotTaskId || run.mausbotThreadId) {
            await mausbotClient
              .interruptTask({
                mausbotTaskId: run.mausbotTaskId ?? run.mausbotThreadId!,
                botTarget: run.mausbotBotTarget ?? run.agentKey,
                threadId: run.mausbotThreadId,
              })
              .catch(() => undefined);
          }
          run.status = 'cancelled';
          run.finishedAt = new Date();
          run.logs.push({
            timestamp: new Date().toISOString(),
            level: 'warn',
            message: 'Cancelled on owner logout.',
          });
          await run.save();
        }
      }
    }

    await writeAuditEvent({
      ownerId,
      actorType: 'owner',
      action: 'agent_mode.logout_cleanup',
      targetType: 'agent_mode',
      metadata: {
        removedQueuedJobs: removedJobs,
        cancelledActiveTasks: activeTasks.length,
      },
    });
  }
}
