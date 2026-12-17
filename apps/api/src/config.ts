import { z } from 'zod';
import { parseEnv } from '@agent-hub/shared';

const apiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  APP_ORIGIN: z.string().url().default('http://localhost:5173'),
  SESSION_SECRET: z
    .string()
    .min(16)
    .default('dev-session-secret-change-in-production-32chars'),
  CSRF_SECRET: z
    .string()
    .min(16)
    .default('dev-csrf-secret-change-in-production-32chars'),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(24),
  AGENT_LEASE_TTL_SECONDS: z.coerce.number().int().min(15).max(3600).default(60),
  MONGO_URI: z
    .string()
    .min(1)
    .default('mongodb://localhost:27017/agent_hub'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().default('Agent Hub <noreply@localhost>'),
  EMAIL_VERIFICATION_REQUIRED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  MAUSBOT_MODE: z.enum(['fake', 'live']).default('fake'),
  MAUSBOT_LIVE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  MAUSBOT_CLI_PATH: z.string().default('openmausbot'),
  OPENMAUSBOT_URL: z.string().url().default('http://mausbot-proxy:8799'),
  OPENMAUSBOT_TOKEN_FILE: z.string().default('/run/secrets/openmausbot_token'),
  MAUSBOT_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  MAUSBOT_TASK_TIMEOUT_MS: z.coerce.number().int().positive().default(300000),
});

export type ApiConfig = z.infer<typeof apiEnvSchema>;

export function loadApiConfig(
  source: Record<string, string | undefined> = process.env,
): ApiConfig {
  return parseEnv(apiEnvSchema, source);
}
