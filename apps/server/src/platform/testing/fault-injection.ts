import { Logger } from '@nestjs/common';

/** Where a worker can be stopped on purpose, so that tests can kill it there. */
export const FAULT_POINTS = [
  'expiry-after-first-write',
  'allocation-before-first-write',
  'allocation-after-first-write',
  'allocation-after-commit',
] as const;
export type FaultPoint = (typeof FAULT_POINTS)[number];

/**
 * Test-only crash points for the worker. With no point configured, which is always the case in
 * the API and in the normal workers, `reach` returns at once and does nothing.
 *
 * At the configured point the worker logs and then waits forever, with any open transaction still
 * open, until the test kills the process. Waiting rather than exiting lets the test look at the
 * database while the worker is stuck, and choose the moment and signal of the crash.
 */
export class FaultInjector {
  private readonly logger = new Logger(FaultInjector.name);

  constructor(readonly point: FaultPoint | undefined) {}

  async reach(point: FaultPoint): Promise<void> {
    if (point !== this.point) return;
    this.logger.warn({ event: 'fault_point_reached', point, message: 'Waiting to be killed' });
    await new Promise<never>(() => {
      // Never settles.
    });
  }
}
