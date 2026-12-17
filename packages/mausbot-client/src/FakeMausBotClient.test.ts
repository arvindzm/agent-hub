import { describe, expect, it } from 'vitest';
import { FakeMausBotClient } from './FakeMausBotClient.js';
import { LiveMausBotClient } from './LiveMausBotClient.js';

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

describe('LiveMausBotClient', () => {
  it('returns engine_unavailable when feature flag is off', async () => {
    const client = new LiveMausBotClient({
      enabled: false,
      cliPath: 'openmausbot',
      timeoutMs: 1000,
    });

    const health = await client.health();
    expect(health.status).toBe('needs_setup');
    expect(health.readiness).toBe('engine_unavailable');
    expect(health.needsSetupReason).toBeTruthy();

    const submit = await client.submitTask({
      taskId: 't5',
      runId: 'r5',
      agentKey: 'manager',
      prompt: 'Test live',
    });
    expect(submit.status).toBe('needs_setup');
  });

  it('reports engine_unavailable when CLI and server are unreachable', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      timeoutMs: 1000,
      cliRunner: async () => {
        throw new Error('ENOENT');
      },
      probeLocalServerHealth: async () => false,
    });

    const health = await client.health();
    expect(health.readiness).toBe('engine_unavailable');
  });

  it('reports server_not_connected when server is running but CLI/account is not connected', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      timeoutMs: 1000,
      cliRunner: async (_bin, args) => {
        if (args[0] === '--version') return { stdout: '1.2.3', stderr: '' };
        return { stdout: 'Not logged in', stderr: '' };
      },
    });

    const health = await client.health();
    expect(health.readiness).toBe('server_not_connected');
  });

  it('reports provider_login_missing when neither Codex nor Claude is signed in', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      timeoutMs: 1000,
      cliRunner: async (bin, args) => {
        if (bin === 'openmausbot' && args[0] === '--version') {
          return { stdout: '1.2.3', stderr: '' };
        }
        if (bin === 'openmausbot' && args[0] === 'account') {
          return { stdout: 'Logged in as owner', stderr: '' };
        }
        throw new Error('not logged in');
      },
    });

    const health = await client.health();
    expect(health.readiness).toBe('provider_login_missing');
    expect(health.providers).toEqual({ codex: false, claude: false });
  });

  it('reports codex_connected when Codex is signed in without MCP bridge', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      timeoutMs: 1000,
      cliRunner: async (bin, args) => {
        if (bin === 'openmausbot' && args[0] === '--version') return { stdout: '1.2.3', stderr: '' };
        if (bin === 'openmausbot' && args[0] === 'account') return { stdout: 'ok', stderr: '' };
        if (bin === 'codex') return { stdout: 'Logged in', stderr: '' };
        throw new Error('not logged in');
      },
      probeMcpConnected: async () => false,
    });

    const health = await client.health();
    expect(health.readiness).toBe('codex_connected');
    expect(health.providers).toEqual({ codex: true, claude: false });
  });

  it('reports claude_connected when Claude is signed in without MCP bridge', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      timeoutMs: 1000,
      cliRunner: async (bin, args) => {
        if (bin === 'openmausbot' && args[0] === '--version') return { stdout: '1.2.3', stderr: '' };
        if (bin === 'openmausbot' && args[0] === 'account') return { stdout: 'ok', stderr: '' };
        if (bin === 'claude') return { stdout: 'Authenticated', stderr: '' };
        throw new Error('not logged in');
      },
      probeMcpConnected: async () => false,
    });

    const health = await client.health();
    expect(health.readiness).toBe('claude_connected');
    expect(health.providers).toEqual({ codex: false, claude: true });
  });

  it('reports ready when MCP control plane and provider sign-in are active', async () => {
    const client = new LiveMausBotClient({
      enabled: true,
      cliPath: 'openmausbot',
      timeoutMs: 1000,
      cliRunner: async (bin, args) => {
        if (bin === 'openmausbot' && args[0] === '--version') return { stdout: '1.2.3', stderr: '' };
        if (bin === 'openmausbot' && args[0] === 'account') return { stdout: 'ok', stderr: '' };
        return { stdout: 'Authenticated', stderr: '' };
      },
      probeMcpConnected: async () => true,
    });

    const health = await client.health();
    expect(health.status).toBe('healthy');
    expect(health.readiness).toBe('ready');
    expect(health.providers).toEqual({ codex: true, claude: true });
  });
});
