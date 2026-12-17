import type { AgentKey, ApprovalRisk } from './types.js';

export type AgentHubOwnedActionKind =
  | 'email.send'
  | 'sheets.append_row'
  | 'sheets.update_cell'
  | 'file.write';

/**
 * Future extension boundary for Agent Hub-owned external actions.
 *
 * OpenMausBot MCP v1 cannot grant native MausBot approvals, and Agent Hub v1
 * does not execute real external side effects. Future custom backend tools
 * (Email, Sheets, File) must implement this interface so every side-effecting
 * action is gated by an Agent Hub Approval record and idempotencyKey.
 */
export interface AgentHubOwnedAction<TPayload = Record<string, unknown>, TResult = unknown> {
  readonly kind: AgentHubOwnedActionKind;
  readonly agentKey: AgentKey;
  readonly risk: ApprovalRisk;
  readonly requiresOwnerApproval: true;
  describePayload(payload: TPayload): string;
  execute(input: {
    ownerId: string;
    approvalId: string;
    idempotencyKey: string;
    payload: TPayload;
  }): Promise<TResult>;
}
