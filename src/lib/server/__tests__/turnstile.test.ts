/**
 * The forms' human check, and the mark it leaves for the team.
 *
 * Run: node --import tsx --test src/lib/server/__tests__/turnstile.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkHuman, type TurnstileConfig } from '../turnstile';
import { buildLeadAlertHtml, buildSlackPayload, type EnrichedLead } from '../leadCapture';

function answering(body: unknown, status = 200) {
  const sent: string[] = [];
  const fetchFake = (async (_url: unknown, init: any) => {
    sent.push(String(init.body));
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { sent, config: { siteKey: 'site', secretKey: 'secret', fetch: fetchFake } as TurnstileConfig };
}

const pass = { success: true, hostname: 'breederhq.com' };
const check = (config: TurnstileConfig, token: unknown = 'result', source = 'contact_page') =>
  checkHuman({ source, token, remoteIp: '203.0.113.7' }, config);

describe('checkHuman', () => {
  it('passes a verified result on either hostname', async () => {
    const { sent, config } = answering(pass);
    assert.equal(await check(config), 'passed');
    assert.equal(sent[0], 'secret=secret&response=result&remoteip=203.0.113.7');
    assert.equal(await check(answering({ success: true, hostname: 'www.breederhq.com' }).config), 'passed');
  });

  it('rejects a failed, reused, oversized or wrong-hostname result', async () => {
    for (const code of ['invalid-input-response', 'timeout-or-duplicate']) {
      assert.equal(await check(answering({ success: false, 'error-codes': [code] }).config), 'rejected');
    }
    assert.equal(await check(answering({ success: true, hostname: 'evil.example' }).config), 'rejected');
    const { sent, config } = answering(pass);
    assert.equal(await check(config, 'x'.repeat(2049)), 'rejected');
    assert.equal(sent.length, 0);
  });

  it('refuses a missing, empty or non-string result without calling Cloudflare', async () => {
    const { sent, config } = answering(pass);
    for (const token of [undefined, null, '', '   ', 42, ['result']]) {
      assert.equal(await checkHuman({ source: 'support_page', token }, config), 'rejected', String(token));
    }
    assert.equal(sent.length, 0);
  });

  it('checks the breed club form', async () => {
    const { config } = answering(pass);
    assert.equal(await checkHuman({ source: 'breed_club_landing', token: undefined }, config), 'rejected');
    assert.equal(await check(config, 'result', 'breed_club_landing'), 'passed');
  });

  it('accepts and marks when Cloudflare or our configuration is at fault', async () => {
    const faults = [
      answering({ success: false, 'error-codes': ['invalid-input-secret'] }),
      answering({ success: false, 'error-codes': ['internal-error'] }),
      answering({ success: false }),
      answering({ success: true }),
      answering({ success: 'true', hostname: 'breederhq.com' }),
      answering('<html>', 200),
      answering('null'),
      answering(pass, 500),
    ];
    for (const { config } of faults) assert.equal(await check(config), 'unchecked');

    const unreachable = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    assert.equal(await check({ siteKey: 's', secretKey: 'k', fetch: unreachable }), 'unchecked');

    // Never answers: only the timeout ends it.
    const stalled = ((_url: unknown, init: any) =>
      new Promise((_resolve, reject) => {
        const keepAlive = setTimeout(() => {}, 5_000);
        init.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          reject(init.signal.reason);
        });
      })) as typeof fetch;
    assert.equal(await check({ siteKey: 's', secretKey: 'k', fetch: stalled, timeoutMs: 20 }), 'unchecked');
  });

  it('is off unless both keys are set, and skips the forms that carry no widget', async () => {
    const { sent, config } = answering({ success: false, 'error-codes': ['invalid-input-response'] });
    for (const off of [{ siteKey: '' }, { secretKey: '' }, { siteKey: undefined }, { secretKey: undefined }]) {
      assert.equal(await check({ ...config, ...off }), 'skipped');
    }
    assert.equal(await checkHuman({ source: 'launch_waitlist', token: undefined }, config), 'skipped');
    assert.equal(await check(config, 'result', 'launch_waitlist'), 'skipped');
    assert.equal(sent.length, 0);
  });
});

describe('the Human Check Not Completed mark', () => {
  const lead = (over: Partial<EnrichedLead>): EnrichedLead => ({
    email: 'pat@example.com',
    name: 'Pat Example',
    message: 'Hello, I have a question about my kennel.',
    human_check_incomplete: true,
    ...over,
  });
  const header = (p: { blocks: any[] }) => p.blocks[0].text.text as string;

  it('shows in Slack and the alert email without dropping the channel ping', () => {
    const payload = buildSlackPayload(lead({}), false);
    assert.match(header(payload), /New Lead.*Human Check Not Completed/);
    assert.match(payload.text, /^<!here> .*New Lead Submitted \(Human Check Not Completed\)/);
    assert.match(buildLeadAlertHtml(lead({}), undefined), /<strong>Human Check Not Completed<\/strong>/);
  });

  it('combines with the quieting labels, which still drop the ping', () => {
    const l = lead({ metadata: { userAgent: 'HeadlessChrome', timestamp: '2026-12-22T00:00:00Z' } });
    const both = 'Possible Solicitation / Likely Automated / Human Check Not Completed';
    const payload = buildSlackPayload(l, true);
    assert.equal(header(payload), both);
    assert.ok(payload.text.startsWith(`${both}\n`));
    assert.doesNotMatch(payload.text, /<!here>/);
  });

  it('is absent when the check was completed or does not apply', () => {
    const l = lead({ human_check_incomplete: undefined });
    assert.doesNotMatch(JSON.stringify(buildSlackPayload(l, false)), /Human Check/);
    assert.doesNotMatch(buildLeadAlertHtml(l, undefined), /Human Check/);
  });
});
