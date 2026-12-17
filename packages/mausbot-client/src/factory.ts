import { FakeMausBotClient } from './FakeMausBotClient.js';
import { LiveMausBotClient } from './LiveMausBotClient.js';
import type { MausBotClient } from './types.js';

export interface CreateMausBotClientOptions {
  mode: 'fake' | 'live';
  liveEnabled: boolean;
  cliPath?: string;
  timeoutMs?: number;
}

export function createMausBotClient(options: CreateMausBotClientOptions): MausBotClient {
  if (options.mode === 'live') {
    return new LiveMausBotClient({
      enabled: options.liveEnabled,
      cliPath: options.cliPath ?? 'openmausbot',
      timeoutMs: options.timeoutMs ?? 10_000,
    });
  }

  return new FakeMausBotClient();
}
