/**
 * The Founders' Program application closes at 2027-01-01T12:00:00Z. After that
 * processLead refuses launch_waitlist before any side effect, and the endpoint
 * answers 410 with a stable code. Every clock is injected.
 *
 * Run: node --import tsx --test src/lib/server/__tests__/leadCapture.founders-closed.test.ts
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FoundersProgramClosedError,
  foundersClosedResponse,
  processLead,
  refuseIfFoundersClosed,
  type LeadData,
} from '../leadCapture';

const CUTOFF = Date.parse('2027-01-01T12:00:00Z');
const before = () => new Date(CUTOFF - 1);
const after = () => new Date(CUTOFF);

const realFetch = globalThis.fetch;
const realLog = console.log;
const realError = console.error;
const realWarn = console.warn;
afterEach(() => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.error = realError;
  console.warn = realWarn;
});

/** Counts every outbound request and every log line the pipeline writes. */
function spy() {
  const calls: string[] = [];
  const logs: string[] = [];
  globalThis.fetch = (async (url: unknown) => {
    calls.push(String(url));
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
  console.error = (...a: unknown[]) => { logs.push(a.join(' ')); };
  console.warn = (...a: unknown[]) => { logs.push(a.join(' ')); };
  return { calls, logs };
}

function lead(source: string): LeadData {
  return { email: 'applicant@example.com', name: 'Test Applicant', source, submission_key: 'key-1' };
}

describe('refuseIfFoundersClosed', () => {
  it('lets a launch_waitlist application through one millisecond before the cutoff', () => {
    assert.equal(refuseIfFoundersClosed('launch_waitlist', before()), null);
  });

  it('refuses a launch_waitlist application at the cutoff with 410 and the closed code', async () => {
    const res = refuseIfFoundersClosed('launch_waitlist', after());
    assert.ok(res);
    assert.equal(res.status, 410);
    assert.match(res.headers.get('Content-Type') ?? '', /application\/json/);
    assert.deepEqual(await res.json(), {
      success: false,
      code: 'founders_program_closed',
      error: "The Founders' Program is now closed. Launch pricing is coming soon.",
    });
  });

  it('never refuses other sources, however late', () => {
    const late = new Date(CUTOFF + 365 * 86_400_000);
    for (const source of ['website_form', 'contact', 'dog_show_booth', 'interests', undefined]) {
      assert.equal(refuseIfFoundersClosed(source, late), null, String(source));
    }
  });

  it('builds the same body the endpoint returns when the cutoff passes mid-request', async () => {
    assert.deepEqual(await foundersClosedResponse().json(), await refuseIfFoundersClosed('launch_waitlist', after())!.json());
  });
});

describe('processLead after the cutoff', () => {
  it('refuses launch_waitlist with no request, no log line and no record', async () => {
    const { calls, logs } = spy();
    await assert.rejects(() => processLead(lead('launch_waitlist'), undefined, after), FoundersProgramClosedError);
    assert.deepEqual(calls, [], 'no Clearbit, platform, Slack, Resend, HubSpot, Zapier or auto-reply call');
    assert.deepEqual(logs, [], 'the pipeline never started');
  });

  // Known limitation, not a guarantee: the site holds no state, so it cannot tell
  // a replayed submission key from a new application. A same-key retry after the
  // cutoff is refused like any other. The page hides the form before the cutoff
  // (see the header of foundersDeadline.ts), so no visitor reaches this case.
  it('refuses a same-source request after the cutoff even if it replays an earlier attempt', async () => {
    const { calls } = spy();
    await assert.rejects(() => processLead(lead('launch_waitlist'), undefined, after), FoundersProgramClosedError);
    assert.equal(calls.length, 0);
  });

  it('does not refuse another source: it enters the pipeline', async () => {
    const { logs } = spy();
    // No channel is configured under test, so the pipeline ends by reporting
    // that nothing delivered. That is the proof it ran: it is not the refusal.
    await assert.rejects(
      () => processLead(lead('website_form'), undefined, after),
      (err: unknown) => !(err instanceof FoundersProgramClosedError)
    );
    assert.ok(logs.some((l) => l.includes('Processing lead')));
  });
});

describe('processLead just before the cutoff', () => {
  it('does not refuse launch_waitlist: it enters the pipeline', async () => {
    const { logs } = spy();
    await assert.rejects(
      () => processLead(lead('launch_waitlist'), undefined, before),
      (err: unknown) => !(err instanceof FoundersProgramClosedError)
    );
    assert.ok(logs.some((l) => l.includes('Processing lead')));
  });
});
