import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchBreeders } from "../src/lib/marketplaceData";
import { host, resetMarketplaceReads } from "../src/lib/marketplaceFetch";

// A failed read continues only off a production build, whatever runs the tests.
host.platform = "win32";
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

type Card = { tenantSlug: string; businessName: string; breeds: [] };
const card = (slug: string): Card => ({ tenantSlug: slug, businessName: slug, breeds: [] });

function mockFetch(handler: (url: URL) => Card[] | null) {
  const urls: URL[] = [];
  resetMarketplaceReads();
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input));
    urls.push(url);
    const items = handler(url);
    if (items === null) return new Response("{}", { status: 404 });
    return Response.json({ items });
  }) as typeof fetch;
  return { urls, restore: () => (globalThis.fetch = original) };
}

test("asks the API for the species instead of filtering its first page", async () => {
  const m = mockFetch(() => [card("a")]);
  try {
    await fetchBreeders("DOG");
    assert.equal(m.urls.length, 2);
    for (const u of m.urls) {
      assert.equal(u.pathname, "/api/v1/marketplace/breeders");
      assert.equal(u.searchParams.get("species"), "dog");
      assert.equal(u.searchParams.get("limit"), "12");
    }
    assert.deepEqual(m.urls.map((u) => u.searchParams.get("hasAvailableNow")).sort(), [null, "true"]);
  } finally {
    m.restore();
  }
});

test("breeders with availability come first, deduped, capped at the limit", async () => {
  const m = mockFetch((u) =>
    u.searchParams.get("hasAvailableNow")
      ? [card("avail1"), card("avail2")]
      : Array.from({ length: 12 }, (_, i) => card(i === 0 ? "avail2" : `n${i}`)),
  );
  try {
    const out = await fetchBreeders("DOG");
    assert.equal(out.length, 12);
    assert.deepEqual(out.slice(0, 3).map((b) => b.tenantSlug), ["avail1", "avail2", "n1"]);
    assert.equal(new Set(out.map((b) => b.tenantSlug)).size, 12);
  } finally {
    m.restore();
  }
});

test("all-species page sends no species filter; failures give an empty list", async () => {
  const ok = mockFetch(() => [card("a")]);
  try {
    await fetchBreeders();
    assert.ok(ok.urls.every((u) => !u.searchParams.has("species")));
  } finally {
    ok.restore();
  }
  const bad = mockFetch(() => null);
  try {
    assert.deepEqual(await fetchBreeders("RABBIT"), []);
  } finally {
    bad.restore();
  }
});
