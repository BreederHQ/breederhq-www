/**
 * Tour status in the New Lead alert, and the confirmation email's timeline log.
 *
 * Run: node --import tsx --test src/lib/server/__tests__/leadCapture.tour.test.ts
 *
 * The functions under test take their configuration as arguments, because
 * `import.meta.env` exists only inside the Astro build. `fetch` is replaced per
 * test.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLeadAlertHtml,
  describeTour,
  foundersIntroCallPageUrl,
  parseTourStatus,
  postApplicantEmailLog,
  postLeadToPlatform,
  sendWaitlistConfirmation,
  type EnrichedLead,
  type TourStatus,
} from '../leadCapture';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

// 2026-10-06 09:33 UTC is 4:33 AM in Chicago (CDT, UTC-5).
const NOW = new Date('2026-10-06T06:00:00.000Z');

const waitlistLead: EnrichedLead = {
  email: 'applicant@example.com',
  name: 'Jo Breeder',
  source: 'launch_waitlist',
  submission_key: 'sub-key-1',
  // Noon on Sunday, November 22 in Chicago: the hold runs to Sunday, December 6.
  metadata: { timestamp: '2026-11-22T18:00:00.000Z' },
};

const WAITLIST_SUBJECT = 'Pick your intro call time by December 6, Jo';

function tour(overrides: Partial<TourStatus>): TourStatus {
  return {
    status: 'not_booked',
    bookedStartTime: null,
    reminderDueAt: null,
    reminderSkipReason: null,
    ...overrides,
  };
}

interface Call {
  url: string;
  init: RequestInit;
}

/** Replace fetch with a handler; returns the recorded calls. */
function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}

