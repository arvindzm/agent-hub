import { describe, expect, it } from 'vitest';
import { FakeMausBotClient } from './FakeMausBotClient.js';
import { LiveMausBotClient } from './LiveMausBotClient.js';
import { createMausBotClient } from './factory.js';

describe('FakeMausBotClient', () => {
  it('simulates streamed progress and completion', async () => {
    const client = new FakeMausBotClient();
    const health = await client.health();
    expect(health.status).toBe('healthy');

    const submitted = await client.submitTask({
      taskId: 't1',
      runId: 'r1',
      agentKey: 'research',
      prompt: 'Summarize local architecture',
      simulateOutcome: 'success',
    });
    expect(submitted.status).toBe('accepted');
    const id = submitted.mausbotTaskId!;

    const s1 = await client.getTaskStatus(id);
    expect(s1.state).toBe('running');
    expect(s1.progressLogs.length).toBeGreaterThanOrEqual(2);

    const s2 = await client.getTaskStatus(id);
    expect(s2.state).toBe('running');

    const s3 = await client.getTaskStatus(id);
    expect(s3.state).toBe('completed');
    expect(s3.output).toContain('Completed task');
  });

  it('simulates failure outcome', async () => {
    const client = new FakeMausBotClient();
    const submitted = await client.submitTask({
      taskId: 't2',
      runId: 'r2',
      agentKey: 'research',
      prompt: 'Trigger [fail]',
    });
    const id = submitted.mausbotTaskId!;
    await client.getTaskStatus(id);
    const s2 = await client.getTaskStatus(id);
    expect(s2.state).toBe('failed');
    expect(s2.errorMessage).toBeTruthy();
  });

  it('simulates approval_required and idempotent resume', async () => {
    const client = new FakeMausBotClient();
    const submitted = await client.submitTask({
      taskId: 't3',
      runId: 'r3',
      agentKey: 'email',
      prompt: 'Send email to team',
    });
    const id = submitted.mausbotTaskId!;
    await client.getTaskStatus(id);
    const waiting = await client.getTaskStatus(id);
    expect(waiting.state).toBe('waiting_for_approval');
    expect(waiting.approvalRequest?.action).toBe('send_email');

    const resumed = await client.resumeAfterApproval({
      mausbotTaskId: id,
      idempotencyKey: 'idem-1',
      approved: true,
    });
    expect(resumed.state).toBe('completed');

    const replayed = await client.resumeAfterApproval({
      mausbotTaskId: id,
      idempotencyKey: 'idem-1',
      approved: true,
    });
    expect(replayed.progressLogs.some((l) => l.message.includes('Idempotent replay'))).toBe(true);
  });

  it('simulates interruption / cancellation', async () => {
    const client = new FakeMausBotClient();
    const submitted = await client.submitTask({
      taskId: 't4',
      runId: 'r4',
      agentKey: 'manager',
      prompt: 'Long running job',
    });
    const id = submitted.mausbotTaskId!;
    await client.getTaskStatus(id);
    const interrupted = await client.interruptTask(id);
    expect(interrupted.status).toBe('interrupted');

    const status = await client.getTaskStatus(id);
    expect(status.state).toBe('cancelled');
  });
});

