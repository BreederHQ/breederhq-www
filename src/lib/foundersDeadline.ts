/**
 * When the Founders' Program application closes.
 *
 * Two instants, on purpose:
 *
 *  - The page switches at midnight on January 1, 2027 in the VISITOR'S local
 *    time (the same instant the site header countdown reaches zero), so every
 *    visitor sees the program close at their own midnight.
 *  - The server stops accepting applications at 12:00 UTC on January 1, 2027,
 *    which is midnight at UTC-12, the last time zone on earth to reach
 *    January 1. That covers Hawaii (UTC-10) and American Samoa (UTC-11), so no
 *    visitor is refused before their own midnight, and a page that is still
 *    open past its own deadline never loses an application made inside that
 *    window.
 *
 * Known limitation: the cutoff is applied by source and time alone. The site
 * holds no state, and the platform API has no lookup-only mode, so the endpoint
 * cannot tell a replayed submission key from a new application. A retry of an
 * application accepted just before the cutoff, arriving after it, is refused
 * with the closed message even though the application stays on file (the API
 * upserts on the key and the confirmation email already went out). No visitor
 * with a correct clock reaches this: the key lives in memory for one page load,
 * the only retry is pressing submit again on the same open page, and that form
 * is hidden at the visitor's local midnight, at least an hour before 12:00Z for
 * every inhabited zone. Only a UTC-12 browser, a device clock hours slow or a
 * direct API caller could hit it. A fix belongs in the API (apply the deadline
 * only to keys it has not seen); a grace window here would only move the
 * straddle to a later instant.
 *
 * Every function takes the clock as an argument so nothing here depends on the
 * real date.
 */

/** The local calendar moment the page closes: January 1, 2027, 00:00. */
export const FOUNDERS_CLOSE_LOCAL = { year: 2027, monthIndex: 0, day: 1 } as const;

/** The instant the server stops accepting applications: 2027-01-01T12:00:00Z. */
export const FOUNDERS_SERVER_CUTOFF_MS = Date.UTC(2027, 0, 1, 12, 0, 0);

/** The source value of a Founders' Program application. */
export const FOUNDERS_APPLICATION_SOURCE = 'launch_waitlist';

/** The error code the endpoint returns once applications are closed. */
export const FOUNDERS_CLOSED_CODE = 'founders_program_closed';

export const FOUNDERS_CLOSED_MESSAGE =
  "The Founders' Program is now closed. Launch pricing is coming soon.";

type Clock = Date | number;

const ms = (now: Clock): number => (typeof now === 'number' ? now : now.getTime());

/**
 * The closing instant in the runtime's own local time zone. In a browser that
 * is the visitor's; during the build it is the build machine's.
 */
export function foundersLocalDeadlineMs(): number {
  const { year, monthIndex, day } = FOUNDERS_CLOSE_LOCAL;
  return new Date(year, monthIndex, day, 0, 0, 0).getTime();
}

/** Has the visitor's own midnight passed? Decides what the page shows in a browser. */
export function isFoundersClosedLocally(now: Clock, deadlineMs: number = foundersLocalDeadlineMs()): boolean {
  return ms(now) >= deadlineMs;
}

/**
 * Has the server cutoff passed? Decides what the build renders and whether the
 * endpoint refuses. After this instant every US visitor is past their midnight,
 * so a page rendered closed is never early for them.
 */
export function isFoundersClosedOnServer(now: Clock): boolean {
  return ms(now) >= FOUNDERS_SERVER_CUTOFF_MS;
}

/** True when a submission with this source must be refused at this time. */
export function isFoundersApplicationRefused(source: string | undefined, now: Clock): boolean {
  return source === FOUNDERS_APPLICATION_SOURCE && isFoundersClosedOnServer(now);
}

/**
 * Milliseconds to wait before the next check, never past the deadline and never
 * more than an hour, because a timer longer than about 24.8 days overflows and
 * fires at once. Returns null once the deadline has passed.
 */
export function nextCheckDelayMs(now: Clock, deadlineMs: number = foundersLocalDeadlineMs()): number | null {
  const remaining = deadlineMs - ms(now);
  if (remaining <= 0) return null;
  return Math.min(remaining, 60 * 60 * 1000);
}

/**
 * Calls `onClosed` once, as soon as the deadline has passed: immediately when
 * it already has, otherwise at the deadline. The clock and the timer are
 * injected so the schedule can be tested without waiting. Returns a cancel
 * function.
 */
export function watchFoundersDeadline(
  onClosed: () => void,
  options: {
    now?: () => number;
    deadlineMs?: number;
    setTimer?: (fn: () => void, delay: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  } = {}
): () => void {
  const now = options.now ?? Date.now;
  const deadlineMs = options.deadlineMs ?? foundersLocalDeadlineMs();
  const setTimer = options.setTimer ?? ((fn, delay) => setTimeout(fn, delay));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let handle: unknown;
  let cancelled = false;

  const check = () => {
    if (cancelled) return;
    const delay = nextCheckDelayMs(now(), deadlineMs);
    if (delay === null) {
      onClosed();
      return;
    }
    handle = setTimer(check, delay);
  };
  check();

  return () => {
    cancelled = true;
    if (handle !== undefined) clearTimer(handle);
  };
}
