import type { Types } from 'mongoose';
import type { MausBotClient } from '@agent-hub/mausbot-client';
import { AgentModel } from './models/Agent.js';
import { MemoryModel } from './models/Memory.js';

const DEFAULT_AGENTS = [
  {
    key: 'manager',
    name: 'Manager',
    role: 'Orchestrator & Task Router',
    description: 'Coordinates multi-step requests and delegates work to specialist agents.',
    permittedTools: ['delegate_task', 'read_memory', 'write_memory'],
    provider: 'openmausbot',
    modelName: 'orchestrator-default',
  },
  {
    key: 'research',
    name: 'Research',
    role: 'Web & Document Analyst',
    description: 'Gathers references, summarizes documentation, and extracts structured findings.',
    permittedTools: ['web_search', 'fetch_doc', 'read_memory', 'write_memory'],
    provider: 'openmausbot',
    modelName: 'research-default',
  },
  {
    key: 'email',
    name: 'Email',
    role: 'Inbox Triage & Draft Composer',
    description: 'Summarizes threads and drafts replies; sending requires owner approval.',
    permittedTools: ['read_inbox', 'draft_email', 'send_email'],
    provider: 'openmausbot',
    modelName: 'comms-default',
  },
  {
    key: 'sheets',
    name: 'Sheets',
    role: 'Spreadsheet & Ledger Operator',
    description: 'Reads tabular data and prepares updates; mutations require owner approval.',
    permittedTools: ['read_sheet', 'append_row', 'update_cell'],
    provider: 'openmausbot',
    modelName: 'tabular-default',
  },
];

export async function ensureOwnerDefaultAgents(
  ownerId: Types.ObjectId | string,
  mausbotClient: MausBotClient,
): Promise<void> {
  const existingCount = await AgentModel.countDocuments({ ownerId });
  if (existingCount > 0) {
    return;
  }

  for (const spec of DEFAULT_AGENTS) {
    const reconciled = await mausbotClient.reconcileBot({
      agentKey: spec.key,
      name: spec.name,
      role: spec.role,
      permittedTools: spec.permittedTools,
      provider: spec.provider,
      model: spec.modelName,
    });

    await AgentModel.create({
      ownerId,
      key: spec.key,
      name: spec.name,
      role: spec.role,
      description: spec.description,
      permittedTools: spec.permittedTools,
      provider: reconciled.bot?.provider ?? spec.provider,
      modelName: reconciled.bot?.model ?? spec.modelName,
      health: reconciled.status === 'ok' ? reconciled.bot?.health ?? 'healthy' : 'needs_setup',
      memoryCount: 1,
      mausbotBotId: reconciled.bot?.botId,
      needsSetupReason: reconciled.needsSetupReason,
    });

    await MemoryModel.create({
      ownerId,
      agentKey: spec.key,
      content: `${spec.name} initialized for owner workspace.`,
      source: 'system:seed',
      relevance: 0.75,
    });
  }
}
