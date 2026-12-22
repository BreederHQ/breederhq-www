/**
 * Server side of the Cloudflare Turnstile check on the contact form.
 *
 * The check must never lose a real person's message, so only a definite "no"
 * from Cloudflare about this visitor refuses a submission. A missing answer
 * (blocked widget, Cloudflare down or slow, a misconfigured key) is `unchecked`:
 * the submission is accepted and marked for the team.
 *
 * The token is never logged.
 */

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** How long a submission waits for Cloudflare, covering the request and its body. */
const VERIFY_TIMEOUT_MS = 4_000;

/** Cloudflare's documented maximum token length. */
const TOKEN_MAX_LENGTH = 2048;

/** The hostnames the widget is served on. */
const ALLOWED_HOSTNAMES: ReadonlySet<string> = new Set(['breederhq.com', 'www.breederhq.com']);

/**
 * The error codes that fault the visitor's token. Every other code faults our
 * request or Cloudflare itself (a wrong secret, an internal error).
 */
const TOKEN_FAULTS: ReadonlySet<string> = new Set(['invalid-input-response', 'timeout-or-duplicate']);

/** Forms that carry no widget, so they are neither checked nor marked. */
const EXEMPT_SOURCES: ReadonlySet<string> = new Set(['launch_waitlist', 'breed_club_landing']);

export interface TurnstileConfig {
  siteKey?: string;
  secretKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  allowedHostnames?: ReadonlySet<string>;
}

/** `skipped`: the check is off, or this form does not carry it. */
export type HumanCheckOutcome = 'skipped' | 'passed' | 'rejected' | 'unchecked';

export async function checkHuman(
  input: { source: string; token: unknown; remoteIp?: string },
  config: TurnstileConfig
): Promise<HumanCheckOutcome> {
  const secret = config.secretKey?.trim();
  if (!config.siteKey?.trim() || !secret || EXEMPT_SOURCES.has(input.source)) return 'skipped';

  const { token } = input;
  if (typeof token !== 'string' || token === '') return 'unchecked';
  if (token.length > TOKEN_MAX_LENGTH) return 'rejected';

  const form = new URLSearchParams({ secret, response: token });
  if (input.remoteIp) form.set('remoteip', input.remoteIp);

  let data: unknown;
  try {
    const response = await (config.fetch ?? fetch)(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(config.timeoutMs ?? VERIFY_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`Human check unavailable: Cloudflare answered ${response.status}`);
      return 'unchecked';
    }
    data = await response.json();
  } catch {
    console.error('Human check unavailable: no usable answer from Cloudflare');
    return 'unchecked';
  }

  const body = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const codes = Array.isArray(body['error-codes']) ? body['error-codes'].map(String) : [];

  if (body.success === true) {
    if (typeof body.hostname !== 'string' || !body.hostname) return 'unchecked';
    const hosts = config.allowedHostnames ?? ALLOWED_HOSTNAMES;
    return hosts.has(body.hostname.toLowerCase()) ? 'passed' : 'rejected';
  }
  if (body.success === false && codes.some((c) => TOKEN_FAULTS.has(c))) return 'rejected';

  console.error(`Human check unavailable: ${codes.slice(0, 5).join(',') || 'unreadable answer'}`);
  return 'unchecked';
}
