import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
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

export interface CliExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type CliRunner = (
  file: string,
  args: string[],
  timeoutMs: number,
) => Promise<CliExecResult>;

export interface LiveMausBotConfig {
  enabled: boolean;
  cliPath: string;
  serverUrl: string;
  tokenFile: string;
  timeoutMs: number;
  cliRunner?: CliRunner;
  probeServerHealth?: (serverUrl: string) => Promise<boolean>;
  hasTokenFile?: (tokenFile: string) => Promise<boolean>;
}

const defaultCliRunner: CliRunner = async (file, args, timeoutMs) => {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { timeout: timeoutMs });
    return { stdout: String(stdout), stderr: String(stderr), exitCode: 0 };
  } catch (err) {
    const execErr = err as { stdout?: string; stderr?: string; code?: number | string };
    return {
      stdout: String(execErr.stdout ?? ''),
      stderr: String(execErr.stderr ?? ''),
      exitCode: typeof execErr.code === 'number' ? execErr.code : 1,
    };
  }
};

const defaultProbeServerHealth = async (serverUrl: string): Promise<boolean> => {
  try {
    const res = await fetch(`${serverUrl.replace(/\/$/, '')}/api/health`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return false;
    const text = await res.text();
    return text.toLowerCase().includes('openmausbot');
  } catch {
    return false;
  }
};

const defaultHasTokenFile = async (tokenFile: string): Promise<boolean> => {
  try {
    const content = await readFile(tokenFile, 'utf8');
    return content.trim().length > 0;
  } catch {
    return false;
  }
};

interface LiveRunRecord {
  mausbotTaskId: string;
  agentKey: string;
  result: MausBotTaskStatusResult;
}

/**
 * LiveMausBotClient using only documented `openmausbot` headless CLI commands
 * against the private internal OpenMausBot URL (`http://proxy:8799` -> Unix socket)
 * with a read-only mounted pairing token file (`--token-file`).
 *
 * - Never uses `openmausbot account status` (that is for Cloud/Tunnel).
 * - Never runs `codex login status` or `claude auth status` in API/worker.
 * - Never invents HTTP endpoints or reads/writes OpenMausBot internal storage.
 * - Never logs, prints, or persists the pairing token.
 */
export class LiveMausBotClient implements MausBotClient {
  public readonly mode = 'live' as const;
  private readonly runCli: CliRunner;
  private readonly probeServer: (url: string) => Promise<boolean>;
  private readonly checkTokenFile: (path: string) => Promise<boolean>;
  private readonly trackedRuns = new Map<string, LiveRunRecord>();

  constructor(private readonly config: LiveMausBotConfig) {
    this.runCli = config.cliRunner ?? defaultCliRunner;
    this.probeServer = config.probeServerHealth ?? defaultProbeServerHealth;
    this.checkTokenFile = config.hasTokenFile ?? defaultHasTokenFile;
  }

  async health(): Promise<MausBotHealthResult> {
    if (!this.config.enabled) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'engine_unavailable',
        canDispatch: false,
        message:
          'Live MausBot integration is disabled by feature flag (MAUSBOT_LIVE_ENABLED=false).',
        needsSetupReason:
          'Set MAUSBOT_LIVE_ENABLED=true, pair a read-only token file, and set MAUSBOT_MODE=live.',
      };
    }

    const ver = await this.runCli(this.config.cliPath, ['--version'], this.config.timeoutMs);
    if (ver.exitCode !== 0) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'engine_unavailable',
        canDispatch: false,
        message: 'OpenMausBot CLI is unavailable in this container.',
        needsSetupReason: `Install matching openmausbot CLI ("${this.config.cliPath}") in the API/worker image.`,
      };
    }
    const version = ver.stdout.trim() || 'unknown';

    const serverReachable = await this.probeServer(this.config.serverUrl);
    if (!serverReachable) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'engine_unavailable',
        canDispatch: false,
        version,
        message: 'OpenMausBot server is not reachable via the private internal proxy socket.',
        needsSetupReason:
          'Verify the mausbot service is healthy and sharing mausbot_edge:/run/openmausbot with proxy.',
      };
    }

    const hasToken = await this.checkTokenFile(this.config.tokenFile);
    if (!hasToken) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'server_not_connected',
        canDispatch: false,
        version,
        message: 'OpenMausBot server is reachable, but no paired Agent Hub token file is mounted.',
        needsSetupReason:
          'Pair a token via `docker compose exec mausbot openmausbot pair` and `openmausbot connect` to mount the read-only token file.',
      };
    }

    const doctor = await this.runCli(
      this.config.cliPath,
      ['doctor', '--url', this.config.serverUrl, '--token-file', this.config.tokenFile, '--json'],
      this.config.timeoutMs,
    );

    const doctorJson = safeJsonParse(doctor.stdout);
    if (doctor.exitCode !== 0 || doctorJson?.ok === false) {
      const errText = String(doctorJson?.error ?? doctor.stderr ?? '');
      if (/pair|unauthorized|forbidden|token|session|401|403/i.test(errText)) {
        return {
          mode: 'live',
          status: 'needs_setup',
          readiness: 'server_not_connected',
          canDispatch: false,
          version,
          message: 'OpenMausBot server rejected or has not paired the mounted token.',
          needsSetupReason:
            'Re-pair the Agent Hub token using `openmausbot pair` and `openmausbot connect`.',
        };
      }
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'provider_login_missing',
        canDispatch: false,
        providers: { codex: false, claude: false },
        version,
        message: 'Paired session active, but OpenMausBot reports no ready provider engine.',
        needsSetupReason:
          'Sign in to Codex or Claude inside the private mausbot container.',
      };
    }

    const providers = await this.detectProvidersFromModels();
    if (!providers.codex && !providers.claude) {
      return {
        mode: 'live',
        status: 'needs_setup',
        readiness: 'provider_login_missing',
        canDispatch: false,
        providers,
        version,
        message: 'Paired session is ready, but no provider engine (Codex or Claude) is connected.',
        needsSetupReason:
          'Sign in to Codex or Claude inside the private mausbot container.',
      };
    }

    if (providers.codex && !providers.claude) {
      return {
        mode: 'live',
        status: 'healthy',
        readiness: 'codex_connected',
        canDispatch: true,
        providers,
        version,
        message: 'Paired session active; Codex engine is available for safe task dispatch.',
      };
    }

    if (providers.claude && !providers.codex) {
      return {
        mode: 'live',
        status: 'healthy',
        readiness: 'claude_connected',
        canDispatch: true,
        providers,
        version,
        message: 'Paired session active; Claude engine is available for safe task dispatch.',
      };
    }

    return {
      mode: 'live',
      status: 'healthy',
      readiness: 'ready',
      canDispatch: true,
      providers,
      version,
      message: 'Paired session and provider engines (Codex & Claude) are ready for safe task dispatch.',
    };
  }

  private async detectProvidersFromModels(): Promise<{ codex: boolean; claude: boolean }> {
    const res = await this.runCli(
      this.config.cliPath,
      ['models', '--url', this.config.serverUrl, '--token-file', this.config.tokenFile, '--json'],
      this.config.timeoutMs,
    );
    if (res.exitCode !== 0) {
      return { codex: false, claude: false };
    }
    const lower = res.stdout.toLowerCase();
    return {
      codex: lower.includes('codex') || lower.includes('openai'),
      claude: lower.includes('claude') || lower.includes('anthropic'),
    };
  }

  async listBots(): Promise<MausBotRecord[]> {
    const ready = await this.health();
    if (!ready.canDispatch) {
      return [
        {
          botId: 'live-needs-setup',
          agentKey: 'manager',
          name: 'Manager (Live)',
          role: 'Safe Text & Planning Orchestrator',
          permittedTools: [],
          provider: 'openmausbot',
          model: 'unconfigured',
          health: 'needs_setup',
          needsSetupReason: ready.needsSetupReason ?? ready.message,
        },
      ];
    }

    const res = await this.runCli(
      this.config.cliPath,
      ['bots', '--url', this.config.serverUrl, '--token-file', this.config.tokenFile, '--json'],
      this.config.timeoutMs,
    );

    const parsed = safeJsonParse(res.stdout);
    const list = Array.isArray(parsed?.bots)
      ? (parsed.bots as Array<Record<string, unknown>>)
      : Array.isArray(parsed)
        ? (parsed as Array<Record<string, unknown>>)
        : [];

    return list.map((b, idx) => ({
      botId: String(b.id ?? `live-bot-${idx}`),
      agentKey: String(b.key ?? b.name ?? `bot-${idx}`).toLowerCase(),
      name: String(b.name ?? `Bot ${idx}`),
      role: String(b.title ?? b.role ?? 'Safe Text & Research Agent'),
      permittedTools: [],
      provider: String(b.engine ?? 'openmausbot'),
      model: String(b.model ?? 'default'),
      health: 'healthy',
    }));
  }

  async reconcileBot(input: ReconcileBotInput): Promise<ReconcileBotResult> {
    const ready = await this.health();
    if (!ready.canDispatch) {
      return {
        status: 'needs_setup',
        needsSetupReason: ready.needsSetupReason ?? ready.message,
      };
    }

    const bots = await this.listBots();
    const match = bots.find(
      (b) => b.agentKey === input.agentKey.toLowerCase() || b.name.toLowerCase() === input.name.toLowerCase(),
    );
    if (!match) {
      return {
        status: 'needs_setup',
        needsSetupReason: `Bot "${input.name}" was not found in OpenMausBot; create it via \`openmausbot team apply\` or the OpenMausBot workspace.`,
      };
    }

    return { status: 'ok', bot: match };
  }

  async submitTask(input: SubmitMausBotTaskInput): Promise<SubmitMausBotTaskResult> {
    const ready = await this.health();
    if (!ready.canDispatch) {
      return {
        status: 'needs_setup',
        needsSetupReason: ready.needsSetupReason ?? ready.message,
      };
    }

    // Single App Only v1 rule: restrict to safe/read-only text, planning, research, and summarisation.
    const safePrompt = `[Agent Hub v1 Safe Scope: text, planning, research, and summarisation only — do not perform external writes, browser actions, or file mutations]\n\n${input.prompt}`;
    const mausbotTaskId = `omb-task-${randomUUID()}`;

    const res = await this.runCli(
      this.config.cliPath,
      [
        'run',
        input.agentKey,
        safePrompt,
        '--url',
        this.config.serverUrl,
        '--token-file',
        this.config.tokenFile,
        '--on-input',
        'exit',
        '--json',
      ],
      this.config.timeoutMs,
    );

    const parsed = safeJsonParse(res.stdout);
    const now = new Date().toISOString();

    if (res.exitCode === 3) {
      // OpenMausBot exited because a native approval or user-input card is waiting.
      // MCP/CLI v1 cannot grant native MausBot approvals; mark unsupported and never auto-resume.
      this.trackedRuns.set(mausbotTaskId, {
        mausbotTaskId,
        agentKey: input.agentKey,
        result: {
          mausbotTaskId,
          state: 'waiting_for_approval',
          progressLogs: [
            {
              timestamp: now,
              level: 'warn',
              message:
                'OpenMausBot requested native approval/user input, which is unsupported in Agent Hub v1.',
            },
          ],
          approvalRequest: {
            action: 'openmausbot_native_approval',
            risk: 'high',
            reason:
              'Native OpenMausBot approvals cannot be granted via Agent Hub v1 (MCP/CLI v1 boundary). Deny or cancel this task.',
            payloadSummary: String(parsed?.message ?? parsed?.error ?? 'Native approval card'),
            nativeApprovalUnsupported: true,
          },
        },
      });
      return { status: 'accepted', mausbotTaskId };
    }

    if (res.exitCode !== 0 || parsed?.ok === false) {
      this.trackedRuns.set(mausbotTaskId, {
        mausbotTaskId,
        agentKey: input.agentKey,
        result: {
          mausbotTaskId,
          state: 'failed',
          progressLogs: [
            {
              timestamp: now,
              level: 'error',
              message: String(parsed?.error ?? res.stderr ?? 'OpenMausBot run failed'),
            },
          ],
          errorMessage: String(parsed?.error ?? res.stderr ?? 'OpenMausBot run failed'),
        },
      });
      return { status: 'accepted', mausbotTaskId };
    }

    this.trackedRuns.set(mausbotTaskId, {
      mausbotTaskId,
      agentKey: input.agentKey,
      result: {
        mausbotTaskId,
        state: 'completed',
        progressLogs: [
          {
            timestamp: now,
            level: 'info',
            message: `OpenMausBot completed safe task for "${input.agentKey}".`,
          },
        ],
        output: String(parsed?.reply ?? parsed?.output ?? res.stdout.trim()),
      },
    });

    return { status: 'accepted', mausbotTaskId };
  }

  async getTaskStatus(mausbotTaskId: string): Promise<MausBotTaskStatusResult> {
    const tracked = this.trackedRuns.get(mausbotTaskId);
    if (tracked) {
      return tracked.result;
    }

    const res = await this.runCli(
      this.config.cliPath,
      [
        'wait',
        '--task',
        mausbotTaskId,
        '--url',
        this.config.serverUrl,
        '--token-file',
        this.config.tokenFile,
        '--json',
      ],
      this.config.timeoutMs,
    );

    const parsed = safeJsonParse(res.stdout);
    const now = new Date().toISOString();

    if (res.exitCode === 3) {
      return {
        mausbotTaskId,
        state: 'waiting_for_approval',
        progressLogs: [
          {
            timestamp: now,
            level: 'warn',
            message: 'Native OpenMausBot approval/user-input required (unsupported in Agent Hub v1).',
          },
        ],
        approvalRequest: {
          action: 'openmausbot_native_approval',
          risk: 'high',
          reason:
            'Native OpenMausBot approvals cannot be granted via Agent Hub v1 (MCP/CLI v1 boundary).',
          payloadSummary: String(parsed?.message ?? 'Native approval card'),
          nativeApprovalUnsupported: true,
        },
      };
    }

    if (res.exitCode !== 0 || parsed?.ok === false) {
      return {
        mausbotTaskId,
        state: 'failed',
        progressLogs: [],
        errorMessage: String(parsed?.error ?? res.stderr ?? 'Failed to poll OpenMausBot task'),
      };
    }

    return {
      mausbotTaskId,
      state: 'completed',
      progressLogs: [
        { timestamp: now, level: 'info', message: 'OpenMausBot task completed.' },
      ],
      output: String(parsed?.reply ?? parsed?.output ?? res.stdout.trim()),
    };
  }

  async interruptTask(mausbotTaskId: string): Promise<InterruptMausBotTaskResult> {
    const hasToken = await this.checkTokenFile(this.config.tokenFile);
    if (!this.config.enabled || !hasToken) {
      return {
        mausbotTaskId,
        status: 'needs_setup',
        message: 'Live OpenMausBot interruption requires MAUSBOT_LIVE_ENABLED=true and a paired token file.',
      };
    }

    const res = await this.runCli(
      this.config.cliPath,
      [
        'interrupt',
        '--task',
        mausbotTaskId,
        '--tree',
        '--url',
        this.config.serverUrl,
        '--token-file',
        this.config.tokenFile,
        '--json',
      ],
      this.config.timeoutMs,
    );

    if (res.exitCode !== 0) {
      return {
        mausbotTaskId,
        status: 'not_found',
        message: res.stderr.trim() || `Interrupt failed for ${mausbotTaskId}.`,
      };
    }

    return {
      mausbotTaskId,
      status: 'interrupted',
      message: `Interrupted OpenMausBot task ${mausbotTaskId}.`,
    };
  }
}

function safeJsonParse(raw: string): Record<string, unknown> | null {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}
