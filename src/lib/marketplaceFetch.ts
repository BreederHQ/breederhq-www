/**
 * Every build-time marketplace read goes through here.
 *
 * "The API answered: none" and "the API did not answer" are different things.
 * An empty answer is published as an empty state. A read that still gets no
 * answer after its retries FAILS a production deploy, so the last good site
 * stays live instead of being replaced by pages saying there are no listings.
 * Local and preview builds log a warning and continue with the empty state.
 *
 * Vercel sets VERCEL_ENV only while the project exposes system environment
 * variables, so a missing value proves nothing. A build continues only when
 * it is marked preview or development, or is unmarked and not on Linux:
 * Vercel builds on Linux, the development machines do not.
 *
 * MARKETPLACE_BUILD_ALLOW_MISSING=1 lets a production build continue anyway,
 * for an urgent text fix while the API is down. Remove it afterwards: see
 * docs/www/MARKETPLACE-ARCHITECTURE.md in the private breederhq repo.
 *
 * Each URL is read once per build, however many pages ask for it.
 */

export const ALLOW_MISSING_ENV = "MARKETPLACE_BUILD_ALLOW_MISSING";

const ATTEMPTS = 4;
const TIMEOUT_MS = 10_000;
/** Most time one read spends waiting between attempts. */
const WAIT_BUDGET_MS = 90_000;

/** Replaceable so tests do not really wait. */
export const timing = {
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** Replaceable so tests behave the same on every operating system. */
export const host = { platform: process.platform as string };

const answers = new Map<string, Promise<unknown>>();
/** Set once a read has used up its retries: later reads then try only once. */
let apiGaveUp = false;
let warned = false;

export function resetMarketplaceReads(): void {
  answers.clear();
  apiGaveUp = false;
  warned = false;
}

function mayBeProduction(): boolean {
  const env = process.env.VERCEL_ENV;
  if (env === "preview" || env === "development") return false;
  return Boolean(env || process.env.VERCEL) || host.platform === "linux";
}

const mustNotPublish = (): boolean => mayBeProduction() && process.env[ALLOW_MISSING_ENV] !== "1";

/**
 * True when every entry is a record with these non-empty strings. One bad
 * record makes the whole body unusable: dropping it would publish a short or
 * empty section as if it were the real one.
 */
export function areRecords(list: unknown, ...strings: string[]): list is Record<string, unknown>[] {
  return (
    Array.isArray(list) &&
    list.every((r) => r && strings.every((key) => typeof r[key] === "string" && r[key] !== ""))
  );
}

/** A read the build cannot use: throws on a production deploy, warns once elsewhere. */
export function unanswered(reason: string): null {
  if (mustNotPublish()) {
    throw new Error(
      `[marketplace] ${reason}. Failing the production build so the last good site stays live. ` +
        `For an urgent text fix while the API is down, set ${ALLOW_MISSING_ENV}=1.`,
    );
  }
  if (!warned) {
    warned = true;
    console.warn(
      `[marketplace] ${reason}. Continuing with empty marketplace sections; a production deploy would fail here.`,
    );
  }
  return null;
}

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : null;
}

async function request<T>(url: string, isAnswer: (data: T) => boolean): Promise<T | null> {
  const attempts = apiGaveUp ? 1 : ATTEMPTS;
  let waited = 0;
  let problem = "";
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let wait = 1000 * 2 ** (attempt - 1);
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const data = (await res.json()) as T;
        if (data && isAnswer(data)) return data;
        problem = "an unexpected response body";
      } else {
        problem = `HTTP ${res.status}`;
        // Any other 4xx will answer the same way again.
        if (res.status !== 429 && res.status < 500) return unanswered(`${url} answered ${problem}`);
        wait = retryAfterMs(res.headers.get("retry-after")) ?? wait;
      }
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    if (attempt === attempts || waited + wait > WAIT_BUDGET_MS) break;
    waited += wait;
    await timing.sleep(wait);
  }
  apiGaveUp = true;
  return unanswered(`No answer from ${url} (${problem})`);
}

/**
 * GET a marketplace JSON endpoint. `isAnswer` says whether the body is a real
 * answer (an empty list is one). Resolves null only when a build is allowed to
 * continue without the data.
 */
export function readMarketplace<T>(url: string, isAnswer: (data: T) => boolean): Promise<T | null> {
  let answer = answers.get(url) as Promise<T | null> | undefined;
  if (!answer) {
    if (answers.size === 0 && mustNotPublish()) {
      console.log(
        `[marketplace] production build: a read that gets no answer fails the build (VERCEL_ENV=${process.env.VERCEL_ENV || "not set"}).`,
      );
    }
    answer = request(url, isAnswer);
    answers.set(url, answer);
  }
  return answer;
}
