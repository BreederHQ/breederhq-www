/**
 * The Founders' Program deadline helpers. Every clock is injected, so these
 * keep passing after the real date has gone past the deadline.
 *
 * Run: node --import tsx --test src/lib/__tests__/foundersDeadline.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOUNDERS_CLOSED_MESSAGE,
  FOUNDERS_SERVER_CUTOFF_MS,
  foundersLocalDeadlineMs,
  isFoundersApplicationRefused,
  isFoundersClosedLocally,
  isFoundersClosedOnServer,
  nextCheckDelayMs,
  watchFoundersDeadline,
} from '../foundersDeadline';

const CUTOFF = Date.parse('2027-01-01T12:00:00Z');

describe('server cutoff', () => {
  it('is midnight at UTC-12 on January 1, 2027, the last zone on earth', () => {
    assert.equal(FOUNDERS_SERVER_CUTOFF_MS, CUTOFF);
  });

  it('is open one millisecond before and closed at the cutoff', () => {
    assert.equal(isFoundersClosedOnServer(CUTOFF - 1), false);
    assert.equal(isFoundersClosedOnServer(CUTOFF), true);
    assert.equal(isFoundersClosedOnServer(new Date(CUTOFF + 1)), true);
  });

  it('refuses only launch_waitlist, and only from the cutoff on', () => {
    assert.equal(isFoundersApplicationRefused('launch_waitlist', CUTOFF - 1), false);
    assert.equal(isFoundersApplicationRefused('launch_waitlist', CUTOFF), true);
    for (const source of ['website_form', 'contact', 'dog_show_booth', 'interests', undefined, '']) {
      assert.equal(isFoundersApplicationRefused(source, CUTOFF + 86_400_000), false, String(source));
    }
  });

  it('does not close for Hawaii, American Samoa or UTC-12 before their own midnight', () => {
    // 11:59:59 pm on December 31 in Hawaii (UTC-10), American Samoa (UTC-11)
    // and UTC-12 is 09:59:59, 10:59:59 and 11:59:59 UTC on January 1.
    for (const utc of ['2027-01-01T09:59:59Z', '2027-01-01T10:59:59Z', '2027-01-01T11:59:59Z']) {
      assert.equal(isFoundersClosedOnServer(Date.parse(utc)), false, utc);
    }
  });
});

describe('local deadline', () => {
  it('is local midnight on January 1, 2027', () => {
    const d = new Date(foundersLocalDeadlineMs());
    assert.deepEqual(
      [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()],
      [2027, 0, 1, 0, 0, 0]
    );
  });

  it('is open one millisecond before and closed at the deadline', () => {
    const deadline = foundersLocalDeadlineMs();
    assert.equal(isFoundersClosedLocally(deadline - 1), false);
    assert.equal(isFoundersClosedLocally(deadline), true);
    assert.equal(isFoundersClosedLocally(new Date(deadline + 5000)), true);
  });

  it('uses an injected deadline when one is given', () => {
    assert.equal(isFoundersClosedLocally(99, 100), false);
    assert.equal(isFoundersClosedLocally(100, 100), true);
  });
});

describe('nextCheckDelayMs', () => {
  it('waits the whole remainder when it is under an hour', () => {
    assert.equal(nextCheckDelayMs(1000, 4000), 3000);
  });

  it('never waits past an hour, so a long timer cannot overflow', () => {
    assert.equal(nextCheckDelayMs(0, 100 * 86_400_000), 3_600_000);
  });

  it('is null once the deadline has passed', () => {
    assert.equal(nextCheckDelayMs(4000, 4000), null);
    assert.equal(nextCheckDelayMs(5000, 4000), null);
  });
});

describe('watchFoundersDeadline', () => {
  function harness(startAt: number, deadlineMs: number) {
    let clock = startAt;
    const timers: { fn: () => void; delay: number; cancelled: boolean }[] = [];
    let closedCalls = 0;
    const cancel = watchFoundersDeadline(() => { closedCalls += 1; }, {
      now: () => clock,
      deadlineMs,
      setTimer: (fn, delay) => {
        const t = { fn, delay, cancelled: false };
        timers.push(t);
        return t;
      },
      clearTimer: (h) => { (h as { cancelled: boolean }).cancelled = true; },
    });
    return {
      timers,
      cancel,
      closed: () => closedCalls,
      advance(to: number) {
        clock = to;
        const next = timers.filter((t) => !t.cancelled).pop();
        next?.fn();
      },
    };
  }

  it('closes at once when the deadline has already passed on load', () => {
    const h = harness(200, 100);
    assert.equal(h.closed(), 1);
    assert.equal(h.timers.length, 0);
  });

  it('stays open before the deadline, then closes exactly once at it', () => {
    const h = harness(0, 5000);
    assert.equal(h.closed(), 0);
    assert.equal(h.timers[0].delay, 5000);
    h.advance(5000);
    assert.equal(h.closed(), 1);
  });

  it('re-arms in hour steps and closes at the deadline', () => {
    const hour = 3_600_000;
    const h = harness(0, 2.5 * hour);
    assert.equal(h.timers[0].delay, hour);
    h.advance(hour);
    assert.equal(h.closed(), 0);
    h.advance(2 * hour);
    assert.equal(h.closed(), 0);
    assert.equal(h.timers.at(-1)!.delay, 0.5 * hour);
    h.advance(2.5 * hour);
    assert.equal(h.closed(), 1);
  });

  it('re-checks instead of closing when a timer fires early', () => {
    const h = harness(0, 5000);
    h.advance(4990);
    assert.equal(h.closed(), 0);
    assert.equal(h.timers.at(-1)!.delay, 10);
  });

  it('does nothing after it is cancelled', () => {
    const h = harness(0, 5000);
    h.cancel();
    assert.equal(h.timers[0].cancelled, true);
    h.advance(6000);
    assert.equal(h.closed(), 0);
  });
});

describe('closed wording', () => {
  it('is the approved sentence, with no em dash or exclamation point', () => {
    assert.equal(FOUNDERS_CLOSED_MESSAGE, "The Founders' Program is now closed. Launch pricing is coming soon.");
    assert.doesNotMatch(FOUNDERS_CLOSED_MESSAGE, /[—!]/);
  });
});
