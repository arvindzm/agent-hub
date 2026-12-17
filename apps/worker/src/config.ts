import { z } from 'zod';
import { parseEnv } from '@agent-hub/shared';

const workerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MONGO_URI: z.string().min(1).default('mongodb://localhost:27017/agent_hub'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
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
  POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(5000).default(500),
  WORKER_MAX_POLLS: z.coerce.number().int().positive().default(30),
});

export type WorkerConfig = z.infer<typeof workerEnvSchema>;

export function loadWorkerConfig(
  source: Record<string, string | undefined> = process.env,
): WorkerConfig {
  return parseEnv(workerEnvSchema, source);
}