describe('LiveMausBotClient (Option 1 CLI control)', () => {
  it('defaults factory to fake mode when fake/disabled', () => {
    const client = createMausBotClient({ mode: 'fake', liveEnabled: false });
    expect(client.mode).toBe('fake');
  });

  it('returns engine_unavailable when feature flag is off', async () => {
    const client = new LiveMausBotClient({
      enabled: false,
      cliPath: 'openmausbot',
      serverUrl: 'http://proxy:8799',
      tokenFile: '/run/secrets/openmausbot_token',
      timeoutMs: 1000,
    });

    const health = await client.health();
    expect(health.status).toBe('needs_setup');
    expect(health.readiness).toBe('engine_unavailable');
    expect(health.canDispatch).toBe(false);
    expect(health.needsSetupReason).toBeTruthy();

    const submit = await client.submitTask({
      taskId: 't5',
      runId: 'r5',
      agentKey: 'manager',
      prompt: 'Test live',
    });
    expect(submit.status).toBe('needs_setup');
  });

  it('reports server_not_connected when server is reachable but token file is missing', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      serverUrl: 'http://proxy:8799',
      tokenFile: '/run/secrets/openmausbot_token',
      timeoutMs: 1000,
      cliRunner: async () => ({ stdout: '0.1.209', stderr: '', exitCode: 0 }),
      probeServerHealth: async () => true,
      hasTokenFile: async () => false,
    });

    const health = await client.health();
    expect(health.readiness).toBe('server_not_connected');
    expect(health.canDispatch).toBe(false);
    expect(health.needsSetupReason).toContain('openmausbot pair');
  });

  it('reports provider_login_missing when paired session is ready but no provider engine is connected', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      serverUrl: 'http://proxy:8799',
      tokenFile: '/run/secrets/openmausbot_token',
      timeoutMs: 1000,
      probeServerHealth: async () => true,
      hasTokenFile: async () => true,
      cliRunner: async (_bin, args) => {
        if (args[0] === '--version') return { stdout: '0.1.209', stderr: '', exitCode: 0 };
        if (args[0] === 'doctor') return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 };
        if (args[0] === 'models') return { stdout: JSON.stringify({ models: [] }), stderr: '', exitCode: 0 };
        return { stdout: '', stderr: '', exitCode: 1 };
      },
    });

    const health = await client.health();
    expect(health.readiness).toBe('provider_login_missing');
    expect(health.canDispatch).toBe(false);
    expect(health.providers).toEqual({ codex: false, claude: false });
  });

  it('reports codex_connected when Codex is available', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      serverUrl: 'http://proxy:8799',
      tokenFile: '/run/secrets/openmausbot_token',
      timeoutMs: 1000,
      probeServerHealth: async () => true,
      hasTokenFile: async () => true,
      cliRunner: async (_bin, args) => {
        if (args[0] === '--version') return { stdout: '0.1.209', stderr: '', exitCode: 0 };
        if (args[0] === 'doctor') return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 };
        if (args[0] === 'models') {
          return { stdout: JSON.stringify({ models: ['codex/gpt-5'] }), stderr: '', exitCode: 0 };
        }
        return { stdout: '', stderr: '', exitCode: 1 };
      },
    });

    const health = await client.health();
    expect(health.readiness).toBe('codex_connected');
    expect(health.canDispatch).toBe(true);
    expect(health.providers).toEqual({ codex: true, claude: false });
  });

  it('reports claude_connected when Claude is available', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      serverUrl: 'http://proxy:8799',
      tokenFile: '/run/secrets/openmausbot_token',
      timeoutMs: 1000,
      probeServerHealth: async () => true,
      hasTokenFile: async () => true,
      cliRunner: async (_bin, args) => {
        if (args[0] === '--version') return { stdout: '0.1.209', stderr: '', exitCode: 0 };
        if (args[0] === 'doctor') return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 };
        if (args[0] === 'models') {
          return { stdout: JSON.stringify({ models: ['claude/sonnet'] }), stderr: '', exitCode: 0 };
        }
        return { stdout: '', stderr: '', exitCode: 1 };
      },
    });

    const health = await client.health();
    expect(health.readiness).toBe('claude_connected');
    expect(health.canDispatch).toBe(true);
    expect(health.providers).toEqual({ codex: false, claude: true });
  });

  it('dispatches via non-blocking send, waits with thread/since and long timeout, and interrupts via thread --tree', async () => {
    const calls: Array<{ args: string[]; timeoutMs: number }> = [];
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      serverUrl: 'http://mausbot-proxy:8799',
      tokenFile: '/run/secrets/openmausbot_token',
      timeoutMs: 10_000,
      taskTimeoutMs: 300_000,
      probeServerHealth: async () => true,
      hasTokenFile: async () => true,
      cliRunner: async (_bin, args, timeoutMs) => {
        calls.push({ args, timeoutMs });
        if (args[0] === '--version') return { stdout: '0.1.209', stderr: '', exitCode: 0 };
        if (args[0] === 'doctor') return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 };
        if (args[0] === 'models') {
          return { stdout: JSON.stringify({ models: ['codex/gpt-5', 'claude/sonnet'] }), stderr: '', exitCode: 0 };
        }
        if (args[0] === 'send') {
          return {
            stdout: JSON.stringify({ ok: true, threadId: 'thr-real-99', since: 1734400000000 }),
            stderr: '',
            exitCode: 0,
          };
        }
        if (args[0] === 'wait') {
          return { stdout: JSON.stringify({ state: 'needs-input', message: 'Approve browser?' }), stderr: '', exitCode: 3 };
        }
        if (args[0] === 'interrupt') {
          return { stdout: JSON.stringify({ ok: true }), stderr: '', exitCode: 0 };
        }
        return { stdout: '', stderr: '', exitCode: 0 };
      },
    });

    const health = await client.health();
    expect(health.readiness).toBe('ready');
    expect(health.canDispatch).toBe(true);

    const submitted = await client.submitTask({
      taskId: 't6',
      runId: 'r6',
      agentKey: 'manager',
      prompt: 'Research docs',
      sendId: 'ah-r6',
    });
    expect(submitted.status).toBe('accepted');
    expect(submitted.threadId).toBe('thr-real-99');
    expect(submitted.sinceMs).toBe(1734400000000);
    expect(submitted.botTarget).toBe('manager');
    expect(submitted.sendId).toBe('ah-r6');

    const sendCall = calls.find((c) => c.args[0] === 'send');
    expect(sendCall?.args).toContain('--task');
    expect(sendCall?.args).toContain('new');
    expect(sendCall?.args).toContain('--send-id');
    expect(sendCall?.args).toContain('ah-r6');

    const status = await client.getTaskStatus({
      mausbotTaskId: submitted.mausbotTaskId!,
      threadId: submitted.threadId,
      sinceMs: submitted.sinceMs,
    });
    expect(status.state).toBe('waiting_for_approval');
    expect(status.approvalRequest?.nativeApprovalUnsupported).toBe(true);

    const waitCall = calls.find((c) => c.args[0] === 'wait');
    expect(waitCall?.timeoutMs).toBe(315_000);
    expect(waitCall?.args).toContain('--timeout');
    expect(waitCall?.args).toContain('300s');
    expect(waitCall?.args).toContain('--thread');
    expect(waitCall?.args).toContain('thr-real-99');
    expect(waitCall?.args).toContain('--since');
    expect(waitCall?.args).toContain('1734400000000');

    const interrupted = await client.interruptTask({
      mausbotTaskId: submitted.mausbotTaskId!,
      threadId: submitted.threadId,
      botTarget: submitted.botTarget,
    });
    expect(interrupted.status).toBe('interrupted');
    const intCall = calls.find((c) => c.args[0] === 'interrupt');
    expect(intCall?.args).toContain('--thread');
    expect(intCall?.args).toContain('thr-real-99');
    expect(intCall?.args).toContain('--tree');
    expect(JSON.stringify(calls)).not.toContain('omb_sess_');
  });

  it('treats wait exit 4 timeout as running, exit 4 auth failure as needs_setup, and supports eventual completion', async () => {
    let waitAttempt = 0;
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      serverUrl: 'http://mausbot-proxy:8799',
      tokenFile: '/run/secrets/openmausbot_token',
      timeoutMs: 10_000,
      taskTimeoutMs: 300_000,
      probeServerHealth: async () => true,
      hasTokenFile: async () => true,
      cliRunner: async (_bin, args) => {
        if (args[0] === 'wait') {
          waitAttempt += 1;
          if (waitAttempt === 1) {
            return {
              stdout: JSON.stringify({ state: 'timed-out', error: 'Wait window timed out' }),
              stderr: '',
              exitCode: 4,
            };
          }
          if (waitAttempt === 2) {
            return {
              stdout: JSON.stringify({ ok: false, error: 'Unauthorized: session token expired' }),
              stderr: '',
              exitCode: 4,
            };
          }
          return {
            stdout: JSON.stringify({ ok: true, state: 'completed', reply: 'All done' }),
            stderr: '',
            exitCode: 0,
          };
        }
        return { stdout: '', stderr: '', exitCode: 0 };
      },
    });

    // 1. wait exit 4 timeout => remains running
    const r1 = await client.getTaskStatus({
      mausbotTaskId: 'thr-1',
      threadId: 'thr-1',
      sinceMs: 1734400000000,
    });
    expect(r1.state).toBe('running');
    expect(r1.jobState).toBe('running');
    expect(r1.threadId).toBe('thr-1');
    expect(r1.sinceMs).toBe(1734400000000);
    expect(r1.progressLogs[0]?.message).toContain('Still running; wait window timed out.');

    // 2. wait exit 4 auth failure => needs_setup safely
    const r2 = await client.getTaskStatus({
      mausbotTaskId: 'thr-1',
      threadId: 'thr-1',
      sinceMs: 1734400000000,
    });
    expect(r2.state).toBe('needs_setup');
    expect(r2.needsSetupReason).toContain('Unauthorized');

    // 3. eventual completed response after prior timeout
    const r3 = await client.getTaskStatus({
      mausbotTaskId: 'thr-1',
      threadId: 'thr-1',
      sinceMs: 1734400000000,
    });
    expect(r3.state).toBe('completed');
    expect(r3.output).toBe('All done');
  });
});
