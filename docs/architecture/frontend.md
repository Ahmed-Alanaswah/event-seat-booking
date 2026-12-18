# The web page

One Next.js page (`apps/web`) in English and Arabic. The server renders the frame (language,
direction, theme, headings); everything about seats and the user runs in the browser against the
API at `NEXT_PUBLIC_API_URL` (default `http://localhost:8080`). It uses only the API and
`@seat-booking/contracts`; a lint rule refuses imports from the server.

## Structure

| Folder | Contents |
|--------|----------|
| `src/lib` | API client, idempotency keys, server clock and ticker, query keys |
| `src/features/identity` | The name in localStorage, the welcome form and the switch dialog |
| `src/features/session` | Who is booking which event, and the three queries |
| `src/features/event` | Event header and time formatting |
| `src/features/seat-map` | Seat grid, keyboard navigation, selection rules |
| `src/features/booking` | The page workspace, writes, hold card, countdown, history |
| `src/features/waitlist` | Waitlist entries and the join form |
| `src/features/feedback` | Error codes to messages, notices, Retry-After countdown |
| `messages/` | `en.json` and `ar.json`; a test checks they have the same keys |

`?event=<uuid>` opens another event, for test data; the seeded event is the default.

## Server state

TanStack Query holds all server state. Three queries:

| Query | Key | Refresh |
|-------|-----|---------|
| Event | `["event", eventId]` | Once, kept 5 minutes |
| Seats | `["user", userId, "seats", eventId]` | Every second while the tab is visible |
| Me | `["user", userId, "me", eventId]` | Every second while the tab is visible |

Seats and `/me` depend on who asks (`mine`), so their keys start with the user. Switching names
removes every `["user", …]` entry, and the workspace is keyed by the name, so selection, notices
and pending requests of one user never reach the next.

**Live updates by polling.** One `GET /seats` and one `GET /me` per second per open tab. A change
shows within about a second (measured: 0.24 to 0.74 s after another user's hold), within the
brief's 2 seconds. Polling needs nothing new on the server and works through nginx and both API
instances unchanged. Its cost grows with viewers, not with changes; server-sent events from one
publisher would replace it at scale (see DESIGN.md). Hidden tabs stop polling and refetch on focus.

## Writes

All writes go through `useBookingMutations`, in one mutation scope, so they run one at a time.
The click handler also refuses a second write while one is in flight, before any request leaves,
so a double click sends one request.

**Stale answers.** On success, polls still in flight are cancelled first, the cache is updated
from the answer, and then both queries are fetched again. A poll sent before the write can
therefore never land after it and show the old state.

**Idempotency keys** (`lib/idempotency.ts`). One key per intent: "hold these seats" (same seats
in any order) or "confirm this hold". A hold or confirm that fails with a network error is retried
twice by itself with the same key; pressing the button again for the same intent also reuses it.
The key is kept while the outcome is unknown or was not stored by the server (network error, 429,
5xx) and retired after any stored answer (2xx, 4xx), because the server would replay a stored 409
for 24 hours. Checked in the browser: with the first confirm's answer dropped, the retry carried
the same key, the server replayed 200, and one booking exists.

## Hold, countdown and outcomes

`/me` returns `serverTime`. The client keeps the offset from its own clock, taken from the
fastest recent round trip, so the countdown follows the database clock that sets deadlines.

The countdown is a leaf: it subscribes to a shared 250 ms ticker, and nothing above it does. The
seat map is memoized per seat with stable callbacks. Checked: no DOM change in the seat map during
3 seconds of ticking.

What happened to a hold is read from the data, not from which button was pressed, so it is the
same for this tab, another tab, or a worker: new hold (or waitlist offer), seats now in the
bookings (confirmed), gone at or after its deadline (expired), gone earlier (cancelled). The
first snapshot after loading only sets the baseline.

Selected seats that someone else takes are removed from the selection with a notice. On 409
`SEAT_UNAVAILABLE` the named seats are marked and removed, and the rest stay selected.

## Accessibility and languages

- Each section is an ARIA grid with one tab stop. Arrow keys move between seats (mirrored in
  Arabic), Home and End go to the ends of a row, Ctrl+Home and Ctrl+End to the corners, Page Up
  and Page Down to the first and last row. Each seat is a button named "B-4-7, Available".
- Seat states differ by shape as well as color: outline, check, hatching, cross, dot.
- Notices are in a polite live region; errors use `role="alert"`. Countdowns are not announced
  every second: once, when one minute is left.
- Arabic sets `dir="rtl"` on the page. Seat ids and the time zone stay left to right (`<bdi
  dir="ltr">`, or Unicode isolates inside sentences). The seat map mirrors with the page: seat 1
  and section A start on the right. Arabic plural forms are used throughout.
- Animations are short and only mark a change; `prefers-reduced-motion` turns them off.
