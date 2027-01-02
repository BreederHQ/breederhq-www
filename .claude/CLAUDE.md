# Claude Code Instructions - Auto-Loaded Context

**Purpose**: Automatically loaded instructions for every Claude Code session
**Repository**: breederhq-www (Marketing Website - Astro)

---

## Session Start Acknowledgment

**At the start of every new session**, before responding to any user request, acknowledge that you have loaded these instructions by saying:

> "CLAUDE.md loaded for breederhq-www. Key rules I will follow:
> - PROTECTED FILES: Analytics.astro, BaseLayout.astro, robots.txt - will ASK before modifying
> - NEVER remove isProduction checks, Schema.org data, or inline script patterns
> - NEVER refactor is:inline scripts to imports (breaks Astro tracking)
> - Env vars MUST use PUBLIC_ prefix for client exposure
> - **SITE UPDATES: Any content change MUST add a fragment under `src/pages/_site-updates/YYYY-MM-DD-<slug>.astro`. It is an internal record that no page reads, in a public repo: never name internal matters or analytics data in it**"

This confirms the instructions are active.

---

## Internal Documentation Lives in the Private Repo

Integration context, marketplace contracts and architecture, audits, listing drafts and runbooks for this site are in the private `breederhq` repo under `docs/www/`. Start with `docs/www/CLAUDE-CODE-CONTEXT.md`. They do not load automatically here.

**Internal notes, audits, analytics data, marketing drafts and runbooks never go in breederhq-www, because the repo is public.** Put them in `docs/www/` in `breederhq`.

---

## 🚨 CRITICAL: This is a Marketing Site with Fragile Integrations

This repository contains carefully configured **analytics, SEO, and lead capture integrations** that are **easy to accidentally break**. Many of these integrations took significant time to configure and test.

---

## 🛡️ Protected Files - DO NOT MODIFY Without Explicit Approval

These files contain critical integrations. **Ask before changing**:

| File | Contains | Risk if Broken |
|------|----------|----------------|
| `src/components/Analytics.astro` | Consent-gated tool IDs (GA4, Ahrefs, GTM, Meta, LinkedIn, X), Sentry, Vercel Analytics. Gated scripts are injected by `src/lib/consent.ts` only after the visitor accepts; never add a tracker script tag here | Lose all tracking data, or load trackers before consent |
| `src/layouts/BaseLayout.astro` | Schema.org structured data, SEO meta tags | Break AI search, social sharing |
| `src/components/TrackingInit.astro` | UTM capture, scroll tracking, time-on-page | Lose behavioral analytics |
| `src/lib/tracking.ts` | Client-side tracking utilities | Break conversion tracking |
| `src/pages/api/contact.ts` | Lead capture endpoint | Lose leads |
| `src/lib/server/leadCapture.ts` | Lead enrichment, Slack notifications | Break lead flow |
| `src/pages/api/track-visitor.ts` | High-value visitor detection | Lose B2B intelligence |
| `src/middleware.ts` | Security headers | Security vulnerabilities |
| `public/robots.txt` | Search engine directives (advertises auto-generated sitemap-index.xml) | Could block crawlers |
| `vercel.json` | Security headers, redirects | Security/routing issues |
| `.env.example` | Environment variable template | Break setup documentation |

---

## ❌ Forbidden Actions

### NEVER Do These Without Explicit Approval:

1. **Remove or modify the `isProduction` check** in Analytics.astro
   - This prevents analytics from loading in development

2. **"Clean up" or "simplify" the Schema.org structured data** in BaseLayout.astro
   - The 26-item `featureList` is intentionally comprehensive for AI search

