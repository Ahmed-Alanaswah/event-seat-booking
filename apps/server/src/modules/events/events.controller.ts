import { Controller, Get, Param } from '@nestjs/common';
import type { EventResponse, SeatResponse } from '@seat-booking/contracts';
import { requireUuid, UserId } from '../../platform/http/request-input.js';
import { eventNotFound, EventsService } from './events.service.js';

@Controller('events/:eventId')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get()
  getEvent(@UserId() _userId: string, @Param('eventId') eventId: string): Promise<EventResponse> {
    return this.events.getEvent(requireUuid(eventId, eventNotFound));
  }

  @Get('seats')
  getSeats(@UserId() userId: string, @Param('eventId') eventId: string): Promise<SeatResponse[]> {
    return this.events.getSeats(requireUuid(eventId, eventNotFound), userId);
  }
}
