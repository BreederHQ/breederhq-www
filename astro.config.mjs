// @ts-check
import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import vercel from '@astrojs/vercel';
import sitemap from '@astrojs/sitemap';

// Pages that should NOT appear in the sitemap
const excludedPages = [
  'https://breederhq.com/coming-soon', // Redirects to /founders
  'https://breederhq.com/404',
  'https://breederhq.com/share',
  // Pricing page is now live (activated April 9, 2026)
  'https://breederhq.com/site-updates', // Internal update log for marketing manager — not for public indexing
  // /demo and /demo/login are vercel.json redirects into the live demo (src/lib/demoLink.ts);
  // no page renders there, and they stay listed so a future page cannot slip into the sitemap.
  'https://breederhq.com/demo',
  'https://breederhq.com/demo/login',
  // Legal pages from scripts/sync-legal-documents.mjs that stay out of the sitemap.
  // Versioned addresses: the product links to them; canonical points at the main page.
  'https://breederhq.com/legal/terms-2-2',
  'https://breederhq.com/legal/seller-agreement-2-2',
  'https://breederhq.com/legal/buyer-terms-2-2',
  'https://breederhq.com/legal/service-provider-agreement-1-2',
  'https://breederhq.com/legal/transaction-terms-1-3',
  'https://breederhq.com/legal/acceptable-use-1-2',
  'https://breederhq.com/legal/legal-definitions-1-1',
  'https://breederhq.com/legal/privacy-1-3',
  // Previous versions: noindex.
  'https://breederhq.com/legal/terms-2-1',
  'https://breederhq.com/legal/privacy-1-2-1',
  'https://breederhq.com/legal/privacy-1-2',
  'https://breederhq.com/legal/acceptable-use-1-1',
  'https://breederhq.com/legal/buyer-terms-2-1',
  'https://breederhq.com/legal/seller-agreement-2-1',
  'https://breederhq.com/legal/service-provider-agreement-1-1',
  'https://breederhq.com/legal/transaction-terms-1-2',
  'https://breederhq.com/legal/legal-definitions-1-0',
  'https://breederhq.com/legal/site-terms-1-1', // Hand-written page, not from the script
  'https://breederhq.com/get-app', // QR redirect target — noindex
  'https://breederhq.com/founders/intro-call', // Founders applicant's return page (links carry her key) — noindex
  'https://breederhq.com/founders/intro-call/answer', // Founders check-in answer page — noindex
  'https://breederhq.com/founders/year-one', // Unlisted thank-you page for Founders (direct link only) — noindex
  'https://breederhq.com/founders/year-one/all', // Full list of Year One updates (linked only from the page above) — noindex
  'https://breederhq.com/search', // Client-side search UI — no content to index
  'https://breederhq.com/provider/stripe-connect/return', // Mobile deep-link bridge page — noindex
  'https://breederhq.com/provider/stripe-connect/refresh', // Mobile deep-link bridge page — noindex
  'https://breederhq.com/provider/identity/return', // Mobile deep-link bridge page — noindex
  // Species-anchored landing pages — canonical points to /tools/* equivalent; exclude from sitemap
  // so only the canonical URL appears (Google should not see both in sitemap).
  // /dog-heat-cycle-calculator is deliberately not listed: it is canonical to itself.
  'https://breederhq.com/dog-progesterone-calculator',
  'https://breederhq.com/dog-breeding-planner',
  'https://breederhq.com/puppy-deworming-schedule',
  'https://breederhq.com/puppy-application-template',
  'https://breederhq.com/whelping-date-calculator-dogs',
  'https://breederhq.com/puppy-weight-chart',
  'https://breederhq.com/puppy-vaccination-schedule',
];

// https://astro.build/config
export default defineConfig({
  site: 'https://breederhq.com',
  redirects: {
    '/puppy-weight-tracker': '/tools/puppy-weight-tracker',
  },
  output: 'static', // Static pages by default; SSR opt-in via `export const prerender = false`
  trailingSlash: 'never', // Canonical URLs without trailing slash (e.g. /about not /about/)
  adapter: vercel(),
  // Added for the retired /demo password form. Left off here: turning origin checks on
  // changes how the remaining SSR routes (the /api/* form endpoints) accept POSTs, and
  // that is its own change to verify.
  security: { checkOrigin: false },
  integrations: [
    sitemap({
      filter: (page) => !excludedPages.includes(page),
      serialize(item) {
        // Homepage — highest priority, changes frequently
        if (item.url === 'https://breederhq.com/') {
          item.changefreq = 'weekly';
          item.priority = 1.0;
        }
        // Species pages — high priority
        else if (/^https:\/\/breederhq\.com\/(dogs|cats|horses|goats|rabbits|sheep)$/.test(item.url)) {
          item.changefreq = 'monthly';
          item.priority = 0.9;
        }
        // Find-breeders landing pages — high SEO intent ("find dog breeders" etc.)
        else if (item.url.includes('/find-breeders')) {
          item.changefreq = 'weekly';
          item.priority = 0.9;
        }
        // Comparison pages — high value for SEO
        else if (item.url.includes('/compare/')) {
          item.changefreq = 'monthly';
          item.priority = 0.8;
        }
        // Cornerstone SEO pages — top-level commercial / authority / funnel content
        else if (/^https:\/\/breederhq\.com\/(heat-cycle-tracking|progesterone-testing-dogs|puppy-application-management|tools\/heat-cycle-calculator|tools\/progesterone-timing-tracker|tools\/breeding-planner|tools\/whelping-date-calculator|tools\/puppy-vaccination-schedule-generator|tools\/puppy-deworming-schedule-generator|tools\/puppy-weight-tracker|tools\/puppy-application-builder)$/.test(item.url)) {
          item.changefreq = 'monthly';
          item.priority = 0.9;
        }
        // Tools index — gateway to interactive utilities
        else if (item.url === 'https://breederhq.com/tools') {
          item.changefreq = 'monthly';
          item.priority = 0.7;
        }
        // Workflow pages — core feature content
        else if (item.url.includes('/workflows/') || item.url.endsWith('/workflows')) {
          item.changefreq = 'monthly';
          item.priority = 0.8;
        }
        // Business pages (FAQ, contact, service-providers)
        else if (/\/(faq|contact|service-providers)$/.test(item.url)) {
          item.changefreq = 'monthly';
          item.priority = 0.8;
        }
        // Trust & Verification page — foundational marketplace trust infrastructure
        else if (item.url === 'https://breederhq.com/trust') {
          item.changefreq = 'monthly';
          item.priority = 0.8;
        }
        // Buyer education pages
        else if (item.url.includes('/buyers')) {
          item.changefreq = 'monthly';
          item.priority = 0.7;
        }
        // About page
        else if (item.url.endsWith('/about')) {
          item.changefreq = 'monthly';
          item.priority = 0.7;
        }
        // Legal pages (privacy, terms) — low priority but should be indexed
        else if (/\/(privacy|terms)$/.test(item.url)) {
          item.changefreq = 'yearly';
          item.priority = 0.3;
        }
        // Default
        else {
          item.changefreq = 'monthly';
          item.priority = 0.5;
        }

        item.lastmod = new Date();
        return item;
      },
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
  server: {
    host: true,
    allowedHosts: ['www.breederhq.test', 'localhost'],
  },
});