3. **Rename environment variables** - The `PUBLIC_` prefix is required by Astro
   - `PUBLIC_GA4_MEASUREMENT_ID` ✅
   - `GA4_MEASUREMENT_ID` ❌ (won't be exposed to client)

4. **Refactor `is:inline` scripts to imports** - Astro requires inline for tracking scripts

5. **Remove `define:vars` directives** - Required for passing env vars to inline scripts

6. **Sitemap is auto-generated** - The site uses `@astrojs/sitemap` which generates `sitemap-index.xml` and `sitemap-0.xml` into `dist/client/` at build time from every `.astro` page in `src/pages/`. There is no manual sitemap to maintain. New pages get picked up automatically on the next deploy. (Historical note: `public/sitemap.xml` was a manual sitemap that has been retired — it returned 404 in production, was not advertised in robots.txt, and was not submitted to Google Search Console. Auto-generation now covers everything.)

7. **Change robots.txt crawler directives** - Could block important search engines

8. **Remove noscript fallbacks** from tracking pixels - Required for accessibility tracking

---

## 🚨 MANDATORY: Log Content Changes via the Site Updates Fragment Pattern

**Every time you modify marketing content** (page text, page renames, new pages, removed pages, feature descriptions, CTA changes, navigation changes), you **MUST** log a site-updates entry: add one new fragment file under `src/pages/_site-updates/`.

### What the Log Is Today

- **It is an internal record kept in the repo.** No live page reads the fragment files, so adding one publishes nothing on breederhq.com.
- **The repo is public.** Anyone can read a fragment. Never name internal matters or analytics data in one. Describe what changed on the site.
- **There is no public changelog page.** `src/pages/site-updates.astro` has been deleted and `vercel.json` sends `/site-updates` to `/features` with a 301. Do not recreate the page; `scripts/check-features-crawlable.mjs` fails if a build produces it again.
- **Not done: a page that reads the fragments.** That is a separate, later task, queued for after the January 15, 2027 Site Terms publish. Do not start it as part of a content change.

### Why We Use One File per Change

One shared changelog file is a write-contention hazard when several agents ship content on the same day: retries absorb each other's entries and edits collide. With one fragment per change, each launch writes only its own file.

### The Fragment Pattern

```
src/pages/_site-updates/
├── 2026-05-17-farriers.astro              ← one fragment per content change
├── 2026-05-17-lexington-equine-boarding.astro
├── 2026-05-17-trust.astro
├── 2026-05-17-equine-boarding-hub.astro
└── _archive/                               ← optional; see Cleanup section
    └── 2025-12-31-end-of-year-roundup.astro
```

### Filename Rules (Deterministic Ordering and Collision Avoidance)

```
YYYY-MM-DD-<kebab-slug>.astro
```

- **Date prefix is mandatory.** It keeps the folder in date order.
- **Slug must be unique within the day.** If two agents both ship "farrier" content the same day, qualify the slugs: `2026-05-17-farriers-category-hub.astro` and `2026-05-17-farrier-provider-page.astro`. The build does not read these files, so it will not catch a collision: check the folder before you write.
- **Lowercase, hyphen-separated.** No spaces, no underscores in the slug (underscore is reserved for the `_archive/` directory and the `_site-updates` parent).
- **Leading underscore on the directory name** (`_site-updates/`) prevents Astro from treating fragments as routable pages. Critical: without the underscore, every fragment becomes a public URL.

### Fragment File Shape

Every fragment is a standalone Astro snippet holding ONE `<article>` block. No `<BaseLayout>`, no `<main>`, no `<section>`. The fragment is append-only and self-contained.

```astro
---
// src/pages/_site-updates/2026-05-17-farriers.astro
export const updateMeta = {
  date: '2026-05-17',          // ISO date, also encoded in the filename
  title: 'Flagship marketplace category landing page: Farriers',
  tags: ['marketplace', 'seo', 'farriers'],  // optional
};
---
<article class="border-l-4 border-[hsl(24,95%,53%)] pl-6">
  <h2 class="text-2xl font-bold text-gray-900 mb-1">May 17, 2026</h2>
  <p class="text-sm text-gray-500 mb-4">Launched the flagship BreederHQ Marketplace category landing page for farriers at <a href="/services/farriers" class="text-[hsl(24,95%,53%)] hover:underline">/services/farriers</a>...</p>
  <!-- New file / Sections / SEO / Internal links / Navigation blocks -->
</article>
```

Nothing consumes `updateMeta` today. Keep it accurate.

### Append-Only Behavior

1. **Agents create new fragments. Agents do not modify existing fragments.** Once a fragment is committed, treat it as immutable history. Corrections go in a new fragment that references the older one ("On 2026-05-17 we said X; correction: Y").
2. **One fragment per content change.** Do not bundle three unrelated launches into one fragment. One launch = one fragment.

### Collision Avoidance Rules (Multi-Agent Launches)

| Scenario | Rule |
|---|---|
| Two agents launching the same day | Each writes its own fragment. Different slugs. No coordination needed. |
| Two agents touching adjacent topics ("farriers" and "farrier-providers") | Qualify slugs explicitly: `farriers-category-hub` vs `farrier-provider-page`. Don't truncate. |
| Two branches add the same filename | Git reports a conflict on merge. Keep both entries, renaming one with a qualified slug. |
| Agent A references a page Agent B is about to ship | Write the cross-link anyway; document the dependency in `updateMeta` if it matters. |
| Agent's fragment needs to be retracted before launch | Delete the fragment file in the same PR. Don't ship a fragment that documents an unshipped change. |

### What Goes in a Fragment and What Does Not

| Change Type | Write a fragment? |
|---|---|
| New page added | **YES**: describe sections, SEO targets, internal links |
| Page renamed / moved | **YES**: note old → new URL, redirect status |
| Page content rewritten | **YES**: summarize what changed |
| Page removed | **YES**: note removal and any redirect added |
| Navigation / header / footer restructured | **YES**: describe the structural change |
| Multi-page launch (e.g. four hubs the same day) | **YES, but one fragment per page**, never one fragment covering all four |
| Styling-only changes (colors, spacing) | No |
| Bug fixes (broken links, typos) | No (unless user-visible behavior changed) |
| Analytics / tracking changes | No |
| Infrastructure / config changes | No (use commit messages) |

### Cleanup and Archive Guidance

The fragment directory will grow unbounded if left alone. Two strategies, in order of preference:

1. **Roll-up after the year ends.** On 2027-01-15 (or first business day after the year boundary), an annual cleanup pass moves all fragments older than the current calendar year into `src/pages/_site-updates/_archive/`.
2. **Quarterly roll-up if the directory exceeds ~150 fragments.** At that density new contributors can't scan the directory in their editor. Cut a quarterly archive: `_archive/2026-Q1/`, `_archive/2026-Q2/`, etc.

Do **not** delete committed fragments. They are the record of what shipped, which matters when triaging regressions or briefing new hires.

### Self-Check Before Finishing Content Work

- [ ] Did I modify any page content, add/remove pages, or rename URLs?
- [ ] If yes, did I write a new fragment under `src/pages/_site-updates/`?
- [ ] Is my fragment filename `YYYY-MM-DD-<unique-slug>.astro`?
- [ ] Does my fragment contain exactly one `<article>` block, no `<BaseLayout>` / `<main>` / `<section>` wrapping?
- [ ] Is it free of internal matters and analytics data? The repo is public.
- [ ] Did I avoid editing or renaming any other agent's fragment?

---

## ✅ Safe Operations

These are generally safe without special approval:

- Adding new pages (following the existing pattern with BaseLayout)
- Updating page content (text, images)
- Styling changes (Tailwind classes)
- Adding new components that don't touch analytics/SEO
- Bug fixes that don't modify protected files

---

## 🐾 Species-Agnostic Language on Shared Pages

BreederHQ supports 9 species: **Dogs, Cats, Horses, Goats, Rabbits, Sheep, Alpacas, Llamas, Cattle**.

Note: Alpacas and Llamas launched 2026-05-07. Cattle is stealth-launched (piloted, not yet publicly marketed) but IS a supported species in-platform.

**Shared/general pages** (workflows, features, pricing, FAQ, index, mobile) must use **species-neutral language**. Do NOT use dog-specific terms on shared pages.

| ❌ Dog-Specific (shared pages) | ✅ Species-Neutral |
|-------------------------------|-------------------|
| whelping box | birthing area |
| puppy / puppies | offspring / newborns |
| whelping | birthing / birth |
| fading puppy syndrome | fading newborn syndrome |
| 63 days from breeding | species-specific gestation periods |
| 8 puppies | a large litter |

**Species-specific pages** (`dogs.astro`, `cats.astro`, `horses.astro`, breed comparison pages, buyer guides) **should** use species-appropriate language — that's their purpose.

**Decision matrix:**

| Page Type | Use species-specific terms? |
|-----------|---------------------------|
| `/dogs`, `/cats`, `/horses` | ✅ Yes — that's the point |
| `/breeds/*`, buyer guides | ✅ Yes — species-targeted SEO |
| Workflow pages (`/workflows/*`) | ❌ No — must be species-neutral |
| Feature pages, index, FAQ, mobile | ❌ No — must be species-neutral |

---

## Technology Stack

- **Framework**: Astro 5.x (static site generation)
- **Styling**: Tailwind CSS 4.x
- **Hosting**: Vercel
- **Language**: TypeScript

### Astro-Specific Patterns

```astro
<!-- ✅ CORRECT - Inline script with env vars -->
<script is:inline define:vars={{ measurementId: PUBLIC_GA4_MEASUREMENT_ID }}>
  gtag('config', measurementId);
</script>

<!-- ❌ WRONG - Import won't work for tracking scripts -->
<script>
  import { measurementId } from '../config';
  gtag('config', measurementId);
</script>
```

---

## Quick Reference

### Active Integrations (Currently Configured)

| Integration | Env Variable | Purpose |
|-------------|--------------|---------|
| Google Analytics 4 | `PUBLIC_GA4_MEASUREMENT_ID` | Traffic, events, conversions |
| Slack Webhook | `SLACK_WEBHOOK_URL` | Lead notifications |

### Available But Not Configured

| Integration | Env Variable | Purpose |
|-------------|--------------|---------|
| Google Tag Manager | `PUBLIC_GTM_CONTAINER_ID` | Tag management |
| Meta Pixel | `PUBLIC_META_PIXEL_ID` | Facebook/Instagram retargeting |
| LinkedIn Insight | `PUBLIC_LINKEDIN_PARTNER_ID` | B2B demographics |
| Twitter Pixel | `PUBLIC_TWITTER_PIXEL_ID` | Twitter conversion tracking |
| Sentry | `PUBLIC_SENTRY_DSN` | Error monitoring |
| Clearbit | `CLEARBIT_SECRET_KEY` | Lead enrichment |
| HubSpot | `HUBSPOT_API_KEY` | CRM integration |
| Resend | `RESEND_API_KEY` | Email notifications |

---

## Documentation

### Existing Documentation (in `.docs/` - gitignored)

- `ARCHITECTURE.md` - Complete data flow diagrams
- `QUICK-REFERENCE.md` - Configuration quick reference
- `PRE-LAUNCH-SETUP.md` - Integration setup guides

### When Adding New Integrations

Document in `.docs/` folder following existing patterns.

---

## Before Making Changes

1. **Read the full context**: `docs/www/CLAUDE-CODE-CONTEXT.md` in the private `breederhq` repo
2. **Check if file is protected**: See table above
3. **Understand Astro patterns**: Don't "modernize" inline scripts
4. **Test in development**: `npm run dev` (analytics disabled)
5. **Verify production build**: `npm run build && npm run preview`

---

**Auto-loaded by Claude Code at session start**
