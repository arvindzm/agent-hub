import { describe, expect, it } from 'vitest';
import { isLeaseCurrentlyValid, toAgentModeDTO } from './agentModeService.js';

describe('Agent Mode lease enforcement', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');

  it('rejects when state is null or disabled', () => {
    expect(isLeaseCurrentlyValid(null, false, now)).toBe(false);
    expect(
      isLeaseCurrentlyValid(
        { enabled: false, leaseExpiresAt: new Date(now.getTime() + 60_000) },
        false,
        now,
      ),
    ).toBe(false);
  });

  it('rejects when lease has expired and keepAgentsActiveOnClose is false', () => {
    const expired = new Date(now.getTime() - 1000);
    expect(isLeaseCurrentlyValid({ enabled: true, leaseExpiresAt: expired }, false, now)).toBe(
      false,
    );
  });

  it('allows when enabled and lease is still in the future', () => {
    const future = new Date(now.getTime() + 30_000);
    expect(isLeaseCurrentlyValid({ enabled: true, leaseExpiresAt: future }, false, now)).toBe(
      true,
    );
  });

  it('allows when enabled and keepAgentsActiveOnClose is true even if heartbeat lease expired', () => {
    const expired = new Date(now.getTime() - 60_000);
    expect(isLeaseCurrentlyValid({ enabled: true, leaseExpiresAt: expired }, true, now)).toBe(
      true,
    );
  });

  it('formats DTO accurately', () => {
    const future = new Date(now.getTime() + 45_000);
    const dto = toAgentModeDTO(
      { enabled: true, leaseExpiresAt: future, lastHeartbeatAt: now },
      false,
      now,
    );
    expect(dto.enabled).toBe(true);
    expect(dto.leaseActive).toBe(true);
    expect(dto.leaseExpiresAt).toBe(future.toISOString());
    expect(dto.keepAgentsActiveOnClose).toBe(false);
  });
});
