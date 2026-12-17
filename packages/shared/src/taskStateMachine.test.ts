import { describe, expect, it } from 'vitest';
import {
  assertTaskTransition,
  canTransitionTask,
  isTerminalTaskStatus,
} from './taskStateMachine.js';
import { redactSensitive } from './redact.js';

describe('taskStateMachine', () => {
  it('allows valid forward transitions', () => {
    expect(canTransitionTask('draft', 'queued')).toBe(true);
    expect(canTransitionTask('queued', 'running')).toBe(true);
    expect(canTransitionTask('running', 'waiting_for_approval')).toBe(true);
    expect(canTransitionTask('waiting_for_approval', 'running')).toBe(true);
    expect(canTransitionTask('running', 'completed')).toBe(true);
  });

  it('rejects invalid transitions and terminal exits', () => {
    expect(canTransitionTask('draft', 'completed')).toBe(false);
    expect(canTransitionTask('completed', 'running')).toBe(false);
    expect(canTransitionTask('cancelled', 'queued')).toBe(false);
    expect(() => assertTaskTransition('completed', 'queued')).toThrow();
    expect(isTerminalTaskStatus('completed')).toBe(true);
    expect(isTerminalTaskStatus('running')).toBe(false);
  });
});

describe('redactSensitive', () => {
  it('redacts sensitive keys and bearer tokens', () => {
    const output = redactSensitive({
      email: 'owner@example.com',
      password: 'super-secret-password',
      apiKey: 'sk-12345',
      nested: {
        header: 'Bearer abc.def.ghi',
        sessionToken: 'tok-999',
      },
    });

    expect(output.email).toBe('owner@example.com');
    expect(output.password).toBe('[REDACTED]');
    expect(output.apiKey).toBe('[REDACTED]');
    expect(output.nested.sessionToken).toBe('[REDACTED]');
    expect(output.nested.header).toBe('Bearer [REDACTED]');
  });
});
