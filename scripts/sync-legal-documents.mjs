#!/usr/bin/env node
// Generates the public legal pages from the canonical markdown.
//
// THE PROBLEM THIS SOLVES
//
// The legal documents are authored in the breederhq repo, at
// packages/ui/src/legal/*.md, and rendered from there in the product. This
// site is a separate repository that Vercel builds on its own, so it cannot
// import them. Before this script, that gap was filled by hand: privacy.astro
// carried 184 lines of policy text dated February 2026 while the canonical
// Privacy Policy had moved to version 1.2 in May. The public page was serving
// a document nobody had accepted, and nothing said so.
//
// Copying text between repositories by hand always ends there. So the pages
// are GENERATED and committed, and `--check` fails when they no longer match
// the source — which is what turns "remember to update the website" into
// something CI catches.
//
//   node scripts/sync-legal-documents.mjs           # regenerate the pages
//   node scripts/sync-legal-documents.mjs --check   # fail if they are stale
//
// The generated pages are committed deliberately. A build-time fetch across
// repositories would make this site's deploy depend on another repository
// being present, which it is not on Vercel.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

// The canonical documents live in the sibling checkout. Overridable so CI can
// point at wherever it has cloned breederhq.
const LEGAL_SRC =
  process.env.BHQ_LEGAL_SOURCE ||
  resolve(repoRoot, '../breederhq/packages/ui/src/legal');

const OUT_DIR = resolve(repoRoot, 'src/pages/legal');

/**
 * The documents published here, in the order they appear to a reader. Each
 * names its current file: the version is part of the filename, so a version
 * bump is a visible edit to this list rather than a silent content change.
 */
const DOCUMENTS = [
  {
    slug: 'terms',
    file: 'terms-of-service-2.2.md',
    stripDraftHeader: true,
    title: 'Terms of Service',
    description:
      'The terms governing use of BreederHQ, covering the platform, the marketplace and the client portal.',
  },
  {
    slug: 'privacy',
    file: 'privacy-policy-1.3.md',
    stripDraftHeader: true,
    title: 'Privacy Policy',
    description:
      'How BreederHQ collects, uses, shares and protects your data across the platform and mobile apps.',
  },
  {
    slug: 'acceptable-use',
    file: 'acceptable-use-policy-1.2.md',
    stripDraftHeader: true,
    title: 'Acceptable Use Policy',
    description:
      'What is and is not permitted on BreederHQ, and how BreederHQ responds to violations.',
  },
  {
    slug: 'buyer-terms',
    file: 'buyer-terms-2.2.md',
    stripDraftHeader: true,
    title: 'Buyer Terms',
    description:
      'The terms that apply when browsing listings, joining waitlists, and buying animals or services on the BreederHQ Marketplace.',
  },
  {
    slug: 'seller-agreement',
    file: 'breeder-seller-agreement-2.2.md',
    stripDraftHeader: true,
    title: 'Breeder/Seller Agreement',
    description:
      'The agreement breeders accept when listing animals on the BreederHQ Marketplace.',
  },
  {
    slug: 'service-provider-agreement',
    file: 'service-provider-agreement-1.2.md',
    stripDraftHeader: true,
    title: 'Service Provider Agreement',
    description:
      'The agreement farriers, trainers, veterinarians, groomers, transporters and other animal-care professionals accept when offering services on BreederHQ.',
  },
  {
    slug: 'transaction-terms',
    file: 'marketplace-transaction-terms-1.3.md',
    stripDraftHeader: true,
    title: 'Marketplace Transaction Terms',
    description:
      'The terms governing transactions on the BreederHQ Marketplace, including payments, refunds, chargebacks and taxes.',
  },
  {
    slug: 'legal-definitions',
    file: 'legal-definitions-1.1.md',
    stripDraftHeader: true,
    title: 'Legal Definitions Schedule',
    description:
      'The defined terms used across BreederHQ’s user agreements, incorporated by reference into every one of them.',
  },
  {
    slug: 'electronic-signing-information',
    file: 'electronic-signing-information-1.0.md',
    stripDraftHeader: true,
    title: 'Electronic Signing Information',
    description:
      'What signing a document electronically on BreederHQ means, what to do if you do not want to sign electronically, and why to keep your records.',
  },
];

/** The date the 2.2 legal package took effect. */
const PACKAGE_EFFECTIVE_DATE = 'January 1, 2027';

