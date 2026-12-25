/**
 * Slack noise control: repeat suppression and solicitation labeling.
 *
 * Run: node --import tsx --test src/lib/server/__tests__/leadCapture.slack.test.ts
 *
 * Both rules change only the Slack post. `sendToSlack` takes the webhook URL as
 * an argument because `import.meta.env` exists only inside the Astro build.
 * Each test uses its own email so the in-memory repeat map never leaks between
 * tests.
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLeadAlertHtml,
  buildSlackPayload,
  isLikelyAutomated,
  isLikelySolicitation,
  sendToSlack,
  type EnrichedLead,
} from '../leadCapture';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const HEY_LENDING =
  'Hi, we provide IT firms like BreederHQ with fast access to $10K–$500K, at rates as low as 1% per month. ' +
  'Funding within 24 hours, no collateral. Open to a quick call this week?';

const HEY_LENDING_2 =
  'Hi Aaron, Businesses like BreederHQ typically qualify for $100K–$500K at about 1% per month to fund their growth. ' +
  "Want to see what that could look like for BreederHQ? Just reply and we'll find 10 minutes to walk you through it. " +
  'Daniela Brown HeyLending | daniela@heylending.com';

function captureSlack(): { bodies: any[] } {
  const bodies: any[] = [];
  globalThis.fetch = (async (_url: any, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response('ok', { status: 200 });
  }) as typeof fetch;
  return { bodies };
}

function lead(over: Partial<EnrichedLead>): EnrichedLead {
  return { email: 'someone@gmail.com', name: 'Some One', ...over };
}

const URL = 'https://hooks.example.test/slack';
const T0 = Date.parse('2026-11-02T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

describe('repeat suppression', () => {
  it('posts the first submission and skips an identical repeat', async () => {
    const { bodies } = captureSlack();
    const l = lead({ email: 'dup1@gmail.com', message: HEY_LENDING });
    await sendToSlack(l, URL, T0);
    const second = await sendToSlack(l, URL, T0 + 1000);
    assert.equal(bodies.length, 1);
    // A skipped repeat is not a delivery, so it never masks a total failure in processLead.
    assert.equal(second, false);
  });

  it('a skipped repeat never counts as a delivery, so a submission no channel recorded is not reported received', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    const l = lead({ email: 'dup0c@gmail.com', message: 'Skip is not delivery' });
    assert.equal(await sendToSlack(l, URL, T0), true);
    assert.equal(await sendToSlack(l, URL, T0 + 1000), false);
    assert.equal(calls, 1);
  });

  it('bounds a stalled webhook so an overlapping repeat is released and posts', async () => {
    let calls = 0;
    const signals: (AbortSignal | undefined)[] = [];
    globalThis.fetch = ((_url: any, init: any) => {
      calls++;
      signals.push(init.signal);
      if (calls === 1) {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        });
      }
      return Promise.resolve(new Response('ok', { status: 200 }));
    }) as typeof fetch;
    const realTimeout = AbortSignal.timeout;
    AbortSignal.timeout = ((ms: number) => realTimeout.call(AbortSignal, Math.min(ms, 30))) as typeof AbortSignal.timeout;
    try {
      const l = lead({ email: 'dup0d@gmail.com', message: 'Stalled webhook' });
      const results = await Promise.all([sendToSlack(l, URL, T0), sendToSlack(l, URL, T0)]);
      assert.equal(calls, 2);
      assert.ok(signals[0] instanceof AbortSignal);
      assert.deepEqual(results, [false, true]);
    } finally {
      AbortSignal.timeout = realTimeout;
    }
  });

  it('posts once when identical submissions overlap before the first post returns', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    const l = lead({ email: 'dup0@gmail.com', message: 'Overlapping' });
    await Promise.all([sendToSlack(l, URL, T0), sendToSlack(l, URL, T0), sendToSlack(l, URL, T0)]);
    assert.equal(calls, 1);
  });

  it('an overlapping repeat posts itself when the first post fails, and is not counted as delivered meanwhile', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      const mine = calls;
      await new Promise((r) => setTimeout(r, 20));
      return mine === 1 ? new Response('nope', { status: 500 }) : new Response('ok', { status: 200 });
    }) as typeof fetch;
    const l = lead({ email: 'dup0b@gmail.com', message: 'Overlap then failure' });
    const results = await Promise.all([sendToSlack(l, URL, T0), sendToSlack(l, URL, T0)]);
    assert.equal(calls, 2);
    assert.deepEqual(results, [false, true]);
  });

  it('treats case, spacing and whitespace differences as the same message', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'dup2@gmail.com', message: 'Hello   there\n friend' }), URL, T0);
    await sendToSlack(lead({ email: ' DUP2@GMail.com ', message: ' hello there friend ' }), URL, T0 + 1);
    assert.equal(bodies.length, 1);
  });

  it('posts a different message from the same email', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'dup3@gmail.com', message: 'First note' }), URL, T0);
    await sendToSlack(lead({ email: 'dup3@gmail.com', message: 'A different note' }), URL, T0 + 1);
    assert.equal(bodies.length, 2);
  });

  it('posts the same message from a different email', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'dup4a@gmail.com', message: 'Same words' }), URL, T0);
    await sendToSlack(lead({ email: 'dup4b@gmail.com', message: 'Same words' }), URL, T0 + 1);
    assert.equal(bodies.length, 2);
  });

  it('never treats an empty message as a repeat', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'dup5@gmail.com' }), URL, T0);
    await sendToSlack(lead({ email: 'dup5@gmail.com', message: '   ' }), URL, T0 + 1);
    await sendToSlack(lead({ email: 'dup5@gmail.com' }), URL, T0 + 2);
    assert.equal(bodies.length, 3);
  });

  it('posts again once seven days have passed', async () => {
    const { bodies } = captureSlack();
    const l = lead({ email: 'dup6@gmail.com', message: 'Still here' });
    await sendToSlack(l, URL, T0);
    await sendToSlack(l, URL, T0 + 7 * DAY - 1000);
    assert.equal(bodies.length, 1);
    await sendToSlack(l, URL, T0 + 7 * DAY);
    assert.equal(bodies.length, 2);
  });

  it('does not remember a post Slack refused, so the next one is tried', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return calls === 1 ? new Response('nope', { status: 500 }) : new Response('ok', { status: 200 });
    }) as typeof fetch;
    const l = lead({ email: 'dup7@gmail.com', message: 'Retry me' });
    assert.equal(await sendToSlack(l, URL, T0), false);
    assert.equal(await sendToSlack(l, URL, T0 + 1), true);
    assert.equal(calls, 2);
  });
});

describe('solicitation labeling', () => {
  it('labels the loan pitch and keeps every field', () => {
    const l = lead({
      email: 'pitch@gmail.com',
      name: 'Pat Pitch',
      phone: '+15555550100',
      message: HEY_LENDING,
    });
    assert.equal(isLikelySolicitation(HEY_LENDING), true);
    const payload = buildSlackPayload(l, true);
    assert.equal(payload.blocks[0].text.text, 'Possible Solicitation');
    const rendered = JSON.stringify(payload);
    for (const v of ['Pat Pitch', 'pitch@gmail.com', '+15555550100', 'quick call this week']) {
      assert.ok(rendered.includes(v), `missing ${v}`);
    }
  });

  it('never carries a channel mention or urgency styling on a labeled post', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'pitch2@gmail.com', message: HEY_LENDING }), URL, T0);
    assert.equal(bodies.length, 1);
    const sent = JSON.stringify(bodies[0]);
    assert.ok(!sent.includes('<!here>'));
    assert.ok(!sent.includes('🚨'));
    assert.ok(!sent.includes('🎯'));
    assert.ok(sent.includes('Possible Solicitation'));
  });

  it('escapes Slack control syntax typed into any field, so a labeled post cannot alert', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(
      lead({
        email: 'pitch3@gmail.com',
        name: '<!here> Pat',
        company: '<!channel> Co',
        message: `${HEY_LENDING} <!here> & <@U123>`,
      }),
      URL,
      T0
    );
    const sent = JSON.stringify(bodies[0]);
    assert.ok(!sent.includes('<!here>'));
    assert.ok(!sent.includes('<!channel>'));
    assert.ok(!sent.includes('<@U123>'));
    assert.ok(sent.includes('&lt;!here&gt;'));
    assert.ok(sent.includes('&amp;'));
  });

  it('keeps the normal alert for an unlabeled lead', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'real@gmail.com', message: 'I breed Labradors.' }), URL, T0);
    assert.ok(bodies[0].text.startsWith('<!here> 🚨 New Lead Submitted'));
    assert.equal(bodies[0].blocks[0].text.text, '🎯 New Lead Submitted!');
  });

  it('does not label a breeder who mentions funding or payment plans', () => {
    const msgs = [
      'Do you offer payment plans or financing so buyers can reserve a litter? We have a waitlist.',
      'We are a small kennel looking for business financing options for our breeding program, rates as low as possible please.',
      'Can we set up a quick call this week about moving our puppy records over?',
      'I run a cattery and need funding within 24 hours for a vet bill, any advice?',
    ];
    for (const m of msgs) assert.equal(isLikelySolicitation(m), false, m);
  });

  it('does not label a short or empty message, or a plain question', () => {
    for (const m of [undefined, '', '   ', 'Hello', 'Is this live yet?', 'Open to a quick call this week?']) {
      assert.equal(isLikelySolicitation(m), false, String(m));
    }
  });

  it('labels other plain vendor pitches', () => {
    assert.equal(
      isLikelySolicitation('We specialize in SEO and link building for software companies like BreederHQ.'),
      true
    );
    assert.equal(
      isLikelySolicitation('Our team can provide web design and mobile app development at low cost.'),
      true
    );
  });

  it('does not label a bare service word without an offer of it', () => {
    assert.equal(isLikelySolicitation('Does your site help with SEO for my own website?'), false);
  });

  it('labels both HeyLending pitches', () => {
    assert.equal(isLikelySolicitation(HEY_LENDING_2), true);
    assert.equal(isLikelySolicitation(HEY_LENDING), true);
  });

  it('labels each wider pitch phrase on its own', () => {
    for (const m of [
      'Pre-approved for $10k-$500k today.',
      'Our rate is 1.5% monthly with no hidden fees.',
      'We can help fund your growth this year.',
      'You may qualify for $250,000 with one application.',
      'Companies like yours can hop on a call with us.',
      'Startups like BreederHQ: just reply and we will send details.',
    ]) {
      assert.equal(isLikelySolicitation(m), true, m);
    }
  });

  it('does not label breeders or plain questions that brush the wider phrases', () => {
    for (const m of [
      'Could I set up a payment plan of 5% per month for a puppy?',
      'Can you walk me through pricing?',
      'Do you offer discounts for businesses like ours?',
      'Deposits of $200-$500 per litter, is that supported on the waitlist?',
      'We charge $50 to $75 for the visit. Does the app handle that?',
      'Do businesses like yours have time to talk this week?',
    ]) {
      assert.equal(isLikelySolicitation(m), false, m);
    }
  });
});

describe('quiet company domains', () => {
  it('skips a later sender from a domain that sent a labeled pitch', async () => {
    const { bodies } = captureSlack();
    const first = await sendToSlack(lead({ email: 'someone@heylending.com', message: HEY_LENDING }), URL, T0);
    assert.equal(first, true);
    assert.ok(JSON.stringify(bodies[0]).includes('Possible Solicitation'));
    const second = await sendToSlack(
      lead({ email: 'Daniela@HeyLending.com', name: 'Daniela Brown', message: HEY_LENDING_2 }),
      URL,
      T0 + DAY
    );
    assert.equal(second, false);
    assert.equal(bodies.length, 1);
  });

  it('forgets the domain after ninety days', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'a@forgetful.example', message: HEY_LENDING }), URL, T0);
    await sendToSlack(lead({ email: 'b@forgetful.example', message: HEY_LENDING_2 }), URL, T0 + 91 * DAY);
    assert.equal(bodies.length, 2);
  });

  it('never lets a free mail provider quiet later senders', async () => {
    const { bodies } = captureSlack();
    for (const d of ['gmail.com', 'GMAIL.com', 'yahoo.com', 'outlook.com', 'comcast.net']) {
      await sendToSlack(lead({ email: `pitch@${d}`, message: HEY_LENDING }), URL, T0);
    }
    const before = bodies.length;
    await sendToSlack(lead({ email: 'someone.else@gmail.com', message: 'Is the founders waitlist open?' }), URL, T0);
    await sendToSlack(lead({ email: 'another@gmail.com', message: HEY_LENDING_2 }), URL, T0 + 1);
    assert.equal(bodies.length, before + 2);
  });

  it('still posts a breeder writing from a remembered domain', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'x@pitchco.example', message: HEY_LENDING }), URL, T0);
    await sendToSlack(
      lead({ email: 'owner@pitchco.example', message: 'I run a kennel and want to join the waitlist.' }),
      URL,
      T0 + 1000
    );
    assert.equal(bodies.length, 2);
    assert.ok(bodies[1].text.startsWith('<!here>'));
  });

  it('never records the domain of an unlabeled first post', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'x@honest.example', message: 'Is this live yet?' }), URL, T0);
    await sendToSlack(lead({ email: 'y@honest.example', message: 'Another plain note.' }), URL, T0 + 1000);
    assert.equal(bodies.length, 2);
  });

  it('posts once when distinct senders from one new domain overlap', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return new Response('ok', { status: 200 });
    }) as typeof fetch;
    const results = await Promise.all([
      sendToSlack(lead({ email: 'a@burst.example', message: HEY_LENDING }), URL, T0),
      sendToSlack(lead({ email: 'b@burst.example', message: HEY_LENDING_2 }), URL, T0),
      sendToSlack(lead({ email: 'c@burst.example', message: HEY_LENDING }), URL, T0),
    ]);
    assert.equal(calls, 1);
    assert.deepEqual(results, [true, false, false]);
  });

  it('lets the next sender post when the in-flight labeled post fails', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return new Response('no', { status: calls === 1 ? 500 : 200 });
    }) as typeof fetch;
    const results = await Promise.all([
      sendToSlack(lead({ email: 'a@burstfail.example', message: HEY_LENDING }), URL, T0),
      sendToSlack(lead({ email: 'b@burstfail.example', message: HEY_LENDING_2 }), URL, T0),
    ]);
    assert.equal(calls, 2);
    assert.deepEqual(results, [false, true]);
  });

  it('does not record the domain when Slack refused the labeled post', async () => {
    globalThis.fetch = (async () => new Response('no', { status: 500 })) as typeof fetch;
    await sendToSlack(lead({ email: 'x@refused.example', message: HEY_LENDING }), URL, T0);
    const { bodies } = captureSlack();
    await sendToSlack(lead({ email: 'y@refused.example', message: HEY_LENDING_2 }), URL, T0 + 1000);
    assert.equal(bodies.length, 1);
  });
});

describe('wider pitch labeling', () => {
  // Invented messages in the shape of real approaches.
  it('labels approaches to sell to, invest in or work for us', () => {
    for (const m of [
      'A digital helper for your site. If it isn\u2019t for you, say \u201cnot interested\u201d and I won\u2019t write again.',
      'Would this suit you? And if it is not for you, just tell us and we will not contact you again.',
      'My colleagues and I are keen on backing software companies. Who should I ask?',
      'P.S. asking because our group would like to invest in niche SaaS businesses.',
      'Our family office is looking for one software company to partner with this year.',
      'I would love to help your team ship faster as a remote contractor. I am a senior QA engineer.',
      'Could I work with you as a freelance developer?',
      'My CV is available on request.',
      'We make short animated videos for software teams that post on social media.',
      'We provide verified B2B contact data for agencies.',
      'We license de-identified business data for research.',
      'I do capterra reviews at a low price to lift your reputation.',
      'We help companies like yours: our AI sales assistant replies in seconds.',
    ]) {
      assert.equal(isLikelySolicitation(m), true, m);
    }
  });

  it('does not label enquiries that use half of a pitch', () => {
    for (const m of [
      'I hired a freelancer to build my website and it never worked. Can you replace it?',
      'Our club is looking for a software company to partner with on membership.',
      'I am a photographer and would love to work with you as a freelance contributor.',
      'Do you post reviews on Trustpilot? I wanted to read some before signing up.',
      'Do you offer an AI assistant for businesses like mine?',
      'I make videos for my own social media and want help with marketing.',
      'If you are not interested in my feature idea that is fine.',
      'I have used other software companies and want to go back to tech companies that answer the phone.',
      'My kennel would like to invest in software companies, is that you?',
      'Can you market my puppies? A freelancer did my website and reviews.',
    ]) {
      assert.equal(isLikelySolicitation(m), false, m);
    }
  });
});

describe('investor and acquisition labeling', () => {
  // Invented senders and wording.
  it('labels investors and acquirers, including one that names our product', () => {
    for (const m of [
      'I am with Larkspur Holdings, a family office that backs and buys software businesses. BreederHQ looks like a strong fit.',
      'We are a private equity firm that backs software, and your breeding software looks like a fit.',
      'Our search fund hopes to acquire and operate one software company, and yours could be a good fit for us.',
      'Tallgrass is an investment group. We invest in profitable, founder-led SaaS companies. Would you be open to a call?',
      'Would you be open to an acquisition?',
      'Are you interested in selling your company?',
      'We would like to invest in BreederHQ. Who handles that?',
      'I am interested in acquiring your business.',
      'Our fund buys vertical software companies, and software for dog breeders fits our thesis.',
    ]) {
      assert.equal(isLikelySolicitation(m), true, m);
    }
  });

  it('does not label ordinary enquiries that share a word with one', () => {
    for (const m of [
      'I run a family business and want to know if BreederHQ is a good fit.',
      'We invest in health testing and want it on record.',
      'I\u2019m looking to buy a puppy.',
      'Is the software a good fit for my kennel?',
      'I acquired a new stud last month.',
      'Is the software a good fit for us? We are a small family business.',
      'Do you have investors, or is BreederHQ self-funded?',
      'I work in private equity and wonder whether BreederHQ looks like a good fit for my hobby.',
      'I would like to buy your Business plan.',
      'I want to buy your business management software. Can I import my records?',
      'I am looking to buy BreederHQ software for our office.',
      'I want to buy your company\u2019s software for our farm.',
      'Can I invest in your software for our records?',
      'My breeding software lost my records and I am open to an investment of time to move.',
      'Are you interested in selling your software to clubs?',
      'Our family office manager wants to know about your breeding software for her dogs.',
      'I am a breeder and investor, and your platform caught my eye.',
    ]) {
      assert.equal(isLikelySolicitation(m), false, m);
    }
  });

  it('does not label a customer who works at an investment firm and likes the product', () => {
    for (const m of [
      'Our family office manages our farm. Your breeding software caught our attention. Can we import our records?',
      'I work at a private equity firm and love your software.',
      'We are a family office and BreederHQ caught our eye. Could it work for us?',
      'I am with a venture fund. Your platform looks like a great fit for our farm.',
      'My employer invests in software companies. Your software caught my attention for the ranch.',
      'Our holding company buys businesses. Who can I talk to about importing our records?',
      'Our firm invests in SaaS companies, but I am writing about pricing for my farm.',
      'I am an investor. Would you be open to a call about setting up my account?',
    ]) {
      assert.equal(isLikelySolicitation(m), false, m);
    }
  });
});

describe('purchase enquiries beside the investor rules', () => {
  // Invented wording.
  it('does not label someone asking to buy the product', () => {
    for (const m of [
      'I want to buy BreederHQ to manage my records.',
      'I want to buy BreederHQ.',
      'I would like to buy BreederHQ. Can I pay yearly?',
      'I am looking to buy a software company. Do you offer annual billing?',
      'I am looking to buy a software company. Can I pay yearly?',
      'I would like to buy your business or enterprise tier.',
      'I want to buy your business and add two seats.',
      'We are looking to acquire your company to see whether the software suits us.',
      'Can I invest in BreederHQ? I want to import my records.',
    ]) {
      assert.equal(isLikelySolicitation(m), false, m);
    }
  });

  it('labels a direct ask for the company', () => {
    for (const m of [
      'We acquire and grow vertical software companies. We would love to buy BreederHQ.',
      'I would like to buy your company.',
      'Are you open to selling BreederHQ?',
    ]) {
      assert.equal(isLikelySolicitation(m), true, m);
    }
  });

  it('alerts the channel for a purchase enquiry and leaves the domain loud', async () => {
    const { bodies } = captureSlack();
    const first = await sendToSlack(lead({ email: 'a@buyer.example', message: 'I want to buy BreederHQ.' }), URL, T0);
    assert.equal(first, true);
    assert.ok(bodies[0].text.startsWith('<!here>'));
    const second = await sendToSlack(lead({ email: 'b@buyer.example', message: 'Is this live yet?' }), URL, T0 + 1000);
    assert.equal(second, true);
    assert.equal(bodies.length, 2);
  });
});

describe('domain quieting of a pitch that names our product', () => {
  it('holds a second pitch from the domain while the first is in flight', async () => {
    const pitch = 'We are a private equity firm that backs software, and your breeding software looks like a fit.';
    const realFetch = globalThis.fetch;
    let posts = 0;
    let answer!: (r: Response) => void;
    globalThis.fetch = (async () => {
      posts += 1;
      return new Promise<Response>((resolve) => (answer = resolve));
    }) as typeof fetch;
    try {
      const at = Date.parse('2026-12-25T12:00:00Z');
      const first = sendToSlack(lead({ email: 'a@inflight.example', message: pitch }), URL, at);
      const second = sendToSlack(
        lead({ email: 'b@inflight.example', message: 'Would you be open to an acquisition?' }),
        URL,
        at
      );
      answer(new Response('ok'));
      assert.equal(await first, true);
      assert.equal(await second, false);
      assert.equal(posts, 1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('automated submissions', () => {
  const HEADLESS =
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/150.0.0.0 Safari/537.36';
  const from = (userAgent: string | undefined, over: Partial<EnrichedLead> = {}) =>
    lead({ metadata: { userAgent, timestamp: '2026-11-02T12:00:00Z' }, ...over });

  it('recognizes only a user agent that names an automation tool', () => {
    for (const ua of [HEADLESS, 'Lightpanda/1.0', 'Puppeteer', 'something Playwright/1.4', 'PhantomJS/2.1']) {
      assert.equal(isLikelyAutomated(ua), true, ua);
    }
    for (const ua of [
      undefined,
      '',
      'curl',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 [FBAN/FBIOS]',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
    ]) {
      assert.equal(isLikelyAutomated(ua), false, String(ua));
    }
  });

  it('posts quietly with the label, and shows both labels when both apply', () => {
    const quiet = buildSlackPayload(from(HEADLESS, { message: 'Is this live yet?' }), false);
    assert.equal(quiet.blocks[0].text.text, 'Likely Automated');
    assert.ok(quiet.text.startsWith('Likely Automated\n'));
    assert.ok(!JSON.stringify(quiet).includes('<!here>'));
    const both = buildSlackPayload(from(HEADLESS, { message: HEY_LENDING }), true);
    assert.equal(both.blocks[0].text.text, 'Possible Solicitation / Likely Automated');
  });

  it('labels by user agent alone, whatever the message says', () => {
    const message = 'I breed Labradors and our spring litter is due.';
    const over = { email: 'own@autobreeder.example', name: 'Pat Sample', message };
    assert.equal(isLikelySolicitation(message), false);

    const automated = buildSlackPayload(from(HEADLESS, over), false);
    assert.equal(automated.blocks[0].text.text, 'Likely Automated');
    const rendered = JSON.stringify(automated);
    assert.ok(!rendered.includes('<!here>'));
    assert.ok(!rendered.includes('Possible Solicitation'));
    for (const v of ['Pat Sample', 'own@autobreeder.example', message]) {
      assert.ok(rendered.includes(v), `missing ${v}`);
    }

    const ordinary = buildSlackPayload(from('Mozilla/5.0', over), false);
    assert.ok(ordinary.text.startsWith('<!here>'));
    assert.ok(!JSON.stringify(ordinary).includes('Likely Automated'));
  });

  it('shows the labels in the alert email, and none on an ordinary lead', () => {
    const both = buildLeadAlertHtml(from(HEADLESS, { message: HEY_LENDING }), undefined);
    assert.ok(both.includes('<strong>Possible Solicitation / Likely Automated</strong>'));
    const plain = buildLeadAlertHtml(from('Mozilla/5.0', { message: 'I breed Labradors.' }), undefined);
    assert.ok(!plain.includes('Possible Solicitation'));
    assert.ok(!plain.includes('Likely Automated'));
  });

  it('never quiets a company domain on the user agent alone', async () => {
    const { bodies } = captureSlack();
    await sendToSlack(from(HEADLESS, { email: 'a@autoco.example', message: 'Is this live yet?' }), URL, T0);
    await sendToSlack(lead({ email: 'b@autoco.example', message: 'Another plain note.' }), URL, T0 + 1000);
    assert.equal(bodies.length, 2);
    assert.ok(bodies[1].text.startsWith('<!here>'));
  });
});
