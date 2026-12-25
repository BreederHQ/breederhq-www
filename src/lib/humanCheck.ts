/**
 * Browser side of the "are you a person" check (Cloudflare Turnstile) on the
 * contact form and the breed club form. One instance per form.
 *
 * The server refuses a message with no result, so the form does not send one.
 * A blocked or broken script, a failed check or one still running after the
 * wait leaves everything typed in place with HUMAN_CHECK_MESSAGE, and the next
 * press of Send tries the check again, restarting a widget that never answered. A check waiting for the visitor to act
 * has its own note on the form.
 */

/** Shown by the form, and returned by /api/contact when it refuses on the check. */
export const HUMAN_CHECK_MESSAGE =
  "The check that keeps out spam didn't finish, so your message has not been sent. Please try again, or turn off your ad blocker for this page. You can also email support@breederhq.com.";

// Generous: the server posts to other services before it answers.
export const SEND_WAIT_MS = 30_000;
/** For a send with no answer. The request may have arrived, so it never says it failed. */
export const NO_ANSWER_MESSAGE =
  "We didn't get an answer in time, so we can't tell whether your message reached us. What you typed is still here. Please try again, or email support@breederhq.com.";

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/**
 * How long a press of Send waits for a check that is still running. Long enough
 * for a slow phone connection, because a press that gives up sends nothing.
 */
export const SOLVE_WAIT_MS = 15_000;

interface TurnstileApi {
  render: (container: HTMLElement, options: Record<string, unknown>) => string;
  reset: (widgetId: string) => void;
}

let loading: Promise<TurnstileApi | null> | null = null;

/** Loads the script once per page. Resolves null when it is blocked or broken. */
function loadApi(): Promise<TurnstileApi | null> {
  const w = window as unknown as { turnstile?: TurnstileApi };
  if (w.turnstile) return Promise.resolve(w.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi | null>((resolve) => {
    const script = document.createElement('script');
    const done = () => {
      clearTimeout(expiry);
      script.onload = script.onerror = null;
      if (!w.turnstile) {
        // A later attempt may try again.
        loading = null;
        script.remove();
      }
      resolve(w.turnstile ?? null);
    };
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = done;
    script.onerror = done;
    // A request that stalls fires neither event; give up so a press can retry.
    const expiry = setTimeout(done, SOLVE_WAIT_MS);
    document.head.appendChild(script);
  });
  return loading;
}

export interface HumanCheckResult {
  /** The result to send, or empty when there is none. */
  token: string;
  /** The visitor has to act on the check before sending. */
  needsVisitor: boolean;
}

export interface HumanCheck {
  forSubmit: () => Promise<HumanCheckResult>;
  /** A result is good for one request, so call this after every one. */
  reset: () => void;
}

/** Null when this form carries no check. */
export function createHumanCheck(
  form: HTMLFormElement,
  options: { waitMs?: number; load?: () => Promise<TurnstileApi | null> } = {}
): HumanCheck | null {
  const host = form.querySelector<HTMLElement>('[data-human-check]');
  const siteKey = host?.dataset.sitekey;
  if (!host || !siteKey) return null;

  const note = form.querySelector<HTMLElement>('[data-human-note]');
  const load = options.load ?? loadApi;
  let api: TurnstileApi | null = null;
  let widgetId: string | null = null;
  let starting = false;
  let token = '';
  let failed = false;
  /** A press waited the whole time and the rendered widget said nothing. */
  let stalled = false;
  let interacting = false;
  let wake: (() => void) | null = null;

  function changed() {
    // Any answer, however late, means the widget is alive.
    stalled = false;
    if (token || failed) note?.classList.add('hidden');
    wake?.();
  }

  function fail() {
    token = '';
    interacting = false;
    failed = true;
    changed();
  }

  function start() {
    if (starting || widgetId !== null) return;
    starting = true;
    failed = false;
    load()
      .then((loaded) => {
        starting = false;
        if (!loaded) return fail();
        api = loaded;
        widgetId = loaded.render(host!, {
          sitekey: siteKey,
          theme: host!.dataset.theme || 'dark',
          size: 'flexible',
          appearance: 'interaction-only',
          'response-field': false,
          callback: (value: string) => {
            token = value;
            failed = false;
            interacting = false;
            changed();
          },
          // The widget renews an expired or timed-out check by itself.
          'expired-callback': () => {
            token = '';
          },
          'timeout-callback': () => {
            token = '';
            interacting = false;
          },
          'error-callback': () => {
            fail();
            return true;
          },
          'unsupported-callback': fail,
          'before-interactive-callback': () => {
            interacting = true;
            host!.classList.add('mb-3');
            changed();
          },
          'after-interactive-callback': () => {
            interacting = false;
            host!.classList.remove('mb-3');
          },
        });
      })
      .catch(() => {
        starting = false;
        fail();
      });
  }

  function restart() {
    token = '';
    failed = false;
    stalled = false;
    try {
      if (api && widgetId !== null) api.reset(widgetId);
    } catch {
      /* the next press reports that the check did not finish */
    }
  }

  // Fetched only once the visitor touches the form.
  form.addEventListener('focusin', start, { once: true });
  form.addEventListener('pointerdown', start, { once: true });

  return {
    async forSubmit() {
      note?.classList.add('hidden');
      // A rendered widget that failed or never answered is restarted; start()
      // covers the rest. A result that arrived since the last press is kept.
      if ((failed || stalled) && widgetId !== null) restart();
      start();
      if (!token && !failed && !interacting) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(finish, options.waitMs ?? SOLVE_WAIT_MS);
          function finish() {
            clearTimeout(timer);
            wake = null;
            resolve();
          }
          wake = () => {
            if (token || failed || interacting) finish();
          };
        });
      }
      stalled = !token && !failed && !interacting && widgetId !== null;
      const needsVisitor = !token && interacting;
      if (needsVisitor) note?.classList.remove('hidden');
      return { token, needsVisitor };
    },
    reset: restart,
  };
}
