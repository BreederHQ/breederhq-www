import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  ALLOW_MISSING_ENV,
  host,
  readMarketplace,
  resetMarketplaceReads,
  timing,
} from "../src/lib/marketplaceFetch";
import { fetchBreedPages, fetchBreeders } from "../src/lib/marketplaceData";
import {
  fetchAllListingsForCategory,
  fetchFacilityListings,
  fetchServiceListings,
  resetListings,
} from "../src/lib/marketplaceListings";

type Item = { id: number; slug: string; title: string; category: string; city: string | null; state: string | null };
const item = (id: number, category: string, city: string | null = null, state: string | null = null): Item => ({
  id,
  slug: `s${id}`,
  title: `t${id}`,
  category,
  city,
  state,
});

const original = { fetch: globalThis.fetch, sleep: timing.sleep, warn: console.warn, log: console.log, platform: host.platform };
const vercel = process.env.VERCEL;
let calls: URL[] = [];
let waits: number[] = [];

function answer(handler: (url: URL, call: number) => Response) {
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input));
    calls.push(url);
    return handler(url, calls.length);
  }) as typeof fetch;
}

const catalog = (items: Item[]) =>
  answer((url) => {
    const page = Number(url.searchParams.get("page"));
    return Response.json({ items: items.slice((page - 1) * 50, page * 50), total: items.length });
  });

const down = () => answer(() => new Response("", { status: 503 }));

beforeEach(() => {
  calls = [];
  waits = [];
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL;
  delete process.env[ALLOW_MISSING_ENV];
  host.platform = "win32";
  timing.sleep = async (ms) => void waits.push(ms);
  console.warn = () => {};
  console.log = () => {};
  resetMarketplaceReads();
  resetListings();
});

afterEach(() => {
  globalThis.fetch = original.fetch;
  timing.sleep = original.sleep;
  console.warn = original.warn;
  console.log = original.log;
  host.platform = original.platform;
  if (vercel !== undefined) process.env.VERCEL = vercel;
  else delete process.env.VERCEL;
  delete process.env.VERCEL_ENV;
  delete process.env[ALLOW_MISSING_ENV];
});

test("filters as the API does: category equal, city and state contain, any case", async () => {
  catalog([
    item(1, "TRANSPORT", "Nacogdoches", "TX"),
    item(2, "transport", "Sanger", "Texas"),
    item(3, "transport"),
    item(4, "farrier", "Lexington", "KY"),
    item(5, "private_dog_park", "North Austin", "tx"),
    item(6, "boarding_facility", "Austin", "TX"),
  ]);
  const ids = (r: { items: { id: number }[] }) => r.items.map((i) => i.id);
  assert.deepEqual(ids(await fetchServiceListings("transport")), [1, 2, 3]);
  assert.deepEqual(ids(await fetchServiceListings("transport", { state: "Texas" })), [1]);
  assert.deepEqual(ids(await fetchServiceListings("transport", { city: "sanger" })), [2]);
  assert.deepEqual(ids(await fetchServiceListings("farriers", { state: "Kentucky" })), [4]);
  assert.deepEqual(ids(await fetchFacilityListings("dog-parks", { city: "Austin", state: "TX" })), [5]);
  assert.deepEqual(ids(await fetchServiceListings("boarding")), []);
  const limited = await fetchServiceListings("transport", {}, 2);
  assert.deepEqual([ids(limited), limited.total], [[1, 2], 3]);
});

test("many pages share one paged read of the listings", async () => {
  catalog(Array.from({ length: 120 }, (_, i) => item(i + 1, i % 2 ? "grooming" : "transport")));
  const [a, b, c] = await Promise.all([
    fetchServiceListings("grooming"),
    fetchServiceListings("transport", { state: "KY" }),
    fetchAllListingsForCategory("transport"),
  ]);
  await fetchFacilityListings("equine");
  assert.deepEqual([a.total, b.total, c.length], [60, 0, 60]);
  assert.deepEqual(calls.map((u) => u.searchParams.get("page")), ["1", "2", "3"]);
  assert.ok(calls.every((u) => !u.searchParams.has("category")));
});

test("a 429 is retried after the Retry-After it names", async () => {
  process.env.VERCEL_ENV = "production";
  answer((_url, call) =>
    call === 1
      ? new Response("", { status: 429, headers: { "Retry-After": "7" } })
      : Response.json({ items: [], total: 0 }),
  );
  assert.equal((await fetchServiceListings("grooming")).total, 0);
  assert.deepEqual([calls.length, waits], [2, [7000]]);
});

test("a Retry-After longer than the wait budget gives up at once", async () => {
  process.env.VERCEL_ENV = "production";
  answer(() => new Response("", { status: 429, headers: { "Retry-After": "3600" } }));
  await assert.rejects(fetchServiceListings("grooming"), /HTTP 429/);
  assert.deepEqual([calls.length, waits], [1, []]);
});

