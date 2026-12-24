/**
 * Charter Members applications have no closing date: one dated after
 * 2027-01-01T12:00:00Z passes every endpoint check and enters processing, with
 * every acknowledgment version the site has shipped.
 *
 * Delivery itself is not exercised. The route and the channels read
 * import.meta.env, which the test runner does not define, so the route is
 * bundled with an empty environment: an accepted application has no channel to
 * deliver to, and the network is refused outright.
 *
 * Run: node --import tsx --test src/lib/server/__tests__/leadCapture.charter.test.ts
 */
import { after, afterEach, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

let POST: (context: never) => Promise<Response>;
const realFetch = globalThis.fetch;

before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../../pages/api/contact.ts', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    define: { 'import.meta.env': '{}' },
    logLevel: 'silent',
  });
  const code = Buffer.from(bundle.outputFiles[0].text).toString('base64');
  ({ POST } = await import(`data:text/javascript;base64,${code}`));
  globalThis.fetch = async () => {
    throw new Error('this test makes no network calls');
  };
});
after(() => {
  globalThis.fetch = realFetch;
});

const realConsole = { log: console.log, warn: console.warn, error: console.error };
afterEach(() => {
  mock.timers.reset();
  Object.assign(console, realConsole);
});

async function apply(version: string | undefined) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-01T00:00:00Z') });
  const logs: string[] = [];
  console.log = (...a: unknown[]) => { logs.push(a.join(' ')); };
  console.warn = console.error = () => {};
  const res = await POST({
    request: new Request('https://breederhq.com/api/contact', {
      method: 'POST',
      body: JSON.stringify({
        source: 'launch_waitlist',
        email: 'applicant@example.com',
        name: 'Test Applicant',
        phone: '+1 212 555 0134',
        contact_preference: 'email',
        country: 'US',
        start_timing: 'asap',
        partnership_ack: true,
        partnership_ack_version: version,
        submission_key: 'key-1',
      }),
    }),
  } as never);
  mock.timers.reset();
  return { res, processed: logs.some((l) => l.includes('Processing lead')) };
}

describe('program application after 2027-01-01', () => {
  for (const version of [
    'charter-members-partnership-v1',
    'founders-partnership-v3',
    'founders-partnership-v2',
    undefined,
  ]) {
    it(`is not refused with acknowledgment ${version ?? 'unversioned'}`, async () => {
      const { res, processed } = await apply(version);
      assert.ok(processed, 'the application entered processing');
      assert.notEqual(res.status, 400);
      assert.notEqual(res.status, 410);
    });
  }

  it('refuses an acknowledgment version the site never shipped', async () => {
    const { res, processed } = await apply('charter-members-partnership-v9');
    assert.equal(res.status, 400);
    assert.equal(processed, false);
  });
});
