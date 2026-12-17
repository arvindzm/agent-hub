import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(2).max(80),
  password: z
    .string()
    .min(12, 'Password must be at least 12 characters')
    .max(128),
});

export const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

export const verifyEmailSchema = z.object({
  token: z.string().trim().min(16).max(256),
});

export const createTaskSchema = z.object({
  title: z.string().trim().min(2).max(140),
  prompt: z.string().trim().min(1).max(10000),
  assignedAgentKey: z.string().trim().min(1).max(64).default('manager'),
  dispatchNow: z.boolean().default(true),
  simulateOutcome: z
    .enum(['success', 'failure', 'approval_required', 'cancel'])
    .optional(),
});

export const agentModeToggleSchema = z.object({
  enabled: z.boolean(),
});

export const approvalDecisionSchema = z.object({
  decision: z.enum(['approve_once', 'deny']),
  note: z.string().trim().max(500).optional(),
});

export const updateSettingsSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  keepAgentsActiveOnClose: z.boolean().optional(),
});

export const createMemorySchema = z.object({
  agentKey: z.string().trim().min(1).max(64),
  content: z.string().trim().min(1).max(4000),
  source: z.string().trim().min(1).max(120).default('manual'),
  relevance: z.number().min(0).max(1).default(0.8),
});
