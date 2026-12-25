/**
 * No human check result, no message: the endpoint, and the form's own script
 * run against a page where the Cloudflare script is blocked and then loads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { HUMAN_CHECK_MESSAGE, SOLVE_WAIT_MS } from '../src/lib/humanCheck.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The endpoint with `import.meta.env` filled in, as the Astro build fills it. */
async function endpoint(env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'bhq-contact-'));
  try {
    const outfile = join(dir, 'contact.mjs');
    await build({
      entryPoints: [join(ROOT, 'src/pages/api/contact.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile,
      define: { 'import.meta.env': JSON.stringify(env) },
      logLevel: 'silent',
    });
    return (await import(pathToFileURL(outfile).href)).POST as (ctx: { request: Request }) => Promise<Response>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const KEYS = { PUBLIC_TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' };
const SLACK = 'https://hooks.example/slack';

async function send(env: Record<string, string>, fields: Record<string, unknown>) {
  const POST = await endpoint({ SLACK_WEBHOOK_URL: SLACK, ...env });
  const calls: { url: string; body: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init: any) => {
    calls.push({ url: String(url), body: String(init?.body) });
    // Cloudflare is unreachable in every case here.
    if (String(url).includes('challenges.cloudflare.com')) throw new TypeError('fetch failed');
    return new Response('ok');
  }) as typeof fetch;
  try {
    const response = await POST({
      request: new Request('https://www.breederhq.com/api/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Pat Example', email: 'pat@example.com', message: 'Hello there.', ...fields }),
      }),
    });
    return { status: response.status, body: await response.json(), calls };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('the endpoint refuses a message with no result and records nothing', async () => {
  for (const human_check of [undefined, '', 7]) {
    const r = await send(KEYS, { source: 'contact_page', human_check });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'human_check');
    assert.equal(r.body.error, HUMAN_CHECK_MESSAGE);
    assert.deepEqual(r.calls, []);
  }
});

test('a result Cloudflare cannot judge is accepted and labeled', async () => {
  const r = await send(KEYS, { source: 'contact_page', human_check: 'result' });
  assert.equal(r.status, 200);
  assert.match(r.calls.find((c) => c.url === SLACK)!.body, /Human Check Not Completed/);
});

test('exempt forms, and a site without both keys, need no result', async () => {
  for (const [env, source] of [
    [KEYS, 'breed_club_landing'],
    [{ PUBLIC_TURNSTILE_SITE_KEY: 'site' }, 'contact_page'],
    [{ TURNSTILE_SECRET_KEY: 'secret' }, 'contact_page'],
  ] as const) {
    const r = await send(env, { source });
    assert.equal(r.status, 200, source);
    assert.doesNotMatch(r.calls.find((c) => c.url === SLACK)!.body, /Human Check/);
  }
});

/** The form's own script on a page whose requests are answered by `answer`. */
async function formPage(answer: (init: any) => Promise<unknown>) {
  const source = readFileSync(join(ROOT, 'src/components/ContactForm.astro'), 'utf8');
  const script = /<script>\r?\n([\s\S]*?)<\/script>/.exec(source)![1];
  const bundle = await build({
    stdin: { contents: script, resolveDir: join(ROOT, 'src/components'), loader: 'ts' },
    bundle: true,
    format: 'iife',
    write: false,
    define: { 'import.meta.env': '{}' },
    logLevel: 'silent',
  });

  const dom = new JSDOM(
    `<!doctype html><body>
      <form id="contact-form" data-source="contact_page">
        <input name="name" data-validate="name">
        <input name="email" data-validate="email">
        <textarea name="message"></textarea>
        <div data-human-check data-sitekey="site"></div>
        <p data-human-note class="hidden"></p>
        <button type="submit">Send</button>
        <div id="contact-form-status" class="hidden">
          <div class="success-message hidden"></div>
          <div class="error-message hidden"><p>Something went wrong.</p></div>
        </div>
      </form>
    </body>`,
    { url: 'https://www.breederhq.com/contact', runScripts: 'outside-only' },
  );
  const window = dom.window as any;
  const posts: any[] = [];
  window.fetch = async (_url: string, init: any) => {
    posts.push(JSON.parse(init.body));
    return answer(init);
  };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.console.error = () => {};
  window.eval(bundle.outputFiles[0].text);

  const doc = window.document as Document;
  const form = doc.querySelector('form')!;
  const field = (name: string) => form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  field('name').value = 'Pat Example';
  field('email').value = 'pat@example.com';
  field('message').value = 'Hello there.';
  const button = form.querySelector('button')!;
  const error = doc.querySelector('.error-message')!;
  const press = () => form.dispatchEvent(new window.Event('submit', { cancelable: true }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const scripts = () => doc.querySelectorAll<HTMLScriptElement>('script[src*="turnstile"]');

  return { dom, window, posts, field, button, error, press, settle, scripts };
}

const accepted = async () => ({ json: async () => ({ success: true }) });

/** A check that renders at once and answers only when the test makes it. */
function fakeWidget(window: any) {
  const widget = { options: undefined as any, resets: 0 };
  window.turnstile = {
    render: (_el: unknown, o: any) => {
      widget.options = o;
      return 'w1';
    },
    reset: () => {
      widget.resets += 1;
    },
  };
  return widget;
}

test('a widget that never answers is restarted by the next press', async () => {
  const { dom, window, posts, button, press, settle } = await formPage(accepted);
  const widget = fakeWidget(window);
  const realSetTimeout = window.setTimeout;
  window.setTimeout = (fn: () => void, delay: number) =>
    realSetTimeout.call(window, fn, delay === SOLVE_WAIT_MS ? 0 : delay);

  press();
  await settle();
  assert.equal(widget.resets, 0);
  assert.equal(posts.length, 0);
  assert.equal(button.disabled, false);

  press();
  assert.equal(widget.resets, 1);
  await settle();
  press();
  assert.equal(widget.resets, 2, 'every retry is a real retry');
  await settle();

  // A late answer is kept for the next press, which must not throw it away.
  widget.options.callback('late');
  window.setTimeout = realSetTimeout;
  press();
  await settle();
  assert.equal(widget.resets, 3, 'the one further reset is the one after sending');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].human_check, 'late');
  dom.window.close();
});

test('a request with no answer unlocks the form and does not claim it failed', async () => {
  for (const stall of ['headers', 'body']) {
    const page = await formPage(async (init) => {
      const aborted = () =>
        new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      return stall === 'headers' ? aborted() : { json: aborted };
    });
    const { window, posts, press, settle, button, error, field } = page;
    const widget = fakeWidget(window);
    let giveUp!: () => void;
    const realSetTimeout = window.setTimeout;
    window.setTimeout = (fn: () => void, delay: number) => {
      if (delay !== 30_000) return realSetTimeout.call(window, fn, delay);
      giveUp = fn;
      return 0;
    };

    press();
    await settle();
    widget.options.callback('result');
    await settle();
    assert.equal(posts.length, 1, stall);
    assert.equal(field('message').readOnly, true);
    press();
    await settle();
    assert.equal(posts.length, 1, 'a second press while one is in flight sends nothing');

    giveUp();
    await settle();
    assert.equal(field('message').readOnly, false, stall);
    assert.equal(field('message').value, 'Hello there.');
    assert.equal(button.disabled, false);
    assert.equal(error.classList.contains('hidden'), false);
    assert.match(error.textContent!, /can't tell whether your message reached us/);
    assert.equal(widget.resets, 1, 'the used result is dropped');

    press();
    widget.options.callback('second');
    await settle();
    assert.equal(posts.length, 2);
    assert.equal(posts[1].human_check, 'second');
    assert.equal(posts[1].submission_key, posts[0].submission_key);
    page.dom.window.close();
  }
});

test('the form keeps what was typed when the check is blocked, and Send retries it', async () => {
  const { dom, window, posts, field, button, error, press, settle, scripts } = await formPage(accepted);

  press();
  assert.equal(button.disabled, true, 'the button shows it is working');
  assert.equal(field('message').readOnly, true, 'no edit can be lost while it works');
  assert.equal(scripts().length, 1);
  scripts()[0].onerror!(new window.Event('error'));
  await settle();

  assert.equal(posts.length, 0);
  assert.equal(error.classList.contains('hidden'), false);
  assert.equal(error.textContent!.trim(), HUMAN_CHECK_MESSAGE);
  assert.equal(field('message').value, 'Hello there.');
  assert.equal(button.disabled, false);
  assert.equal(field('message').readOnly, false);

  // A request that stalls fires neither event: the deadline drops it, and the
  // next press asks again.
  const realSetTimeout = window.setTimeout;
  window.setTimeout = (fn: () => void) => realSetTimeout.call(window, fn, 0);
  press();
  const stalled = scripts()[0];
  await settle();
  window.setTimeout = realSetTimeout;
  assert.equal(stalled.isConnected, false);
  assert.equal(posts.length, 0);

  press();
  assert.equal(scripts().length, 1, 'a fresh script tag replaces the failed one');
  assert.notEqual(scripts()[0], stalled);
  let options: any;
  let resets = 0;
  window.turnstile = {
    render: (_el: unknown, o: any) => {
      options = o;
      return 'w1';
    },
    reset: () => {
      resets += 1;
    },
  };
  scripts()[0].onload!(new window.Event('load'));
  await settle();
  // The rendered widget fails: still nothing sent.
  options['error-callback']();
  await settle();
  assert.equal(posts.length, 0);
  assert.equal(error.textContent!.trim(), HUMAN_CHECK_MESSAGE);

  press();
  assert.equal(resets >= 1, true, 'the failed widget is restarted');
  options.callback('result');
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].human_check, 'result');
  assert.equal(posts[0].message, 'Hello there.');
  dom.window.close();
});
