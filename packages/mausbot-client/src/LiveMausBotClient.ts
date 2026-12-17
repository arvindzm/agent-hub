import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type {
  InterruptMausBotTaskResult,
  MausBotClient,
  MausBotHealthResult,
  MausBotInterruptTarget,
  MausBotRecord,
  MausBotStatusQuery,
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
  taskTimeoutMs?: number;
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

/**
 * LiveMausBotClient using only documented `openmausbot` headless CLI commands
 * against the private internal `mausbot-proxy` URL (`http://mausbot-proxy:8799` -> Unix socket)
 * with a read-only mounted pairing token file (`--token-file`).
 *
 * Stateless across restarts: all OpenMausBot identifiers (botTarget, threadId,
 * sinceMs, sendId) are returned to the worker and persisted durably in MongoDB.
 */
export class LiveMausBotClient implements MausBotClient {
  public readonly mode = 'live' as const;
  private readonly runCli: CliRunner;
  private readonly probeServer: (url: string) => Promise<boolean>;
  private readonly checkTokenFile: (path: string) => Promise<boolean>;
  private readonly taskTimeoutMs: number;

  constructor(private readonly config: LiveMausBotConfig) {
    this.runCli = config.cliRunner ?? defaultCliRunner;
    this.probeServer = config.probeServerHealth ?? defaultProbeServerHealth;
    this.checkTokenFile = config.hasTokenFile ?? defaultHasTokenFile;
    this.taskTimeoutMs = config.taskTimeoutMs ?? 300_000;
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
        message: 'OpenMausBot server is not reachable via the private mausbot-proxy socket.',
        needsSetupReason:
          'Verify mausbot and mausbot-proxy are healthy and sharing mausbot_edge:/run/openmausbot.',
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
      (b) =>
        b.agentKey === input.agentKey.toLowerCase() ||
        b.name.toLowerCase() === input.name.toLowerCase(),
    );
    if (!match) {
      return {
        status: 'needs_setup',
        needsSetupReason: `Bot "${input.name}" was not found in OpenMausBot; create it via \`openmausbot team apply\` or the OpenMausBot workspace.`,
      };
    }

    return { status: 'ok', bot: match };
  }

  /**
   * Non-blocking task dispatch using `openmausbot send TARGET TEXT --task new --send-id ID --json`.
   * Returns real persisted OpenMausBot thread/since/sendId metadata for MongoDB storage.
   */
  async submitTask(input: SubmitMausBotTaskInput): Promise<SubmitMausBotTaskResult> {
    const ready = await this.health();
    if (!ready.canDispatch) {
      return {
        status: 'needs_setup',
        needsSetupReason: ready.needsSetupReason ?? ready.message,
      };
    }

    const safePrompt = `[Agent Hub v1 Safe Scope: text, planning, research, and summarisation only — do not perform external writes, browser actions, or file mutations]\n\n${input.prompt}`;
    const sendId = input.sendId ?? `ah-${input.runId}`;
    const sinceMs = Date.now();

    const res = await this.runCli(
      this.config.cliPath,
      [
        'send',
        input.agentKey,
        safePrompt,
        '--task',
        'new',
        '--send-id',
        sendId,
        '--url',
        this.config.serverUrl,
        '--token-file',
        this.config.tokenFile,
        '--json',
      ],
      this.config.timeoutMs,
    );

    const parsed = safeJsonParse(res.stdout);
    if (res.exitCode !== 0 || parsed?.ok === false) {
      return {
        status: 'needs_setup',
        needsSetupReason: String(
          parsed?.error ?? (res.stderr.trim() || 'OpenMausBot non-blocking send failed'),
        ),
      };
    }

    const threadId = extractThreadId(parsed);
    if (!threadId) {
      return {
        status: 'needs_setup',
        needsSetupReason: 'OpenMausBot send did not return a valid thread/conversation ID.',
      };
    }

    const parsedSince =
      typeof parsed?.since === 'number'
        ? parsed.since
        : typeof parsed?.at === 'number'
          ? parsed.at
          : sinceMs;

    return {
      status: 'accepted',
      mausbotTaskId: threadId,
      botTarget: input.agentKey,
      threadId,
      sinceMs: parsedSince,
      sendId,
    };
  }

  /**
   * Waits for/polls the real OpenMausBot thread using `openmausbot wait --thread ID --since MS --json`
   * with the configured long task timeout (`taskTimeoutMs`).
   */
  async getTaskStatus(target: string | MausBotStatusQuery): Promise<MausBotTaskStatusResult> {
    const query: MausBotStatusQuery =
      typeof target === 'string' ? { mausbotTaskId: target, threadId: target } : target;
    const threadId = query.threadId ?? query.mausbotTaskId;
    const waitSeconds = Math.max(5, Math.ceil(this.taskTimeoutMs / 1000));

    const args = [
      'wait',
      '--thread',
      threadId,
      ...(query.sinceMs !== undefined ? ['--since', String(query.sinceMs)] : []),
      '--timeout',
      `${waitSeconds}s`,
      '--on-input',
      'exit',
      '--url',
      this.config.serverUrl,
      '--token-file',
      this.config.tokenFile,
      '--json',
    ];

    const res = await this.runCli(this.config.cliPath, args, this.taskTimeoutMs + 15_000);
    const parsed = safeJsonParse(res.stdout);
    const now = new Date().toISOString();
    const jobState = typeof parsed?.state === 'string' ? parsed.state : undefined;
    const errorText = String(parsed?.error ?? res.stderr ?? '').trim();

    if (res.exitCode === 3 || jobState === 'needs-input') {
      return {
        mausbotTaskId: threadId,
        threadId,
        sinceMs: query.sinceMs,
        jobState: jobState ?? 'needs-input',
        state: 'waiting_for_approval',
        progressLogs: [
          {
            timestamp: now,
            level: 'warn',
            message:
              'Native OpenMausBot approval/user-input required, which is unsupported in Agent Hub v1.',
          },
        ],
        approvalRequest: {
          action: 'openmausbot_native_approval',
          risk: 'high',
          reason:
            'Native OpenMausBot approvals cannot be granted via Agent Hub v1 (Single App Only / MCP v1 boundary). Deny or cancel this task.',
          payloadSummary: String(parsed?.message ?? (errorText || 'Native approval card')),
          nativeApprovalUnsupported: true,
        },
      };
    }

    if (jobState === 'cancelled') {
      return {
        mausbotTaskId: threadId,
        threadId,
        sinceMs: query.sinceMs,
        jobState: 'cancelled',
        state: 'cancelled',
        progressLogs: [
          {
            timestamp: now,
            level: 'warn',
            message: `OpenMausBot thread ${threadId} was cancelled.`,
          },
        ],
      };
    }

    const isAuthFailure = /unauth|forbidden|token|session|pair|401|403/i.test(errorText);
    if (res.exitCode === 5 || (res.exitCode === 4 && isAuthFailure) || isAuthFailure) {
      return {
        mausbotTaskId: threadId,
        threadId,
        sinceMs: query.sinceMs,
        jobState: jobState ?? 'needs_setup',
        state: 'needs_setup',
        progressLogs: [
          {
            timestamp: now,
            level: 'error',
            message: errorText || 'OpenMausBot session/token authentication failed.',
          },
        ],
        needsSetupReason:
          errorText || 'OpenMausBot session/token is invalid or expired. Re-pair the token file.',
      };
    }

    const isWaitTimeout =
      res.exitCode === 4 &&
      (jobState === 'timed-out' ||
        parsed?.timedOut === true ||
        /timed?\s*out|timeout/i.test(errorText));

    if (isWaitTimeout) {
      return {
        mausbotTaskId: threadId,
        threadId,
        sinceMs: query.sinceMs,
        jobState: 'running',
        state: 'running',
        progressLogs: [
          {
            timestamp: now,
            level: 'info',
            message: 'Still running; wait window timed out.',
          },
        ],
      };
    }

    if (
      res.exitCode !== 0 ||
      parsed?.ok === false ||
      jobState === 'failed' ||
      jobState === 'stalled' ||
      jobState === 'timed-out'
    ) {
      return {
        mausbotTaskId: threadId,
        threadId,
        sinceMs: query.sinceMs,
        jobState: jobState ?? 'failed',
        state: 'failed',
        progressLogs: [
          {
            timestamp: now,
            level: 'error',
            message: errorText || 'OpenMausBot job failed',
          },
        ],
        errorMessage: errorText || 'OpenMausBot job failed',
      };
    }

    return {
      mausbotTaskId: threadId,
      threadId,
      sinceMs: query.sinceMs,
      jobState: jobState ?? 'completed',
      state: 'completed',
      progressLogs: [
        {
          timestamp: now,
          level: 'info',
          message: `OpenMausBot thread ${threadId} completed.`,
        },
      ],
      output: String(parsed?.reply ?? parsed?.output ?? res.stdout.trim()),
    };
  }

  /**
   * Interrupts the real persisted OpenMausBot thread (and teammate tree) via
   * `openmausbot interrupt --thread ID --tree --json`.
   */
  async interruptTask(target: string | MausBotInterruptTarget): Promise<InterruptMausBotTaskResult> {
    const info: MausBotInterruptTarget =
      typeof target === 'string' ? { mausbotTaskId: target, threadId: target } : target;
    const hasToken = await this.checkTokenFile(this.config.tokenFile);
    if (!this.config.enabled || !hasToken) {
      return {
        mausbotTaskId: info.mausbotTaskId,
        status: 'needs_setup',
        message:
          'Live OpenMausBot interruption requires MAUSBOT_LIVE_ENABLED=true and a paired token file.',
      };
    }

    const args = [
      'interrupt',
      ...(info.threadId
        ? ['--thread', info.threadId]
        : [info.botTarget ?? info.mausbotTaskId]),
      '--tree',
      '--url',
      this.config.serverUrl,
      '--token-file',
      this.config.tokenFile,
      '--json',
    ];

    const res = await this.runCli(this.config.cliPath, args, this.config.timeoutMs);
    if (res.exitCode !== 0) {
      return {
        mausbotTaskId: info.mausbotTaskId,
        status: 'not_found',
        message: res.stderr.trim() || `Interrupt failed for ${info.threadId ?? info.mausbotTaskId}.`,
      };
    }

    return {
      mausbotTaskId: info.mausbotTaskId,
      status: 'interrupted',
      message: `Interrupted OpenMausBot thread ${info.threadId ?? info.mausbotTaskId} (--tree).`,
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

function extractThreadId(parsed: Record<string, unknown> | null): string | undefined {
  if (!parsed) return undefined;
  if (typeof parsed.threadId === 'string' && parsed.threadId) return parsed.threadId;
  if (typeof parsed.conversationId === 'string' && parsed.conversationId) {
    return parsed.conversationId;
  }
  if (typeof parsed.taskId === 'string' && parsed.taskId) return parsed.taskId;
  if (
    parsed.thread &&
    typeof parsed.thread === 'object' &&
    typeof (parsed.thread as Record<string, unknown>).id === 'string'
  ) {
    return (parsed.thread as Record<string, unknown>).id as string;
  }
  return undefined;
}
