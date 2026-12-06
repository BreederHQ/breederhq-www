/**
 * Build-time data fetchers for marketplace embeds on the marketing site.
 *
 * Astro's static build runs these fetches at build time - no runtime cost,
 * no client JS needed. The marketing site stays fully static, but with live
 * marketplace data baked in.
 *
 * If the marketplace API is unreachable (e.g. local dev without an API
 * running, or transient network failure during deploy), these helpers return
 * empty arrays so the build doesn't fail. The pages render their static
 * fallback copy instead of breaker errors.
 */

const MARKETPLACE_API =
  process.env.MARKETPLACE_API_URL || "https://app.breederhq.com";

export interface BreederCard {
  tenantSlug: string;
  businessName: string;
  city: string | null;
  state: string | null;
  breeds: Array<{ name: string; species: string }>;
  logoUrl: string | null;
  bannerImageUrl: string | null;
  primarySpecies: string | null;
  /**
   * Profile Indicators (account-history facts) + provider self-attestations
   * surfaced on cards to lift CTR. None of these are BreederHQ editorial
   * judgments; see LEGAL-CLARITY-REMEDIATION-2026-06.
   */
  badges?: {
    quickResponder?: boolean;
    healthTesting?: boolean;
    experiencedBreeder?: boolean;
  };
  availabilityStatus?: {
    acceptingInquiries?: boolean;
    waitlistOpen?: boolean;
    availableNowCount?: number;
    upcomingLittersCount?: number;
  };
}

// CATTLE is the remaining stealth species and is intentionally excluded
// from the public marketplace surface. ALPACA and LLAMA were promoted to
// public 2026-05-07 and are included across the public www species and
// breeder-directory surfaces.
export type SpeciesKey =
  | "DOG"
  | "CAT"
  | "HORSE"
  | "GOAT"
  | "RABBIT"
  | "SHEEP"
  | "ALPACA"
  | "LLAMA";

/** Breeder cards shown on one /find-breeders page. */
export const BREEDER_CARD_LIMIT = 12;

/** The marketplace's breeder browse page, narrowed to a species when one is given. */
export function breedersBrowseUrl(species?: string): string {
  const base = "https://marketplace.breederhq.com/breeders";
  return species ? `${base}?species=${encodeURIComponent(species.toLowerCase())}` : base;
}

async function fetchBreederPage(query: URLSearchParams): Promise<BreederCard[] | null> {
  try {
    const res = await fetch(`${MARKETPLACE_API}/api/v1/marketplace/breeders?${query}`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { items?: BreederCard[] };
    return data.items || [];
  } catch {
    return null;
  }
}

/**
 * Fetch up to `limit` public breeders, optionally for one species, for a card
 * grid. The API filters by species itself and pages its results (24 by
 * default, 50 at most), so each call asks for exactly the page it needs. The
 * earlier version read the unfiltered first page and filtered it here, which
 * silently dropped every breeder past the 24th. Two requests, never one per
 * breeder: the breeders with animals available now first, then the API's own
 * default order (newest published first) to fill the rest. Empty array on any
 * failure - caller is responsible for fallback copy.
 */
export async function fetchBreeders(
  species?: SpeciesKey,
  limit: number = BREEDER_CARD_LIMIT,
): Promise<BreederCard[]> {
  const base = new URLSearchParams({ limit: String(Math.min(Math.max(1, limit), 50)) });
  if (species) base.set("species", species.toLowerCase());
  const available = new URLSearchParams(base);
  available.set("hasAvailableNow", "true");

  const [withAvailability, defaultOrder] = await Promise.all([
    fetchBreederPage(available),
    fetchBreederPage(base),
  ]);

  const seen = new Set<string>();
  const out: BreederCard[] = [];
  for (const b of [...(withAvailability || []), ...(defaultOrder || [])]) {
    if (!b || !b.tenantSlug || seen.has(b.tenantSlug)) continue;
    seen.add(b.tenantSlug);
    out.push(b);
    if (out.length >= limit) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Marketplace breed pages (/breeds/<breed>, /breeds/<breed>/stud-services).
// Which pages exist depends on where breeders list, so the set is read at
// build time, never hard-coded.
// ---------------------------------------------------------------------------

const MARKETPLACE_SITE = "https://marketplace.breederhq.com";

export interface BreedPageLinks {
  name: string;
  path: string;
  studPath: string | null;
}

let breedPagesPromise: Promise<Record<string, BreedPageLinks[]>> | null = null;

function titleFromSlug(slug: string): string {
  return slug
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

async function loadBreedPages(): Promise<Record<string, BreedPageLinks[]>> {
  const out: Record<string, BreedPageLinks[]> = {};
  try {
    // The breed index lists the national breed and stud-service pages with
    // their species. It carries no breeder or listing counts, and state pages
    // are deliberately not read: they would be thousands of links, and a
    // state has no single page across breeds.
    const res = await fetch(`${MARKETPLACE_API}/api/v1/public/seo-pages/breeds`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return out;
    const data = (await res.json()) as {
      pages?: Array<{ kind: string; family: string; name: string; slug: string; species: string; path: string }>;
    };
    const bySlug = new Map<string, BreedPageLinks & { species: string }>();
    for (const p of data.pages || []) {
      if (!p || !p.slug || !p.path || !p.species) continue;
      let entry = bySlug.get(p.slug);
      if (!entry) {
        entry = {
          name: p.name || titleFromSlug(p.slug),
          path: `/breeds/${p.slug}`,
          studPath: null,
          species: String(p.species).toUpperCase(),
        };
        bySlug.set(p.slug, entry);
      }
      if (p.family === "stud") entry.studPath = p.path;
    }

    for (const entry of bySlug.values()) {
      const { species, ...rest } = entry;
      (out[species] ||= []).push(rest);
    }
    for (const list of Object.values(out)) list.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return {};
  }
  return out;
}

/**
 * Marketplace breed pages grouped by species key (DOG, CAT, ...), each list
 * alphabetical. Fetched once per build. Empty object on any failure so pages
 * fall back to the static link to the /breeds hub.
 */
export function fetchBreedPages(): Promise<Record<string, BreedPageLinks[]>> {
  breedPagesPromise ||= loadBreedPages();
  return breedPagesPromise;
}

/** Most breeds one /find-breeders page links to. */
export const BREED_LINK_LIMIT = 16;

export const MARKETPLACE_BREEDS_URL = `${MARKETPLACE_SITE}/breeds`;
