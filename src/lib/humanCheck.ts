/**
 * Browser side of the contact form's "are you a person" check (Cloudflare
 * Turnstile). One instance per form.
 *
 * Nothing here may stop a person from sending: a blocked or broken script, a
 * slow check or a failed one all end with the form sending without a result,
 * which the server accepts and marks. The one exception is a check that is
 * waiting for the visitor to act, which the form says out loud.
 */

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** How long a press of Send waits for a check that is still running. */
export const SOLVE_WAIT_MS = 4_000;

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
  let interacting = false;
  let wake: (() => void) | null = null;

  function changed() {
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
          theme: 'dark',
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

  // Fetched only once the visitor touches the form.
  form.addEventListener('focusin', start, { once: true });
  form.addEventListener('pointerdown', start, { once: true });

  return {
    async forSubmit() {
      note?.classList.add('hidden');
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
      const needsVisitor = !token && interacting;
      if (needsVisitor) note?.classList.remove('hidden');
      return { token, needsVisitor };
    },
    reset() {
      token = '';
      failed = false;
      try {
        if (api && widgetId !== null) api.reset(widgetId);
      } catch {
        /* the next send goes without a result */
      }
    },
  };
}