/**
 * The versioned addresses of the 2.2 package. The product links to them
 * (PENDING_DOCUMENT_PATHS in the breederhq repository), so they stay: each
 * renders the same source document as its main page and declares that page as
 * its canonical. They are left out of the index, the sitemap
 * (astro.config.mjs) and site search.
 */
const VERSIONED_DOCUMENTS = [
  { slug: 'terms-2-2', of: 'terms', version: '2.2' },
  { slug: 'seller-agreement-2-2', of: 'seller-agreement', version: '2.2' },
  { slug: 'buyer-terms-2-2', of: 'buyer-terms', version: '2.2' },
  { slug: 'service-provider-agreement-1-2', of: 'service-provider-agreement', version: '1.2' },
  { slug: 'transaction-terms-1-3', of: 'transaction-terms', version: '1.3' },
  { slug: 'acceptable-use-1-2', of: 'acceptable-use', version: '1.2' },
  { slug: 'legal-definitions-1-1', of: 'legal-definitions', version: '1.1' },
  { slug: 'privacy-1-3', of: 'privacy', version: '1.3' },
].map(({ slug, of, version }) => {
  const main = DOCUMENTS.find((d) => d.slug === of);
  return {
    ...main,
    slug,
    version,
    title: `${main.title} (Version ${version})`,
    description: `Version ${version} of the BreederHQ ${main.title}, effective ${PACKAGE_EFFECTIVE_DATE}.`,
    canonical: `https://breederhq.com/legal/${of}`,
  };
});

/** A link from a previous version's notice to the current document. */
function legalLink(text, slug) {
  return `<a href="/legal/${slug}" class="text-[hsl(24,95%,45%)] underline">${text}</a>`;
}

/**
 * Where each acceptance-based document states when a new version applies to a
 * user and which version applies until then. A notice points there and makes
 * no statement of its own about who an earlier version applies to or when it
 * stopped.
 */
const APPLICABILITY_SECTION = {
  terms: 'Section 12',
  'buyer-terms': 'Section 12',
  'transaction-terms': 'Section 12',
  'acceptable-use': 'Section 11',
  'seller-agreement': 'Section 11',
  'service-provider-agreement': 'Section 11',
  'legal-definitions': 'The Purpose and Scope section',
};

/**
 * Previous versions, each at its own address: noindex, out of the sitemap and
 * site search, and listed on the index under Previous Versions. Every notice
 * names the current version and its effective date.
 */
const ARCHIVED_DOCUMENTS = [
  { slug: 'terms-2-1', of: 'terms', version: '2.1', file: 'terms-of-service-2.1.md' },
  { slug: 'privacy-1-2-1', of: 'privacy', version: '1.2.1', file: 'privacy-policy-1.2.1.md' },
  // Replaced by a version that was itself replaced, so its notice names both.
  { slug: 'privacy-1-2', of: 'privacy', version: '1.2', file: 'privacy-policy-1.2.md', supersededBy: { version: '1.2.1', date: 'December 21, 2026' } },
  { slug: 'acceptable-use-1-1', of: 'acceptable-use', version: '1.1', file: 'acceptable-use-policy-1.1.md' },
  { slug: 'buyer-terms-2-1', of: 'buyer-terms', version: '2.1', file: 'buyer-terms-2.1.md' },
  { slug: 'seller-agreement-2-1', of: 'seller-agreement', version: '2.1', file: 'breeder-seller-agreement-2.1.md' },
  { slug: 'service-provider-agreement-1-1', of: 'service-provider-agreement', version: '1.1', file: 'service-provider-agreement-1.1.md' },
  { slug: 'transaction-terms-1-2', of: 'transaction-terms', version: '1.2', file: 'marketplace-transaction-terms-1.2.md' },
  { slug: 'legal-definitions-1-0', of: 'legal-definitions', version: '1.0', file: 'legal-definitions-1.0.md' },
].map(({ slug, of, version, file, supersededBy }) => {
  const main = DOCUMENTS.find((d) => d.slug === of);
  const newer = VERSIONED_DOCUMENTS.find((d) => d.slug.startsWith(`${of}-`)).version;
  const opening = `This is an earlier version (${version}) of the ${main.title}.`;
  const current = `The current version is ${newer}, effective ${PACKAGE_EFFECTIVE_DATE}`;
  const summary = `An earlier version (${version}) of the BreederHQ ${main.title}`;
  let notice;
  let description;
  // The Privacy Policy changes for everyone by date; the others by acceptance.
  if (of !== 'privacy') {
    notice = `${opening} ${current}. ${APPLICABILITY_SECTION[of]} of the ${legalLink(`current ${main.title}`, of)} explains when version ${newer} applies to you and which version applies until then.`;
    description = `${summary}. ${current}.`;
  } else if (supersededBy) {
    const replaced = `superseded by version ${supersededBy.version}, effective ${supersededBy.date}`;
    notice = `${opening} It was ${replaced}. ${current}: ${legalLink(`read the current ${main.title}`, of)}.`;
    description = `${summary}, ${replaced}. The current version is ${newer}.`;
  } else {
    const replaced = `superseded by version ${newer}, effective ${PACKAGE_EFFECTIVE_DATE}`;
    notice = `${opening} It was ${replaced}: ${legalLink(`read the current ${main.title}`, of)}.`;
    description = `${summary}, ${replaced}.`;
  }
  return {
    slug,
    file,
    title: `${main.title} (Version ${version})`,
    description,
    unlisted: true,
    notice,
  };
});

