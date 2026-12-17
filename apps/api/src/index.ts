import mongoose from 'mongoose';
import { createMausBotClient } from '@agent-hub/mausbot-client';
import { createApp } from './app.js';
import { loadApiConfig } from './config.js';
import { logger } from './logger.js';
import { AgentModeService } from './services/agentModeService.js';
import { EventBus } from './services/eventBus.js';
import { createMailer } from './services/mailer.js';
import { createBullTaskQueue } from './services/queue.js';

async function main() {
  const config = loadApiConfig();

  await mongoose.connect(config.MONGO_URI);
  logger.info('Connected to MongoDB');

  const eventBus = new EventBus(config.REDIS_URL);
  await eventBus.start();

  const taskQueue = createBullTaskQueue(config.REDIS_URL);
  const mailer = createMailer(config);
  const mausbotClient = createMausBotClient({
    mode: config.MAUSBOT_MODE,
    liveEnabled: config.MAUSBOT_LIVE_ENABLED,
    cliPath: config.MAUSBOT_CLI_PATH,
    serverUrl: config.OPENMAUSBOT_URL,
    tokenFile: config.OPENMAUSBOT_TOKEN_FILE,
    timeoutMs: config.MAUSBOT_REQUEST_TIMEOUT_MS,
    taskTimeoutMs: config.MAUSBOT_TASK_TIMEOUT_MS,
  });

  const agentModeService = new AgentModeService(config.AGENT_LEASE_TTL_SECONDS, eventBus);

  const app = createApp({
    config,
    mailer,
    mausbotClient,
    agentModeService,
    taskQueue,
    eventBus,
  });

  const server = app.listen(config.API_PORT, () => {
    logger.info('Agent Hub API listening', { port: config.API_PORT });
  });

  const shutdown = async (signal: string) => {
    logger.info('Shutting down API', { signal });
    server.close();
    await eventBus.close();
    await taskQueue.close();
    await mongoose.disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.error('Failed to start API', {
    error: err instanceof Error ? err.message : 'unknown',
  });
  process.exit(1);
});
