import { Body, Controller, Delete, Headers, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { sendOutcome } from '../../platform/http/http-outcome.js';
import { parseIdempotencyKey, requireUuid, UserId } from '../../platform/http/request-input.js';
import { eventNotFound } from '../events/events.service.js';
import { holdNotFound, HoldsService } from './holds.service.js';

@Controller()
export class HoldsController {
  constructor(private readonly holds: HoldsService) {}

  @Post('events/:eventId/holds')
  async createHold(
    @UserId() userId: string,
    @Param('eventId') eventId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const outcome = await this.holds.createHold({
      userId,
      eventId: requireUuid(eventId, eventNotFound),
      idempotencyKey: parseIdempotencyKey(key),
      body,
    });
    sendOutcome(response, outcome);
  }

  @Post('holds/:holdId/confirm')
  async confirmHold(
    @UserId() userId: string,
    @Param('holdId') holdId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const outcome = await this.holds.confirmHold({
      userId,
      holdId: requireUuid(holdId, holdNotFound),
      idempotencyKey: parseIdempotencyKey(key),
      body,
    });
    sendOutcome(response, outcome);
  }

  @Delete('holds/:holdId')
  @HttpCode(204)
  cancelHold(@UserId() userId: string, @Param('holdId') holdId: string): Promise<void> {
    return this.holds.cancelHold({ userId, holdId: requireUuid(holdId, holdNotFound) });
  }
}
