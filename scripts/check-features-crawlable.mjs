#!/usr/bin/env node
/**
 * Crawlability check for /features, run against the BUILT file (dist/client/features/index.html).
 *
 * The page's lists must be HTML text in the built output, not script-built. This parses the
 * built HTML, decodes entities, reads the text nodes outside <script>, <style> and aria-hidden
 * subtrees, and checks that all of this is there:
 *
 *   - the SEO frame: the title (byte for byte), the meta description, canonical, robots, one H1
 *     that contains "Breeding Software Features" and "Better Every Day";
 *   - in section#all, one line for each of the ten areas, and no dated or per-improvement
 *     list anywhere; the dated data file and its pages stay absent; the JSON has counts only;
 *   - all 137 planFeatures names and all 35 notes;
 *   - all 570 feature-lists.json titles, in order, in each area's See All list;
 *   - the 13 legacy `cat-*` ids, as attributes on elements that are not inside a <dialog>
 *     (or an aria-hidden subtree);
 *   - no <script type="application/json"> carrying any of that list data.
 *
 * It also reports the HTML size and fails over 600 KB (uncompressed).
 *
 * Usage:  node scripts/check-features-crawlable.mjs [--file <path to built html>]
 * Exit:   0 when everything is present, 1 on any miss, 2 on a usage or read error.
 *
 * The expected data is read from the committed sources (improvement-counts.json,
 * feature-lists.json, planFeatures.ts), so the checker cannot drift from them. planFeatures.ts
 * is TypeScript; Node 24 strips its types on import. Older Node: run through `npx tsx`.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argFile = process.argv.indexOf('--file');
const file = argFile > -1 ? resolve(process.argv[argFile + 1] ?? '') : resolve(root, 'dist/client/features/index.html');

const MAX_BYTES = 600 * 1024;
const TITLE = 'Breeding Software Features | Records, Genetics, Finance & Marketplace | BreederHQ';
const DESCRIPTION = 'BreederHQ breeding software features: animal records, breeding plans, offspring, buyers, contracts, payments and genetics. Better every day.';
// Written out literally on purpose: these are the published deep links, so they must not be
// derived from the same source the page derives them from.
const LEGACY_IDS = [
  'cat-bring-what-you-already-have', 'cat-animals', 'cat-breeding', 'cat-offspring', 'cat-contacts-crm',
  'cat-finance-contracts', 'cat-marketplace-commerce', 'cat-buyer-portal', 'cat-marketing-communications',
  'cat-dashboard', 'cat-bloodlines-pedigrees', 'cat-scout-ai-help', 'cat-admin-settings',
];

// Written out literally so a change to the published wording is a deliberate one.
const AREA_LINES = [
  ['On Your Phone', 'More of your daily record keeping works from your phone, wherever you are.'],
  ['Litters and Daily Care', 'Logging litters, weights, and care takes fewer taps and less typing.'],
  ['Health, Genetics, and Pedigrees', 'Health, genetics, and pedigree records are easier to bring in and easier to read.'],
  ['Scout', 'Scout takes more busywork off your plate, so you spend more time with your animals.'],
  ['Your Storefront and Listings', 'Your storefront and listings do more of the work of showing buyers your program.'],
  ['Buyers and Paperwork', 'Working with buyers, from the first message to signed paperwork, takes less back and forth.'],
  ['Showing Where Records Come From', 'Buyers can see more clearly where the records on your listings come from.'],
  ['More Places, More Breeders', 'BreederHQ works for more breeders in more countries and languages.'],
  ['All Nine Species', 'Better support for dogs, cats, horses, goats, sheep, cattle, rabbits, alpacas, and llamas.'],
  ['Speed and Polish', 'Faster pages, steadier syncing, and fewer rough edges across the app.'],
];

const failures = [];
const fail = (msg) => failures.push(msg);
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

let html;
let bytes;
try {
  html = readFileSync(file, 'utf8');
  bytes = statSync(file).size;
} catch (err) {
  console.error(`Cannot read ${file}: ${err.message}\nBuild the site first (npm run build).`);
  process.exit(2);
}

const readJson = (rel) => JSON.parse(readFileSync(resolve(root, rel), 'utf8'));
const featureLists = readJson('src/data/feature-lists.json');
let planCategories;
try {
  ({ planCategories } = await import(pathToFileURL(resolve(root, 'src/lib/planFeatures.ts')).href));
} catch (err) {
  console.error(`Cannot import src/lib/planFeatures.ts (${err.message}). Use Node 24 or run: npx tsx ${process.argv[1]}`);
  process.exit(2);
}

const doc = new JSDOM(html).window.document;

// ---- Visible text: text nodes outside script, style and aria-hidden subtrees ----
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
const textNodes = [];
const walk = (node) => {
  if (node.nodeType === 3) {
    const t = norm(node.nodeValue ?? '');
    if (t) textNodes.push(t);
    return;
  }
  if (node.nodeType !== 1) return;
  if (SKIP.has(node.tagName) || node.getAttribute('aria-hidden') === 'true') return;
  node.childNodes.forEach(walk);
};
walk(doc.body);
const seen = new Map();
for (const t of textNodes) seen.set(t, (seen.get(t) ?? 0) + 1);

const need = (what, text, times = 1) => {
  const t = norm(text);
  if ((seen.get(t) ?? 0) < times) fail(`${what} missing from visible text: ${JSON.stringify(t)}`);
};

// ---- SEO frame ----
if (doc.title !== TITLE) fail(`title is ${JSON.stringify(doc.title)}`);
const meta = (sel) => doc.querySelector(sel)?.getAttribute('content') ?? doc.querySelector(sel)?.getAttribute('href');
if (meta('meta[name="description"]') !== DESCRIPTION) fail('meta description differs from the approved text');
if (meta('link[rel="canonical"]') !== 'https://breederhq.com/features') fail(`canonical is ${meta('link[rel="canonical"]')}`);
const robots = doc.querySelector('meta[name="robots"]')?.getAttribute('content') ?? '';
if (/noindex/i.test(robots)) fail(`robots meta says ${robots}`);
const h1s = doc.querySelectorAll('h1');
if (h1s.length !== 1) {
  fail(`expected exactly one <h1>, found ${h1s.length}`);
} else {
  const h1 = norm(h1s[0].textContent ?? '');
  for (const phrase of ['Breeding Software Features', 'Better Every Day']) {
    if (!h1.includes(phrase)) fail(`<h1> text ${JSON.stringify(h1)} lacks ${JSON.stringify(phrase)}`);
  }
  if (h1s[0].querySelector('.sr-only') || h1s[0].closest('[aria-hidden="true"]')) fail('<h1> keyword text is hidden from view');
}

// ---- section#all: one line per area, and no dated or per-improvement list anywhere ----
const all = doc.querySelector('section#all');
if (!all) {
  fail('section#all is missing (the /features#all links point at it)');
} else {
  const items = [...all.querySelectorAll('ul > li')].map((li) => norm(li.querySelector('h3')?.textContent ?? ''));
  if (JSON.stringify(items) !== JSON.stringify(AREA_LINES.map(([area]) => area))) {
    fail(`section#all areas are ${JSON.stringify(items)}`);
  }
  for (const [area, line] of AREA_LINES) {
    need('area name', area);
    need('area line', line);
  }
  if (all.querySelector('ol, input')) fail('section#all holds an ordered list or a search box again');
}
if (doc.querySelector('time')) fail('the page carries a <time> element: dated entries are not published');

// The dated list and its pages stay gone, and the app's JSON carries counts only.
for (const rel of ['src/data/year-one-updates.json', 'dist/client/site-updates', 'dist/client/founders/year-one/all']) {
  if (existsSync(resolve(root, rel))) fail(`${rel} exists again`);
}
const feed = readJson('dist/client/better-every-day.json');
const counts = Object.values(readJson('src/data/improvement-counts.json'));
const sum = counts.reduce((a, b) => a + b, 0);
if (feed.total !== sum) fail(`better-every-day.json total is ${feed.total}, expected ${sum}`);
if (!Array.isArray(feed.latest) || feed.latest.length !== 0) fail('better-every-day.json latest must be an empty array');
const extra = Object.keys(feed).filter((k) => !['total', 'thisMonth', 'monthLabel', 'polish', 'series', 'latest'].includes(k));
if (extra.length) fail(`better-every-day.json has unexpected keys: ${extra.join(', ')}`);


// ---- All planFeatures names and notes ----
let names = 0;
let notes = 0;
for (const cat of planCategories) {
  for (const f of cat.features) {
    names += 1;
    need('planFeatures name', f.name);
    if (f.note) {
      notes += 1;
      need('planFeatures note', f.note);
    }
  }
}

// ---- All feature-lists titles, in order, in each area's See All list ----
let listed = 0;
for (const [area, titles] of Object.entries(featureLists)) {
  const dlg = doc.getElementById(`bed-all-${slug(area)}`);
  if (!dlg || dlg.tagName !== 'DIALOG') {
    fail(`See All dialog for "${area}" (#bed-all-${slug(area)}) is missing`);
    continue;
  }
  const lis = [...dlg.querySelectorAll('ul.by-more-list > li')].map((li) => norm(li.textContent ?? ''));
  if (lis.length !== titles.length) fail(`"${area}" See All list has ${lis.length} <li>, expected ${titles.length}`);
  let reordered = false;
  titles.forEach((t, i) => {
    listed += 1;
    // One report per list: after a miss every later position shifts by one.
    if (!reordered && lis[i] !== norm(t)) {
      reordered = true;
      fail(`"${area}" See All item ${i + 1} is ${JSON.stringify(lis[i])}, expected ${JSON.stringify(norm(t))} (later positions not reported)`);
    }
    need('feature-lists title', t);
  });
}

// ---- The 13 legacy ids: attributes on elements outside any dialog ----
for (const id of LEGACY_IDS) {
  const els = doc.querySelectorAll(`[id="${id}"]`);
  if (els.length !== 1) {
    fail(`legacy id #${id} appears ${els.length} times, expected 1`);
    continue;
  }
  if (els[0].closest('dialog')) fail(`legacy id #${id} is inside a <dialog>`);
  if (els[0].closest('[aria-hidden="true"]')) fail(`legacy id #${id} is inside an aria-hidden subtree`);
}

// ---- No JSON script carries list data ----
const probes = [...Object.values(featureLists).flat(), ...planCategories.flatMap((c) => c.features.map((f) => f.name))];
for (const s of doc.querySelectorAll('script[type="application/json"]')) {
  const text = s.textContent ?? '';
  const hit = probes.find((p) => text.includes(p));
  if (hit) fail(`<script type="application/json"${s.id ? ` id="${s.id}"` : ''}> carries list data (${JSON.stringify(hit)})`);
}

// ---- Size ----
if (bytes > MAX_BYTES) fail(`built HTML is ${bytes} bytes, over the ${MAX_BYTES} byte cap`);

const kb = (bytes / 1024).toFixed(1);
if (failures.length) {
  console.error(`FAIL  ${file}  (${kb} KB)`);
  for (const f of failures.slice(0, 40)) console.error(`  - ${f}`);
  if (failures.length > 40) console.error(`  ... and ${failures.length - 40} more`);
  process.exit(1);
}
console.log(`OK    ${file}  (${kb} KB of ${MAX_BYTES / 1024} KB)`);
console.log(`      ${AREA_LINES.length} area lines and no dated list, ${names} feature names, ${notes} notes, ${listed} See All titles, ${LEGACY_IDS.length} legacy ids`);
