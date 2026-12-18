import { Body, Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import type { WaitlistEntryResponse } from '@seat-booking/contracts';
import { requireUuid, UserId } from '../../platform/http/request-input.js';
import { eventNotFound } from '../events/events.service.js';
import { entryNotFound, WaitlistService } from './waitlist.service.js';

@Controller()
export class WaitlistController {
  constructor(private readonly waitlist: WaitlistService) {}

  @Post('events/:eventId/waitlist')
  @HttpCode(201)
  join(
    @UserId() userId: string,
    @Param('eventId') eventId: string,
    @Body() body: unknown,
  ): Promise<WaitlistEntryResponse> {
    return this.waitlist.join({ eventId: requireUuid(eventId, eventNotFound), userId, body });
  }

  @Delete('waitlist/:entryId')
  @HttpCode(204)
  leave(@UserId() userId: string, @Param('entryId') entryId: string): Promise<void> {
    return this.waitlist.leave({ entryId: requireUuid(entryId, entryNotFound), userId });
  }
}
