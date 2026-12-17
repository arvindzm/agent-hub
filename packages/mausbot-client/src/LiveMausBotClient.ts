import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  InterruptMausBotTaskResult,
  MausBotClient,
  MausBotHealthResult,
  MausBotRecord,
  MausBotTaskStatusResult,
  ReconcileBotInput,
  ReconcileBotResult,
  SubmitMausBotTaskInput,
  SubmitMausBotTaskResult,
} from './types.js';

const execFileAsync = promisify(execFile);

export type CliRunner = (
  file: string,
  args: string[],
  timeoutMs: number,
) => Promise<{ stdout: string; stderr: string }>;

export interface LiveMausBotConfig {
  enabled: boolean;
  cliPath: string;
  timeoutMs: number;
  cliRunner?: CliRunner;
  probeLocalServerHealth?: () => Promise<boolean>;
  probeMcpConnected?: () => Promise<boolean>;
}

const defaultCliRunner: CliRunner = async (file, args, timeoutMs) => {
  const { stdout, stderr } = await execFileAsync(file, args, { timeout: timeoutMs });
  return { stdout: String(stdout), stderr: String(stderr) };
};

/**
 * LiveMausBotClient behind the MAUSBOT_LIVE_ENABLED feature flag.
 *
 * Uses only documented OpenMausBot CLI commands (`openmausbot --version`,
 * `openmausbot account status`, `openmausbot mcp`) and provider CLI status checks.
 * Never invents undocumented HTTP endpoints, never assumes port 3100, never
 * reverse-engineers the MausBot UI, and never reads/modifies internal storage.
 */
export class LiveMausBotClient implements MausBotClient {
  public readonly mode = 'live' as const;
  private readonly runCli: CliRunner;

  constructor(private readonly config: LiveMausBotConfig) {
    this.runCli = config.cliRunner ?? defaultCliRunner;
  }

  async health(): Promise<MausBotHealthResult> {
    if (!this.config.enabled) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'engine_unavailable',
        message:
          'Live MausBot integration is disabled by feature flag (MAUSBOT_LIVE_ENABLED=false).',
        needsSetupReason:
          'Set MAUSBOT_LIVE_ENABLED=true and configure OpenMausBot CLI / MCP control plane.',
      };
    }

    let version: string | undefined;
    try {
      const res = await this.runCli(this.config.cliPath, ['--version'], this.config.timeoutMs);
      version = res.stdout.trim() || 'unknown';
    } catch {
      const serverRunning = this.config.probeLocalServerHealth
        ? await this.config.probeLocalServerHealth().catch(() => false)
        : false;

      if (serverRunning) {
        return {
          mode: 'live',
          status: 'needs_setup',
          readiness: 'server_not_connected',
          message: 'OpenMausBot server is running, but CLI/MCP control plane is not connected.',
          needsSetupReason:
            'OpenMausBot runs on 127.0.0.1:8799 inside its container. Pair or attach documented `openmausbot mcp` stdio control plane.',
        };
      }

      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'engine_unavailable',
        message: 'OpenMausBot engine/CLI is unavailable in this container.',
        needsSetupReason: `Verify the mausbot service (ghcr.io/milind-soni/openmausbot) is running and "${this.config.cliPath}" is available.`,
      };
    }

    const accountConnected = await this.checkAccountConnected();
    if (!accountConnected) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'server_not_connected',
        version,
        message: 'OpenMausBot CLI is installed, but server/account is not connected.',
        needsSetupReason:
          'Run `docker compose exec mausbot openmausbot pair` (or `openmausbot account login`) to connect.',
      };
    }

    const providers = await this.checkProviders();
    if (!providers.codex && !providers.claude) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'provider_login_missing',
        providers,
        version,
        message: 'OpenMausBot is connected, but no provider (Codex or Claude) is signed in.',
        needsSetupReason:
          'Sign in to Codex or Claude inside the private mausbot container via official provider CLI/OAuth.',
      };
    }

    const mcpConnected = this.config.probeMcpConnected
      ? await this.config.probeMcpConnected().catch(() => false)
      : false;

    if (!mcpConnected) {
      const readiness = providers.codex ? 'codex_connected' : 'claude_connected';
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness,
        providers,
        version,
        message: `${providers.codex ? 'Codex' : 'Claude'} provider connected; awaiting documented MCP control-plane session for cross-container dispatch.`,
        needsSetupReason:
          'Cross-container live task dispatch requires an active documented `openmausbot mcp` stdio bridge.',
      };
    }

    return {
      mode: 'live',
      status: 'healthy',
      readiness: 'ready',
      providers,
      version,
      message: 'OpenMausBot MCP control plane and provider sign-in are ready for real task dispatch.',
    };
  }

  private async checkAccountConnected(): Promise<boolean> {
    try {
      const { stdout } = await this.runCli(
        this.config.cliPath,
        ['account', 'status'],
        this.config.timeoutMs,
      );
      return !/not\s+logged\s+in|no\s+account/i.test(stdout);
    } catch {
      return false;
    }
  }

  private async checkProviders(): Promise<{ codex: boolean; claude: boolean }> {
    const [codex, claude] = await Promise.all([
      this.checkSingleProvider('codex', ['login', 'status']),
      this.checkSingleProvider('claude', ['auth', 'status']),
    ]);
    return { codex, claude };
  }

  private async checkSingleProvider(bin: string, args: string[]): Promise<boolean> {
    try {
      const { stdout } = await this.runCli(bin, args, this.config.timeoutMs);
      return !/not\s+logged\s+in|unauthenticated|signed\s+out/i.test(stdout);
    } catch {
      return false;
    }
  }

  async listBots(): Promise<MausBotRecord[]> {
    return [
      {
        botId: 'live-needs-setup',
        agentKey: 'manager',
        name: 'Manager (Live)',
        role: 'Orchestrator',
        permittedTools: [],
        provider: 'openmausbot',
        model: 'unconfigured',
        health: 'needs_setup',
        needsSetupReason:
          'Live bot listing requires an active documented `openmausbot mcp` stdio control-plane session.',
      },
    ];
  }

  async reconcileBot(input: ReconcileBotInput): Promise<ReconcileBotResult> {
    return {
      status: 'needs_setup',
      needsSetupReason: `Reconciling bot "${input.agentKey}" requires an active documented \`openmausbot mcp\` control-plane session.`,
    };
  }

  async submitTask(input: SubmitMausBotTaskInput): Promise<SubmitMausBotTaskResult> {
    return {
      status: 'needs_setup',
      needsSetupReason: `Live task dispatch for "${input.agentKey}" requires a documented \`openmausbot mcp\` stdio bridge; cross-container HTTP dispatch is not supported.`,
    };
  }

  async getTaskStatus(mausbotTaskId: string): Promise<MausBotTaskStatusResult> {
    return {
      mausbotTaskId,
      state: 'needs_setup',
      progressLogs: [],
      needsSetupReason:
        'Live task status polling requires an active documented `openmausbot mcp` stdio bridge.',
    };
  }

  async interruptTask(mausbotTaskId: string): Promise<InterruptMausBotTaskResult> {
    return {
      mausbotTaskId,
      status: 'needs_setup',
      message:
        'Live task interruption requires an active documented `openmausbot mcp` stdio bridge.',
    };
  }
}
