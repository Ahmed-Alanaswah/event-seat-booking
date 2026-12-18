import type { Response } from 'express';

/**
 * A response as exact text, so that a stored response can be replayed byte for byte.
 */
export interface HttpOutcome {
  status: number;
  body: string;
}

export const jsonOutcome = (status: number, body: unknown): HttpOutcome => ({
  status,
  body: JSON.stringify(body),
});

export function sendOutcome(response: Response, outcome: HttpOutcome): void {
  response.status(outcome.status).type('application/json').send(outcome.body);
}
