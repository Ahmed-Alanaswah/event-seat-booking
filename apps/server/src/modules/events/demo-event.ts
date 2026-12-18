import { DEMO_EVENT_ID } from '@seat-booking/contracts';
import type { NewEvent } from './create-event.js';

/** The event the assignment asks for. */
export const DEMO_EVENT: NewEvent = {
  id: DEMO_EVENT_ID,
  name: 'Summer Concert',
  startsAtLocal: '2027-06-20 20:00',
  timezone: 'Asia/Amman',
};
