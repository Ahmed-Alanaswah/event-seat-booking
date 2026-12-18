/** A seat id such as B-4-7. Always left to right, also inside Arabic text. */
export function SeatId({ id }: { id: string }) {
  return (
    <bdi dir="ltr" className="font-medium tabular-nums">
      {id}
    </bdi>
  );
}

/** Seat ids as removable or plain chips. */
export function SeatChips({
  seatIds,
  tone = 'neutral',
}: {
  seatIds: readonly string[];
  tone?: 'neutral' | 'mine' | 'primary';
}) {
  const tones = {
    neutral: 'border-line bg-canvas',
    mine: 'border-mine-line/40 bg-mine/15',
    primary: 'border-primary/30 bg-primary/10',
  };
  return (
    <ul className="flex flex-wrap gap-1.5">
      {seatIds.map((id) => (
        <li key={id} className={`rounded-full border px-2.5 py-0.5 text-sm ${tones[tone]}`}>
          <SeatId id={id} />
        </li>
      ))}
    </ul>
  );
}

/** Unicode left-to-right isolate and its terminator: the id keeps its order inside Arabic text. */
const LRI = '\u2066';
const PDI = '\u2069';

/** Left-to-right text such as a seat id or time zone, for use inside a translated sentence. */
export const isolateLtr = (text: string) => LRI + text + PDI;

/** Seat ids as a list for a translated sentence, each kept left to right. */
export const isolateSeatIds = (ids: readonly string[], locale: string) =>
  new Intl.ListFormat(locale, { type: 'conjunction', style: 'long' }).format(ids.map(isolateLtr));
