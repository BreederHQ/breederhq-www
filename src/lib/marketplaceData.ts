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

/**
 * Fetch all public breeders, optionally filtered to a single species.
 * Empty array on any failure - caller is responsible for fallback copy.
 */
export async function fetchBreeders(
  species?: SpeciesKey,
): Promise<BreederCard[]> {
  try {
    const url = `${MARKETPLACE_API}/api/v1/marketplace/breeders`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: BreederCard[] };
    const all = data.items || [];
    if (!species) return all;
    // Both primarySpecies and breeds[].species can come back lowercase OR
    // PascalCase from the API depending on which model fed them. Normalize
    // both sides so 'dog' and 'Dog' match the SpeciesKey 'DOG'.
    const want = species.toUpperCase();
    return all.filter((b) => {
      const primary = (b.primarySpecies || '').toUpperCase();
      if (primary === want) return true;
      return (b.breeds || []).some(
        (br) => (br.species || '').toUpperCase() === want,
      );
    });
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Marketplace breed pages (/breeds/<breed>, /breeds/<breed>/<state>,
// /breeds/<breed>/stud-services). Which pages exist depends on where breeders
// list, so the set is read at build time, never hard-coded.
// ---------------------------------------------------------------------------

const MARKETPLACE_SITE = "https://marketplace.breederhq.com";

export interface BreedPageLinks {
  name: string;
  path: string;
  studPath: string | null;
  states: Array<{ name: string; path: string }>;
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
    // their species. The state pages come from the same sitemap build.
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
          states: [],
          species: String(p.species).toUpperCase(),
        };
        bySlug.set(p.slug, entry);
      }
      if (p.family === "stud") entry.studPath = p.path;
    }

    // State pages: /breeds/<breed>/<state>, from the breed sitemap files.
    for (let n = 1; n <= 20; n++) {
      let xml: string;
      try {
        const sm = await fetch(`${MARKETPLACE_SITE}/sitemaps/breeds-${n}.xml`);
        if (!sm.ok) break;
        xml = await sm.text();
      } catch {
        break;
      }
      for (const m of xml.matchAll(/<loc>https:\/\/marketplace\.breederhq\.com\/breeds\/([a-z0-9-]+)\/([a-z0-9-]+)<\/loc>/g)) {
        const [, breed, place] = m;
        if (place === "stud-services") continue;
        const entry = bySlug.get(breed);
        if (entry) entry.states.push({ name: titleFromSlug(place), path: `/breeds/${breed}/${place}` });
      }
    }

    for (const entry of bySlug.values()) {
      const { species, ...rest } = entry;
      rest.states.sort((a, b) => a.name.localeCompare(b.name));
      (out[species] ||= []).push(rest);
    }
    for (const list of Object.values(out)) list.sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return {};
  }
  return out;
}

/**
 * Marketplace breed pages grouped by species key (DOG, CAT, ...). Fetched once
 * per build. Empty object on any failure so pages fall back to the static
 * link to the /breeds hub.
 */
export function fetchBreedPages(): Promise<Record<string, BreedPageLinks[]>> {
  breedPagesPromise ||= loadBreedPages();
  return breedPagesPromise;
}

export const MARKETPLACE_BREEDS_URL = `${MARKETPLACE_SITE}/breeds`;