/**
 * Pages under /legal that are written by hand because they have no canonical
 * markdown in the breederhq repository. They are listed on the index only; the
 * generator never writes or checks the pages themselves.
 */
const STANDALONE_PAGES = [
  {
    slug: 'sms-terms',
    title: 'SMS Terms',
    description:
      'The terms for BreederHQ text messages about Founders Program and Charter Members applications: what is sent, how often, how to opt out, and how to get help.',
  },
  {
    slug: 'site-terms',
    title: 'Site, Demo and Marketplace Terms',
    description:
      'The terms for anyone who visits breederhq.com, the demo or the marketplace, with or without an account, including people and software acting for them.',
  },
];

/**
 * Previous versions of hand-written pages. Listed with the other previous
 * versions on the index; like STANDALONE_PAGES, never written or checked.
 */
const STANDALONE_ARCHIVED_PAGES = [
  {
    slug: 'site-terms-1-1',
    title: 'Site, Demo and Marketplace Terms (Version 1.1)',
    description:
      'An earlier version (1.1) of the BreederHQ Site, Demo and Marketplace Terms. The current version is 1.2, effective January 1, 2027.',
  },
];

/**
 * Drops the draft status line, the unassigned proposed date and the proposed
 * publication line from a source document. Each would publish a statement
 * ("not published or in effect") that contradicts the page it sits on.
 */
function stripDraftHeader(md) {
  return md
    .split(/\r?\n/)
    .filter((l) => !/^\*\*(Status|Proposed Effective Date|Proposed publication):\*\*/.test(l))
    .join('\n');
}

/** Escape a value being interpolated into an Astro frontmatter string. */
function jsString(value) {
  return JSON.stringify(String(value));
}

/**
 * Minimal markdown to HTML. Deliberately small: these documents use a narrow
 * subset — headings, paragraphs, bullets, bold, italic, links, horizontal
 * rules and tables — and a full parser would be a dependency this site does
 * not otherwise need. Anything unrecognised passes through as a paragraph,
 * so an unexpected construct degrades to plain text rather than vanishing.
 */
