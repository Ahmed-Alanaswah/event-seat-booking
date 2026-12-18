import 'reflect-metadata';
import { EventEmitter } from 'node:events';
import type { ArgumentsHost } from '@nestjs/common';
import { Pool, type PoolConfig } from 'pg';
import { describe, expect, it } from 'vitest';
import { isConnectionTimeout } from '../../apps/server/src/platform/database/database.js';
import { ApiErrorFilter } from '../../apps/server/src/platform/http/api-error.filter.js';

/**
 * Just enough of pg's Client for pg-pool to hand it out. `opens` decides whether connecting
 * succeeds at once or hangs until pg-pool gives up and ends the client.
 */
function fakeClient(opens: boolean): PoolConfig['Client'] {
  // pg-pool calls only the methods below.
  return class FakeClient extends EventEmitter {
    private pending: ((error?: Error) => void) | undefined;
    connect(callback: (error?: Error) => void) {
      if (opens) callback();
      else this.pending = callback;
    }
    isConnected() {
      return opens;
    }
    end(callback?: () => void) {
      this.pending?.(new Error('Connection terminated'));
      callback?.();
    }
  } as unknown as PoolConfig['Client'];
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

describe('pool connection timeouts', () => {
  it('recognises a checkout that found every connection busy', async () => {
    const pool = new Pool({ Client: fakeClient(true), max: 1, connectionTimeoutMillis: 50 });
    await pool.connect();
    const error = await rejectionOf(pool.connect());
    expect((error as Error).message).toBe('timeout exceeded when trying to connect');
    expect(isConnectionTimeout(error)).toBe(true);
  });

  it('recognises a new connection that did not open in time', async () => {
    const pool = new Pool({ Client: fakeClient(false), max: 1, connectionTimeoutMillis: 50 });
    const error = await rejectionOf(pool.connect());
    expect((error as Error).message).toBe('Connection terminated due to connection timeout');
    expect(isConnectionTimeout(error)).toBe(true);
  });

  it('does not mistake other errors for a timeout', () => {
    expect(isConnectionTimeout(new Error('relation "seats" does not exist'))).toBe(false);
    expect(isConnectionTimeout('timeout exceeded when trying to connect')).toBe(false);
  });
});

describe('API answer to a connection timeout', () => {
  function answerTo(exception: unknown) {
    const sent: { status?: number; headers?: Record<string, string>; body?: unknown } = {};
    const response = {
      locals: {},
      status(status: number) {
        sent.status = status;
        return this;
      },
      set(headers: Record<string, string>) {
        sent.headers = headers;
        return this;
      },
      json(body: unknown) {
        sent.body = body;
        return this;
      },
    };
    const host = { switchToHttp: () => ({ getResponse: () => response }) } as ArgumentsHost;
    const filter = new ApiErrorFilter();
    // The filter logs the timeout; keep the test output quiet.
    Object.assign(filter, { logger: { warn() {}, error() {} } });
    filter.catch(exception, host);
    return sent;
  }

  it('is a retryable 503, not a 500', () => {
    expect(answerTo(new Error('timeout exceeded when trying to connect'))).toEqual({
      status: 503,
      headers: { 'Retry-After': '2' },
      body: { error: { code: 'SERVICE_UNAVAILABLE', message: expect.any(String) as unknown } },
    });
  });

  it('still answers 500 for an unexpected error', () => {
    expect(answerTo(new Error('boom')).status).toBe(500);
  });
});
