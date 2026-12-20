import { afterEach, describe, expect, it, vi } from 'vitest';
import { PixUncertainRecoveryScheduler } from './pix-uncertain-recovery.scheduler';

describe('PixUncertainRecoveryScheduler', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([undefined, 'false', 'TRUE'])('stays disabled for %s', async (enabled) => {
    const run = vi.fn();
    const scheduler = new PixUncertainRecoveryScheduler(
      { runPixUncertainRecoveryBatch: run } as never,
      {
        get: vi.fn((key: string) =>
          key === 'PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED' ? enabled : undefined,
        ),
      } as never,
    );

    scheduler.onModuleInit();
    await Promise.resolve();

    expect(run).not.toHaveBeenCalled();
    scheduler.onModuleDestroy();
  });

  it('runs only when explicitly enabled and does not overlap ticks', async () => {
    vi.useFakeTimers();
    let release: (() => void) | undefined;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const values: Record<string, string> = {
      PIX_UNCERTAIN_RECOVERY_WORKER_ENABLED: 'true',
      PIX_UNCERTAIN_RECOVERY_INTERVAL_MS: '30000',
      PIX_UNCERTAIN_RECOVERY_BATCH_SIZE: '7',
    };
    const scheduler = new PixUncertainRecoveryScheduler(
      { runPixUncertainRecoveryBatch: run } as never,
      { get: vi.fn((key: string) => values[key]) } as never,
    );

    scheduler.onModuleInit();
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.any(String), 7);

    await vi.advanceTimersByTimeAsync(90_000);
    expect(run).toHaveBeenCalledTimes(1);

    release?.();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledTimes(2);

    scheduler.onModuleDestroy();
  });
});
