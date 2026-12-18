import { Controller, Get, Query } from '@nestjs/common';
import { DEMO_EVENT_ID, type MeResponse } from '@seat-booking/contracts';
import { requireUuid, UserId } from '../../platform/http/request-input.js';
import { eventNotFound } from '../events/events.service.js';
import { ProfileService } from './profile.service.js';

@Controller('me')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  /** The assignment has one event, so it is the default. `?eventId=` selects another. */
  @Get()
  getProfile(@UserId() userId: string, @Query('eventId') eventId?: string): Promise<MeResponse> {
    return this.profile.getProfile(requireUuid(eventId ?? DEMO_EVENT_ID, eventNotFound), userId);
  }
}
