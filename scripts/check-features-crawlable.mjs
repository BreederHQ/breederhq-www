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
 *   - all 472 update titles, as exactly 472 <li> in the What Shipped <ol>;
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
 * The expected data is read from the committed sources (year-one-updates.json,
 * feature-lists.json, planFeatures.ts), so the checker cannot drift from them. planFeatures.ts
 * is TypeScript; Node 24 strips its types on import. Older Node: run through `npx tsx`.
 */
import { readFileSync, statSync } from 'node:fs';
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
const updates = readJson('src/data/year-one-updates.json');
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

// ---- All 472 update titles, as exactly 472 <li> in the What Shipped <ol> ----
const ol = doc.querySelector('section#all ol');
if (!ol) {
  fail('the What Shipped <ol> (section#all ol) is missing');
} else {
  const lis = [...ol.children].filter((c) => c.tagName === 'LI');
  if (lis.length !== updates.length) fail(`What Shipped <ol> has ${lis.length} <li>, expected ${updates.length}`);
  const got = new Map();
  for (const li of lis) {
    const t = norm(li.querySelector('span')?.textContent ?? '');
    got.set(t, (got.get(t) ?? 0) + 1);
    if (!li.querySelector('time[datetime]')) fail(`<li> without a <time datetime>: ${JSON.stringify(t)}`);
  }
  const want = new Map();
  for (const [, title] of updates) want.set(norm(title), (want.get(norm(title)) ?? 0) + 1);
  for (const [t, n] of want) if ((got.get(t) ?? 0) < n) fail(`update title missing from the What Shipped list: ${JSON.stringify(t)}`);
}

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
const probes = [...updates.map((u) => u[1]), ...Object.values(featureLists).flat(), ...planCategories.flatMap((c) => c.features.map((f) => f.name))];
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
console.log(`      ${updates.length} update titles in ${updates.length} <li>, ${names} feature names, ${notes} notes, ${listed} See All titles, ${LEGACY_IDS.length} legacy ids`);
