import { FakeMausBotClient } from './FakeMausBotClient.js';
import { LiveMausBotClient } from './LiveMausBotClient.js';
import type { MausBotClient } from './types.js';

export interface CreateMausBotClientOptions {
  mode: 'fake' | 'live';
  liveEnabled: boolean;
  cliPath?: string;
  serverUrl?: string;
  tokenFile?: string;
  timeoutMs?: number;
  taskTimeoutMs?: number;
}

export function createMausBotClient(options: CreateMausBotClientOptions): MausBotClient {
  if (options.mode === 'live') {
    return new LiveMausBotClient({
      enabled: options.liveEnabled,
      cliPath: options.cliPath ?? 'openmausbot',
      serverUrl: options.serverUrl ?? 'http://mausbot-proxy:8799',
      tokenFile: options.tokenFile ?? '/run/secrets/openmausbot_token',
      timeoutMs: options.timeoutMs ?? 10_000,
      taskTimeoutMs: options.taskTimeoutMs ?? 300_000,
    });
  }

  return new FakeMausBotClient();
}