test("a genuine empty answer passes a production build", async () => {
  process.env.VERCEL_ENV = "production";
  catalog([]);
  assert.equal((await fetchServiceListings("grooming")).total, 0);
});

test("production: no answer after the retries fails the build", async () => {
  process.env.VERCEL_ENV = "production";
  down();
  await assert.rejects(fetchServiceListings("grooming"), /Failing the production build/);
  assert.equal(calls.length, 4);
});

test("production: a body that is not an answer fails the build", async () => {
  process.env.VERCEL_ENV = "production";
  answer(() => Response.json({ error: "nope" }));
  await assert.rejects(fetchServiceListings("grooming"), /unexpected response body/);
});

test("preview continues with the empty state, and later reads try only once", async () => {
  process.env.VERCEL_ENV = "preview";
  down();
  assert.equal((await fetchServiceListings("grooming")).total, 0);
  assert.equal(await readMarketplace("https://example.test/other", () => true), null);
  assert.equal(calls.length, 5);
});

test("the override lets a production build continue", async () => {
  process.env.VERCEL_ENV = "production";
  process.env[ALLOW_MISSING_ENV] = "1";
  down();
  assert.equal((await fetchServiceListings("grooming")).total, 0);
});

test("one of the two breeder reads failing publishes no breeders, not half", async () => {
  const card = { tenantSlug: "a", businessName: "A", breeds: [] };
  for (const env of ["preview", "production"]) {
    for (const availableFails of [true, false]) {
      process.env.VERCEL_ENV = env;
      if (env === "production") process.env[ALLOW_MISSING_ENV] = "1";
      resetMarketplaceReads();
      answer((url) =>
        url.searchParams.has("hasAvailableNow") === availableFails
          ? new Response("", { status: 503 })
          : Response.json({ items: [card] }),
      );
      assert.deepEqual(await fetchBreeders("DOG"), []);
    }
  }
});

test("a build not marked preview fails on Vercel or Linux, even with VERCEL_ENV missing", async () => {
  const cases: { platform: string; env: Record<string, string>; fails: boolean }[] = [
    { platform: "linux", env: {}, fails: true },
    { platform: "win32", env: { VERCEL: "1" }, fails: true },
    { platform: "win32", env: {}, fails: false },
    { platform: "darwin", env: {}, fails: false },
    { platform: "linux", env: { VERCEL_ENV: "preview" }, fails: false },
    { platform: "linux", env: { VERCEL_ENV: "development" }, fails: false },
  ];
  down();
  for (const c of cases) {
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    Object.assign(process.env, c.env);
    host.platform = c.platform;
    resetMarketplaceReads();
    resetListings();
    if (c.fails) await assert.rejects(fetchServiceListings("grooming"), /Failing the production build/);
    else assert.equal((await fetchServiceListings("grooming")).total, 0);
  }
});

test("production: a short read fails instead of publishing a short list", async () => {
  process.env.VERCEL_ENV = "production";
  answer(() => Response.json({ items: [item(1, "grooming")], total: 9 }));
  await assert.rejects(fetchServiceListings("grooming"), /incomplete \(1 of 9\)/);
});

test("production: the page ceiling with listings left over fails", async () => {
  process.env.VERCEL_ENV = "production";
  answer((url) => {
    const page = Number(url.searchParams.get("page"));
    const items = Array.from({ length: 50 }, (_, i) => item((page - 1) * 50 + i, "grooming"));
    return Response.json({ items, total: 1_000_000 });
  });
  await assert.rejects(fetchServiceListings("grooming"), /incomplete/);
  assert.equal(calls.length, 100);
});

test("production: a total that changes between pages fails", async () => {
  process.env.VERCEL_ENV = "production";
  answer((url) => {
    const page = Number(url.searchParams.get("page"));
    const items = Array.from({ length: 50 }, (_, i) => item((page - 1) * 50 + i, "grooming"));
    return Response.json({ items, total: page === 1 ? 100 : 101 });
  });
  await assert.rejects(fetchServiceListings("grooming"), /changed while/);
});

test("production: a malformed record or total fails every kind of read", async () => {
  process.env.VERCEL_ENV = "production";
  const bad: [unknown, () => Promise<unknown>][] = [
    [{ items: [{ id: 1 }], total: 1 }, () => fetchServiceListings("grooming")],
    [{ items: [], total: -1 }, () => fetchServiceListings("grooming")],
    [{ items: [], total: 0.5 }, () => fetchServiceListings("grooming")],
    [{ items: [{ tenantSlug: "a" }] }, () => fetchBreeders("DOG")],
    [{ pages: [{ slug: "a" }] }, () => fetchBreedPages()],
  ];
  for (const [body, read] of bad) {
    resetMarketplaceReads();
    resetListings();
    answer(() => Response.json(body));
    await assert.rejects(read(), /unexpected response body/);
  }
});