function renderMarkdown(md) {
  const escapeHtml = (s) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  // Inline: bold, italic, links. Applied after escaping so document text
  // cannot inject markup.
  const inline = (s) =>
    escapeHtml(s)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
      // Underscore emphasis, only when the underscores bound the whole span
      // (not inside a word or identifier).
      .replace(/(^|[^\w])_([^_]+)_(?!\w)/g, '$1<em>$2</em>')
      .replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        '<a href="$2" class="text-[hsl(24,95%,45%)] underline">$1</a>',
      );

  const lines = md.split(/\r?\n/);
  const out = [];
  let para = [];
  let list = null;
  let table = null;

  const flushPara = () => {
    if (para.length) {
      out.push(`<p class="mb-4 text-gray-700 leading-relaxed">${inline(para.join(' '))}</p>`);
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push(
        `<ul class="mb-4 ml-6 list-disc space-y-2 text-gray-700">${list
          .map((li) => `<li>${inline(li)}</li>`)
          .join('')}</ul>`,
      );
      list = null;
    }
  };
  const flushTable = () => {
    if (table && table.rows.length) {
      const head = table.rows[0];
      const body = table.rows.slice(1);
      out.push(
        `<div class="mb-6 overflow-x-auto"><table class="w-full text-left text-sm text-gray-700">` +
          `<thead><tr>${head.map((c) => `<th class="border-b border-gray-300 py-2 pr-4 font-semibold">${inline(c)}</th>`).join('')}</tr></thead>` +
          `<tbody>${body
            .map(
              (r) =>
                `<tr>${r.map((c) => `<td class="border-b border-gray-100 py-2 pr-4 align-top">${inline(c)}</td>`).join('')}</tr>`,
            )
            .join('')}</tbody></table></div>`,
      );
    }
    table = null;
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushTable();
  };

  for (const raw of lines) {
    const line = raw.trimEnd();

    if (!line.trim()) {
      flushAll();
      continue;
    }

    // Table rows. The separator row (|---|---|) is skipped.
    if (/^\s*\|/.test(line)) {
      flushPara();
      flushList();
      const cells = line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      table = table || { rows: [] };
      table.rows.push(cells);
      continue;
    }
    flushTable();

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      const size =
        level === 1
          ? 'text-3xl font-bold mt-10 mb-4'
          : level === 2
            ? 'text-2xl font-semibold mt-8 mb-3'
            : level === 3
              ? 'text-xl font-semibold mt-6 mb-2'
              : 'text-lg font-semibold mt-4 mb-2';
      out.push(`<h${level} class="${size} text-gray-900">${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^---+$/.test(line.trim())) {
      flushAll();
      out.push('<hr class="my-8 border-gray-200" />');
      continue;
    }

    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      flushPara();
      list = list || [];
      list.push(bullet[1]);
      continue;
    }
    flushList();

    para.push(line.trim());
  }
  flushAll();

  return out.join('\n        ');
}

/** The page source for one document. */
function renderPage(doc, html) {
  return `---
// GENERATED FILE — DO NOT EDIT.
//
// Written by scripts/sync-legal-documents.mjs from the canonical document at
// packages/ui/src/legal/${doc.file} in the breederhq repository. Editing this
// file by hand puts the public page out of step with the document users
// actually accept, which is the failure this generation exists to prevent.
//
// To change the text, edit the source document and re-run:
//   node scripts/sync-legal-documents.mjs
import BaseLayout from '../../layouts/BaseLayout.astro';

const breadcrumbs = [
  { name: 'Home', url: '/' },
  { name: 'Legal', url: '/legal' },
  { name: ${jsString(doc.title)}, url: ${jsString('/legal/' + doc.slug)} }
];
---

<BaseLayout
  title=${jsString(doc.title + ' - BreederHQ')}
  description=${jsString(doc.description)}
  breadcrumbs={breadcrumbs}${doc.unlisted || doc.canonical ? '\n  excludeFromSearch' : ''}${doc.unlisted ? '\n  noindex' : ''}${doc.canonical ? '\n  canonicalOverride=' + jsString(doc.canonical) : ''}
>
  <main>
    <section class="py-16 bg-white">
      <div class="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        ${doc.notice ? `<p class="mb-8 rounded-md border border-amber-300 bg-amber-50 p-4 text-gray-900">${doc.notice}</p>\n\n        ` : ''}${html}

        <div class="mt-12 pt-8 border-t border-gray-200 text-sm text-gray-600">
          <p>
            Questions about this document can go to
            <a href="mailto:legal@breederhq.com" class="text-[hsl(24,95%,45%)] underline">legal@breederhq.com</a>.
          </p>
          <p class="mt-3">
            <a href="/legal" class="text-[hsl(24,95%,45%)] underline">All legal documents</a>
          </p>
        </div>
      </div>
    </section>
  </main>
</BaseLayout>
`;
}

/** The index page listing every document. */
function renderIndex(docs, previous = []) {
  const renderItems = (list) =>
    list
      .map(
        (d) => `          <li class="border-b border-gray-100 py-4">
            <a href=${jsString('/legal/' + d.slug)} class="text-lg font-semibold text-[hsl(24,95%,45%)] underline">${d.title}</a>
            <p class="mt-1 text-gray-700">${d.description}</p>
          </li>`,
      )
      .join('\n');
  const items = renderItems(docs);
  const previousSection = previous.length
    ? `
        <h2 class="text-2xl font-semibold text-gray-900 mt-12 mb-3">Previous Versions</h2>
        <p class="text-gray-700 mb-4">
          The current version of each document is listed above. Each previous
          version opens with a notice that names the current version and links to it.
        </p>
        <ul class="list-none p-0">
${renderItems(previous)}
        </ul>`
    : '';

  return `---
// GENERATED FILE — DO NOT EDIT. See scripts/sync-legal-documents.mjs.
import BaseLayout from '../../layouts/BaseLayout.astro';

const breadcrumbs = [
  { name: 'Home', url: '/' },
  { name: 'Legal', url: '/legal' }
];
---

<BaseLayout
  title="Legal - BreederHQ"
  description="The agreements and policies governing use of BreederHQ, for breeders, service providers and buyers."
  breadcrumbs={breadcrumbs}
>
  <main>
    <section class="py-16 bg-white">
      <div class="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <h1 class="text-4xl font-bold tracking-tight text-gray-900 mb-6">Legal</h1>
        <p class="text-lg text-gray-700 mb-8">
          These are the agreements and policies that govern use of BreederHQ.
          Which of them apply to you depends on how you use the platform.
        </p>
        <ul class="list-none p-0">
${items}
        </ul>${previousSection}
        <div class="mt-12 pt-8 border-t border-gray-200 text-sm text-gray-600">
          <p>
            Questions can go to
            <a href="mailto:legal@breederhq.com" class="text-[hsl(24,95%,45%)] underline">legal@breederhq.com</a>.
          </p>
        </div>
      </div>
    </section>
  </main>
</BaseLayout>
`;
}

async function main() {
  const check = process.argv.includes('--check');

  if (!existsSync(LEGAL_SRC)) {
    // The generated pages are committed, so a build without the source
    // checkout still ships the right content — it simply cannot verify that it
    // is current. Vercel builds this repository alone, so this is the normal
    // case there and must not fail the deploy. The check earns its keep
    // locally and in CI, where the sibling checkout exists.
    if (check) {
      console.warn(
        `[sync-legal] Source documents not available (${LEGAL_SRC}); skipping the staleness check.`,
      );
      console.warn(
        '[sync-legal] The committed pages will be published as they stand.',
      );
      return;
    }
    console.error(`[sync-legal] Source documents not found: ${LEGAL_SRC}`);
    console.error(
      'Set BHQ_LEGAL_SOURCE to the legal directory in the breederhq repository.',
    );
    process.exit(1);
  }

  await mkdir(OUT_DIR, { recursive: true });

  const generated = [];
  let stale = [];

  for (const doc of [...DOCUMENTS, ...VERSIONED_DOCUMENTS, ...ARCHIVED_DOCUMENTS]) {
    const srcPath = resolve(LEGAL_SRC, doc.file);
    if (!existsSync(srcPath)) {
      console.error(`[sync-legal] Missing source document: ${srcPath}`);
      console.error(
        `The DOCUMENTS list names ${doc.file}. If the version moved, update the list.`,
      );
      process.exit(1);
    }

    const rawMd = await readFile(srcPath, 'utf8');
    const md = doc.stripDraftHeader ? stripDraftHeader(rawMd) : rawMd;
    const page = renderPage(doc, renderMarkdown(md));
    const outPath = resolve(OUT_DIR, `${doc.slug}.astro`);

    const existing = existsSync(outPath) ? await readFile(outPath, 'utf8') : null;
    const changed = existing !== page;

    if (changed) {
      if (check) {
        stale.push(`${doc.slug}.astro (from ${doc.file})`);
      } else {
        await writeFile(outPath, page, 'utf8');
        console.log(`[sync-legal] wrote src/pages/legal/${doc.slug}.astro`);
      }
    }
    generated.push(doc);
  }

  const indexPage = renderIndex(
    [...DOCUMENTS.filter((d) => !d.unlisted), ...STANDALONE_PAGES],
    [...ARCHIVED_DOCUMENTS, ...STANDALONE_ARCHIVED_PAGES],
  );
  const indexPath = resolve(OUT_DIR, 'index.astro');
  const existingIndex = existsSync(indexPath) ? await readFile(indexPath, 'utf8') : null;
  if (existingIndex !== indexPage) {
    if (check) {
      stale.push('index.astro');
    } else {
      await writeFile(indexPath, indexPage, 'utf8');
      console.log('[sync-legal] wrote src/pages/legal/index.astro');
    }
  }

  if (check) {
    if (stale.length) {
      console.error(
        '\n[sync-legal] The published legal pages are OUT OF DATE with the canonical documents:\n',
      );
      for (const s of stale) console.error(`  - ${s}`);
      console.error(
        '\nRun `node scripts/sync-legal-documents.mjs` and commit the result.\n' +
          'A stale page publishes a document nobody accepted.',
      );
      process.exit(1);
    }
    console.log(
      `[sync-legal] up to date (${DOCUMENTS.length} documents, ${VERSIONED_DOCUMENTS.length} versioned, ${ARCHIVED_DOCUMENTS.length} archived)`,
    );
    return;
  }

  console.log(`[sync-legal] ${generated.length} documents synced`);
}

main().catch((err) => {
  console.error('[sync-legal] failed:', err);
  process.exit(1);
});