/** A fetch that never answers and rejects only when its signal aborts. */
function hangUntilAborted(_url: string, init: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init.signal;
    if (!signal) return; // never settles; the test would time out, which is the failure
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('describeTour: one line per variant', () => {
  it('booked with a future start: already booked for that time', () => {
    assert.equal(
      describeTour(tour({ status: 'booked', bookedStartTime: '2026-10-08T20:00:00.000Z', reminderSkipReason: 'booked' }), NOW),
      'Already booked for Thu Oct 8, 3:00 PM CT.'
    );
  });

  it('booked with a past start: toured on that date', () => {
    assert.equal(
      describeTour(tour({ status: 'booked', bookedStartTime: '2026-09-18T15:00:00.000Z', reminderSkipReason: 'booked' }), NOW),
      'Toured on Fri Sep 18.'
    );
  });

  it('booked with a past start in an earlier year: the year is shown', () => {
    assert.equal(
      describeTour(tour({ status: 'booked', bookedStartTime: '2025-09-18T15:00:00.000Z', reminderSkipReason: 'booked' }), NOW),
      'Toured on Thu Sep 18, 2025.'
    );
  });

  it('not booked with a reminder due: names the reminder time in Central', () => {
    assert.equal(
      describeTour(tour({ reminderDueAt: '2026-10-06T09:33:00.000Z' }), NOW),
      "Not booked yet. If they haven't booked by Tue Oct 6, 4:33 AM CT, they'll get one reminder email with their booking link."
    );
  });

  it('a winter time is still labeled CT (CST, UTC-6)', () => {
    assert.equal(
      describeTour(tour({ reminderDueAt: '2026-12-01T18:05:00.000Z' }), NOW),
      "Not booked yet. If they haven't booked by Tue Dec 1, 12:05 PM CT, they'll get one reminder email with their booking link."
    );
  });

  it('closed', () => {
    assert.equal(
      describeTour(tour({ reminderSkipReason: 'closed' }), NOW),
      'Not booked yet. No reminder will be sent: this application is closed.'
    );
  });

  it('recent reminder', () => {
    assert.equal(
      describeTour(tour({ reminderSkipReason: 'recent_reminder' }), NOW),
      'Not booked yet. No reminder will be sent: they already got one this week.'
    );
  });

  it('superseded', () => {
    assert.equal(
      describeTour(tour({ reminderSkipReason: 'superseded' }), NOW),
      'Not booked yet. No reminder will be sent: a newer application from them is pending.'
    );
  });

  it('not scheduled', () => {
    assert.equal(
      describeTour(tour({ reminderSkipReason: 'not_scheduled' }), NOW),
      'Not booked yet. No reminder is scheduled for this application.'
    );
  });

  it('tour absent: status unavailable, with no booking claim', () => {
    assert.equal(describeTour(undefined, NOW), 'Tour status unavailable.');
  });
});

describe('parseTourStatus: only the documented shape is accepted', () => {
  it('accepts each valid shape and copies only the four fields', () => {
    const parsed = parseTourStatus({
      status: 'not_booked',
      bookedStartTime: null,
      reminderDueAt: '2026-10-06T09:33:00.000Z',
      reminderSkipReason: null,
      extra: 'ignored',
    });
    assert.deepEqual(parsed, {
      status: 'not_booked',
      bookedStartTime: null,
      reminderDueAt: '2026-10-06T09:33:00.000Z',
      reminderSkipReason: null,
    });
    for (const reason of ['booked', 'closed', 'recent_reminder', 'superseded', 'not_scheduled'] as const) {
      assert.ok(parseTourStatus(tour({ reminderSkipReason: reason })), reason);
    }
  });

  it('accepts real instants: a leap day, an explicit offset, no seconds', () => {
    for (const due of ['2028-02-29T09:33:00.000Z', '2026-10-06T04:33:00-05:00', '2026-10-06T09:33Z']) {
      assert.ok(parseTourStatus(tour({ reminderDueAt: due })), due);
    }
  });

  const malformed: [string, unknown][] = [
    ['undefined (an API that predates the field)', undefined],
    ['null', null],
    ['an array', []],
    ['a string', 'booked'],
    ['an unknown status', { ...tour({ reminderSkipReason: 'closed' }), status: 'pending' }],
    ['a missing field', { status: 'not_booked', bookedStartTime: null, reminderSkipReason: 'closed' }],
    ['an unknown reason', tour({ reminderSkipReason: 'later' as never })],
    ['a non-ISO time', tour({ reminderDueAt: 'tomorrow' })],
    ['a time without an offset', tour({ reminderDueAt: '2026-10-06T09:33:00' })],
    ['a numeric time', { ...tour({}), reminderDueAt: 1759743180000 }],
    ['a nonexistent date (Feb 31)', tour({ reminderDueAt: '2026-02-31T09:33:00Z' })],
    ['a non-leap Feb 29', tour({ reminderDueAt: '2027-02-29T09:33:00Z' })],
    ['hour 24', tour({ reminderDueAt: '2026-10-06T24:00:00Z' })],
    ['minute 60', tour({ reminderDueAt: '2026-10-06T09:60:00Z' })],
    ['second 60', tour({ reminderDueAt: '2026-10-06T09:33:60Z' })],
    ['an out-of-range offset', tour({ reminderDueAt: '2026-10-06T09:33:00+25:00' })],
    ['a nonexistent booked start', tour({ status: 'booked', bookedStartTime: '2026-04-31T15:00:00.000Z', reminderSkipReason: 'booked' })],
    ['not booked with neither a due time nor a reason', tour({})],
  ];
  for (const [label, value] of malformed) {
    it(`rejects ${label}`, () => {
      assert.equal(parseTourStatus(value), undefined);
    });
  }
});

describe('buildLeadAlertHtml: Tour section', () => {
  it('a launch_waitlist alert carries the Tour section', () => {
    const html = buildLeadAlertHtml(waitlistLead, tour({ reminderSkipReason: 'closed' }), NOW);
    assert.match(html, /<h3>Tour:<\/h3>/);
    assert.match(html, /No reminder will be sent: this application is closed\./);
  });

  it('an absent tour renders "Tour status unavailable."', () => {
    const html = buildLeadAlertHtml(waitlistLead, undefined, NOW);
    assert.match(html, /<p>Tour status unavailable\.<\/p>/);
    assert.doesNotMatch(html, /booked for|Toured on/);
  });

  it('the line is escaped like every other interpolated value', () => {
    const html = buildLeadAlertHtml(waitlistLead, tour({ reminderDueAt: '2026-10-06T09:33:00.000Z' }), NOW);
    assert.match(html, /If they haven&#39;t booked by Tue Oct 6, 4:33 AM CT, they&#39;ll get one reminder/);
  });

  it('other sources have no Tour section', () => {
    const html = buildLeadAlertHtml({ ...waitlistLead, source: 'lets_connect' }, undefined, NOW);
    assert.doesNotMatch(html, /Tour/);
  });
});

describe('postLeadToPlatform: tour comes only from a 2xx with a valid object', () => {
  const config = { apiUrl: 'https://api.test/api/v1', secret: 's3cret' };

  it('a 2xx with a valid tour returns it', async () => {
    const t = tour({ reminderDueAt: '2026-10-06T09:33:00.000Z' });
    const calls = stubFetch(async () => json(200, { ok: true, leadId: 54, tour: t }));
    const result = await postLeadToPlatform(waitlistLead, config);
    assert.deepEqual(result, { ok: true, tour: t });
    assert.equal(calls[0].url, 'https://api.test/api/v1/marketing-leads');
  });

  it('a 2xx without tour (the current prod API) is recorded with no tour', async () => {
    stubFetch(async () => json(200, { ok: true, leadId: 54 }));
    assert.deepEqual(await postLeadToPlatform(waitlistLead, config), { ok: true });
  });

  it('a 2xx with a malformed tour is recorded with no tour', async () => {
    stubFetch(async () => json(200, { ok: true, tour: { status: 'booked' } }));
    assert.deepEqual(await postLeadToPlatform(waitlistLead, config), { ok: true });
  });

  it('a 2xx with an unreadable body is still recorded', async () => {
    stubFetch(async () => new Response('not json', { status: 200 }));
    assert.deepEqual(await postLeadToPlatform(waitlistLead, config), { ok: true });
  });

  it('a non-2xx ignores any tour in the body', async () => {
    stubFetch(async () => json(500, { tour: tour({ reminderSkipReason: 'closed' }) }));
    assert.deepEqual(await postLeadToPlatform(waitlistLead, config), { ok: false });
  });

  it('a timeout returns unrecorded with no tour, within the bound, and the alert says unavailable', async () => {
    stubFetch(hangUntilAborted);
    const started = Date.now();
    const result = await postLeadToPlatform(waitlistLead, { ...config, timeoutMs: 50 });
    assert.ok(Date.now() - started < 2000, 'returned within the bound');
    assert.deepEqual(result, { ok: false });
    assert.match(buildLeadAlertHtml(waitlistLead, result.tour, NOW), /<p>Tour status unavailable\.<\/p>/);
  });
});

describe('postApplicantEmailLog: never throws, never waits past its bound', () => {
  const config = { apiUrl: 'https://api.test/api/v1', secret: 's3cret' };
  const entry = {
    submissionKey: 'sub-key-1',
    kind: 'application_confirmation' as const,
    subject: WAITLIST_SUBJECT,
    status: 'sent' as const,
  };

  it('a 404 (an API without the endpoint) is ignored', async () => {
    const calls = stubFetch(async () => new Response('', { status: 404 }));
    await assert.doesNotReject(postApplicantEmailLog(entry, config));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.test/api/v1/marketing-leads/email-log');
  });

  it('a network error is ignored', async () => {
    stubFetch(async () => {
      throw new TypeError('fetch failed');
    });
    await assert.doesNotReject(postApplicantEmailLog(entry, config));
  });

  it('a hang is cut off by the timeout', async () => {
    stubFetch(hangUntilAborted);
    const started = Date.now();
    await assert.doesNotReject(postApplicantEmailLog(entry, { ...config, timeoutMs: 50 }));
    assert.ok(Date.now() - started < 2000, 'returned within the bound');
  });
});

describe('sendWaitlistConfirmation: logs what Resend answered', () => {
  const platform = { apiUrl: 'https://api.test/api/v1', secret: 's3cret' };

  function route(
    resend: () => Promise<Response>,
    log: (url: string, init: RequestInit) => Promise<Response>
  ) {
    return stubFetch((url, init) => (url.startsWith('https://api.resend.com') ? resend() : log(url, init)));
  }

  it('sent: logs after Resend answers, with the insert secret, and a 404 does not fail it', async () => {
    const calls = route(async () => json(200, { id: 'em_1' }), async () => new Response('', { status: 404 }));
    const sent = await sendWaitlistConfirmation(waitlistLead, { resendApiKey: 're_key', platform });
    assert.equal(sent, true);
    assert.equal(calls.length, 2);
    assert.match(calls[0].url, /^https:\/\/api\.resend\.com\/emails$/);
    const resendBody = JSON.parse(String(calls[0].init.body));
    assert.equal(resendBody.reply_to, 'support@breederhq.com');
    assert.match(resendBody.html, /Questions\? Email .*support@breederhq\.com/);
    assert.match(resendBody.text, /Questions\? Email support@breederhq\.com\./);
    assert.equal(calls[1].url, 'https://api.test/api/v1/marketing-leads/email-log');
    assert.equal((calls[1].init.headers as Record<string, string>)['x-bhq-lead-secret'], 's3cret');
    assert.deepEqual(JSON.parse(String(calls[1].init.body)), {
      submissionKey: 'sub-key-1',
      kind: 'application_confirmation',
      subject: WAITLIST_SUBJECT,
      status: 'sent',
    });
  });

  it('a 4xx from Resend logs failed', async () => {
    const calls = route(async () => json(422, { message: 'invalid' }), async () => json(200, { ok: true }));
    const sent = await sendWaitlistConfirmation(waitlistLead, { resendApiKey: 're_key', platform });
    assert.equal(sent, false);
    assert.equal(JSON.parse(String(calls[1].init.body)).status, 'failed');
  });

  it('a 5xx or no answer from Resend logs nothing', async () => {
    let calls = route(async () => json(503, {}), async () => json(200, { ok: true }));
    assert.equal(await sendWaitlistConfirmation(waitlistLead, { resendApiKey: 're_key', platform }), false);
    assert.equal(calls.length, 1);

    calls = route(
      async () => {
        throw new TypeError('fetch failed');
      },
      async () => json(200, { ok: true })
    );
    assert.equal(await sendWaitlistConfirmation(waitlistLead, { resendApiKey: 're_key', platform }), false);
    assert.equal(calls.length, 1);
  });

  it('a hanging log call is cut off by its default 2 s bound and the result stands', async () => {
    route(async () => json(200, { id: 'em_1' }), hangUntilAborted);
    const started = Date.now();
    assert.equal(await sendWaitlistConfirmation(waitlistLead, { resendApiKey: 're_key', platform }), true);
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 1900 && elapsed < 3500, `elapsed ${elapsed} ms`);
  });

  it('without a recorded submission (no platform) or without a key, nothing is logged', async () => {
    let calls = route(async () => json(200, { id: 'em_1' }), async () => json(200, { ok: true }));
    assert.equal(await sendWaitlistConfirmation(waitlistLead, { resendApiKey: 're_key' }), true);
    assert.equal(calls.length, 1);

    calls = route(async () => json(200, { id: 'em_1' }), async () => json(200, { ok: true }));
    const noKey = { ...waitlistLead, submission_key: undefined };
    assert.equal(await sendWaitlistConfirmation(noKey, { resendApiKey: 're_key', platform }), true);
    assert.equal(calls.length, 1);
  });
});

describe('foundersIntroCallPageUrl: the link in every Founders email', () => {
  it('is exactly the literal the platform asserts for the same inputs', () => {
    // The API builds the identical string (foundersIntroCallPageUrl); both
    // repos assert these literals so the two builders cannot drift apart.
    assert.equal(
      foundersIntroCallPageUrl({ submissionKey: 'abc-123', holdDate: '2026-12-06', referredByBreeder: true }),
      'https://breederhq.com/founders/intro-call?k=abc-123&by=2026-12-06&ref=breeder'
    );
    assert.equal(
      foundersIntroCallPageUrl({ submissionKey: 'abc-123', holdDate: '2026-12-06' }),
      'https://breederhq.com/founders/intro-call?k=abc-123&by=2026-12-06'
    );
    assert.equal(
      foundersIntroCallPageUrl({ submissionKey: 'abc-123' }),
      'https://breederhq.com/founders/intro-call?k=abc-123'
    );
  });

  it('is the bare page without a key, whatever else is given', () => {
    for (const submissionKey of [undefined, '']) {
      assert.equal(
        foundersIntroCallPageUrl({ submissionKey, holdDate: '2026-12-06', referredByBreeder: true }),
        'https://breederhq.com/founders/intro-call'
      );
    }
  });

  it('URL-encodes the key and leaves out a hold date that is not a real date', () => {
    assert.equal(
      foundersIntroCallPageUrl({ submissionKey: 'a b&c=d/é', holdDate: '2026-02-30' }),
      'https://breederhq.com/founders/intro-call?k=a%20b%26c%3Dd%2F%C3%A9'
    );
    for (const holdDate of [undefined, null, '', 'soon', '2026-13-01']) {
      assert.ok(!foundersIntroCallPageUrl({ submissionKey: 'k', holdDate }).includes('by='), String(holdDate));
    }
  });
});

describe('the confirmation email: the approved intro-call wording', () => {
  const platform = { apiUrl: 'https://api.test/api/v1', secret: 's3cret' };

  /** Send the confirmation for a lead and return the message Resend was given. */
  async function sentFor(
    lead: EnrichedLead
  ): Promise<{ subject: string; html: string; text: string; reply_to: string }> {
    const calls = stubFetch(async (url) =>
      url.startsWith('https://api.resend.com') ? json(200, { id: 'em_1' }) : json(200, { ok: true })
    );
    assert.equal(await sendWaitlistConfirmation(lead, { resendApiKey: 're_key', platform }), true);
    return JSON.parse(String(calls[0].init.body));
  }

  const PAGE = 'https://breederhq.com/founders/intro-call?k=sub-key-1&by=2026-12-06';
  const HOLD =
    'We hold your application until Sunday, December 6. If you have not attended an intro call by then, it closes.';
  const VIDEO = 'https://breederhq.com/pricing#intro-call-video';
  const REFERRAL =
    'Before your call, message the breeder who told you about BreederHQ and ask them why an hour with us is worth your time.';

  it('carries every line of the approved email, in order', async () => {
    const mail = await sentFor(waitlistLead);
    assert.equal(mail.subject, WAITLIST_SUBJECT);
    assert.equal(mail.reply_to, 'support@breederhq.com');
    assert.equal(
      mail.text,
      [
        'Hi Jo,',
        "Thanks for applying to the BreederHQ Charter Members program. We read every application ourselves.",
        'The next step is a 60-minute live Zoom intro call with the two of us. If you already picked a time on our website, you are all set.',
        'After the call we approve or decline your application, and if approved you get an invitation and a 60-day trial with no card.',
        'If you have not picked a time yet, choose one here:',
        `Pick My Intro Call Time:\n${PAGE}`,
        HOLD,
        `Before your call, watch Aaron and Carie walk through BreederHQ in under two minutes: ${VIDEO}`,
        'Questions? Email support@breederhq.com.',
        'Aaron and Carie\nFounders, BreederHQ',
      ].join('\n\n')
    );
  });

  it('the HTML part has the button to the same link, the bold hold line and the video link', async () => {
    const { html } = await sentFor(waitlistLead);
    // In an href attribute the link's "&" is written "&amp;".
    assert.ok(html.includes(`<a href="${PAGE.replace(/&/g, '&amp;')}" style=`), 'the button links to the page');
    assert.match(html, />Pick My Intro Call Time<\/a>/);
    assert.ok(html.includes(`<strong>${HOLD}</strong>`));
    assert.ok(html.includes(`<a href="${VIDEO}"`));
    assert.match(html, /<title>Pick your intro call time by December 6, Jo<\/title>/);
    assert.match(html, /Questions\? Email .*support@breederhq\.com/);
  });

  it('names no 90-minute call and no tour anywhere an applicant reads', async () => {
    const mail = await sentFor({ ...waitlistLead, referral_source: 'another_breeder' });
    for (const part of [mail.subject, mail.text, mail.html]) {
      assert.doesNotMatch(part, /90-minute|\btour\b/i);
    }
  });

  it('adds the bold referral line, and the link marker, only for an applicant another breeder sent', async () => {
    const referred = await sentFor({ ...waitlistLead, referral_source: 'another_breeder' });
    assert.ok(referred.text.includes(`${REFERRAL} They'll tell you better than we can.`));
    assert.ok(referred.html.includes(`<strong>${REFERRAL}</strong> They&#39;ll tell you better than we can.`));
    assert.ok(referred.text.includes(`${PAGE}&ref=breeder`));

    for (const referral_source of [undefined, 'search', 'ai_assistant', 'Another breeder told me']) {
      const other = await sentFor({ ...waitlistLead, referral_source });
      assert.doesNotMatch(other.text, /message the breeder/, String(referral_source));
      assert.ok(!other.text.includes('ref=breeder'), String(referral_source));
    }
  });

  it('counts the hold in Chicago days from the submission time', async () => {
    // 11:30 PM CST on November 22 is 05:30 UTC on November 23: still the 22nd.
    const late = await sentFor({ ...waitlistLead, metadata: { timestamp: '2026-11-23T05:30:00.000Z' } });
    assert.equal(late.subject, 'Pick your intro call time by December 6, Jo');
    // Chicago midnight (06:00 UTC) starts the 23rd, so the hold ends a day later.
    const next = await sentFor({ ...waitlistLead, metadata: { timestamp: '2026-11-23T06:00:00.000Z' } });
    assert.equal(next.subject, 'Pick your intro call time by December 7, Jo');
    assert.ok(next.text.includes('until Monday, December 7.'));
  });

  it('with no usable submission time the hold counts from now, and with no key the link is the bare page', async () => {
    const mail = await sentFor({
      ...waitlistLead,
      submission_key: undefined,
      metadata: { timestamp: 'not a date' },
    });
    assert.match(mail.subject, /^Pick your intro call time by [A-Z][a-z]+ \d{1,2}, Jo$/);
    assert.ok(mail.text.includes('Pick My Intro Call Time:\nhttps://breederhq.com/founders/intro-call\n'));
    assert.ok(!mail.text.includes('?k='));
  });

  it('greets and subjects an applicant with no name without a dangling comma', async () => {
    const mail = await sentFor({ ...waitlistLead, name: '' });
    assert.equal(mail.subject, 'Pick your intro call time by December 6');
    assert.ok(mail.text.startsWith('Hi there,'));
  });
});
