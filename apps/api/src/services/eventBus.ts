import { EventEmitter } from 'node:events';
import type { StreamEvent } from '@agent-hub/shared';
import { Redis } from 'ioredis';
import { logger } from '../logger.js';

export const STREAM_CHANNEL = 'agent-hub:events';

export class EventBus {
  private readonly emitter = new EventEmitter();
  private subscriber?: Redis;

  constructor(redisUrl?: string) {
    this.emitter.setMaxListeners(100);
    if (redisUrl) {
      this.subscriber = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: null,
      });
      this.subscriber.on('error', (err) => {
        logger.warn('Redis event subscriber error', { error: err.message });
      });
    }
  }

  async start(): Promise<void> {
    if (!this.subscriber) return;
    await this.subscriber.connect();
    await this.subscriber.subscribe(STREAM_CHANNEL);
    this.subscriber.on('message', (_channel, raw) => {
      try {
        const parsed = JSON.parse(raw) as { ownerId: string; event: StreamEvent };
        if (parsed.ownerId && parsed.event) {
          this.emitter.emit(parsed.ownerId, parsed.event);
        }
      } catch {
        // Ignore malformed event payloads
      }
    });
  }

  emitToOwner(ownerId: string, event: StreamEvent): void {
    this.emitter.emit(ownerId, event);
  }

  subscribeOwner(ownerId: string, listener: (event: StreamEvent) => void): () => void {
    this.emitter.on(ownerId, listener);
    return () => {
      this.emitter.off(ownerId, listener);
    };
  }

  async close(): Promise<void> {
    if (this.subscriber) {
      await this.subscriber.quit().catch(() => undefined);
    }
  }
}
