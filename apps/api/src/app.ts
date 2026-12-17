import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { MausBotClient } from '@agent-hub/mausbot-client';
import type { ApiConfig } from './config.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAgentModeRouter } from './routes/agentMode.js';
import { createAgentsRouter } from './routes/agents.js';
import { createApprovalsRouter } from './routes/approvals.js';
import { createAuditRouter } from './routes/audit.js';
import { createAuthRouter } from './routes/auth.js';
import { createEventsRouter } from './routes/events.js';
import { createMemoriesRouter } from './routes/memories.js';
import { createSettingsRouter } from './routes/settings.js';
import { createTasksRouter } from './routes/tasks.js';
import type { AgentModeService } from './services/agentModeService.js';
import type { EventBus } from './services/eventBus.js';
import type { Mailer } from './services/mailer.js';
import type { TaskQueueAdapter } from './services/queue.js';

export interface AppDependencies {
  config: ApiConfig;
  mailer: Mailer;
  mausbotClient: MausBotClient;
  agentModeService: AgentModeService;
  taskQueue: TaskQueueAdapter;
  eventBus: EventBus;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(
    cors({
      origin: deps.config.APP_ORIGIN,
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/health', async (_req, res) => {
    const mausbot = await deps.mausbotClient.health();
    res.json({
      ok: true,
      service: 'api',
      mausbot,
      timestamp: new Date().toISOString(),
    });
  });

  app.use(
    '/api/auth',
    createAuthRouter({
      config: deps.config,
      mailer: deps.mailer,
      mausbotClient: deps.mausbotClient,
      agentModeService: deps.agentModeService,
      taskQueue: deps.taskQueue,
    }),
  );
  app.use('/api/agent-mode', createAgentModeRouter(deps.agentModeService));
  app.use('/api/agents', createAgentsRouter(deps.mausbotClient));
  app.use(
    '/api/tasks',
    createTasksRouter({
      agentModeService: deps.agentModeService,
      taskQueue: deps.taskQueue,
      mausbotClient: deps.mausbotClient,
      eventBus: deps.eventBus,
    }),
  );
  app.use(
    '/api/approvals',
    createApprovalsRouter({
      agentModeService: deps.agentModeService,
      taskQueue: deps.taskQueue,
      eventBus: deps.eventBus,
    }),
  );
  app.use('/api/memories', createMemoriesRouter());
  app.use('/api/audit', createAuditRouter());
  app.use(
    '/api/settings',
    createSettingsRouter({
      config: deps.config,
      mailer: deps.mailer,
      mausbotClient: deps.mausbotClient,
    }),
  );
  app.use('/api/events', createEventsRouter(deps.eventBus));

  app.use(errorHandler);

  return app;
}
