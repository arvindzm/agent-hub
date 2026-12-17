import { Router } from 'express';
import { requireOwnerAuth, type AuthenticatedRequest } from '../middleware/auth.js';
import type { EventBus } from '../services/eventBus.js';

export function createEventsRouter(eventBus: EventBus): Router {
  const router = Router();
  router.use(requireOwnerAuth);

  router.get('/', (req: AuthenticatedRequest, res) => {
    const ownerId = String(req.owner!._id);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const send = (payload: unknown) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    send({
      type: 'heartbeat',
      timestamp: new Date().toISOString(),
      payload: { connected: true },
    });

    const unsubscribe = eventBus.subscribeOwner(ownerId, (event) => {
      send(event);
    });

    const keepAlive = setInterval(() => {
      send({
        type: 'heartbeat',
        timestamp: new Date().toISOString(),
        payload: { ping: true },
      });
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  return router;
}
