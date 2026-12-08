// /llms-full.txt: the full plain-text body of the site's machine-readable sources, in one file.
//
// Built from the same files the site already publishes (public/llms.txt, public/pricing.md,
// public/checklist.md and the public/okf/ bundle), so this file cannot drift from them: edit those
// files and the next build regenerates this one. Each section is headed by the canonical URL of
// the source it came from. Rendered at build time (static output), served as text/plain.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIRoute } from 'astro';

const SITE = 'https://breederhq.com';
const PUBLIC_DIR = join(process.cwd(), 'public');

type Source = { file: string; url: string; title: string };

// Order matters: the overview first, then the OKF bundle, then pricing and the checklist.
const SOURCES: Source[] = [
  { file: 'llms.txt', url: `${SITE}/llms.txt`, title: 'BreederHQ overview (llms.txt)' },
  { file: 'okf/product.md', url: `${SITE}/okf/product.md`, title: 'Product and features' },
  { file: 'okf/audiences.md', url: `${SITE}/okf/audiences.md`, title: 'Audiences' },
  { file: 'okf/species.md', url: `${SITE}/okf/species.md`, title: 'Species supported' },
  { file: 'okf/differentiation.md', url: `${SITE}/okf/differentiation.md`, title: 'Comparisons and differentiation' },
  { file: 'okf/trust.md', url: `${SITE}/okf/trust.md`, title: 'Trust and identity posture' },
  { file: 'okf/pricing.md', url: `${SITE}/okf/pricing.md`, title: 'Access and pricing (knowledge bundle)' },
  { file: 'pricing.md', url: `${SITE}/pricing.md`, title: 'Pricing (machine-readable)' },
  { file: 'checklist.md', url: `${SITE}/checklist.md`, title: 'Breeder software checklist' },
  { file: 'okf/glossary.md', url: `${SITE}/okf/glossary.md`, title: 'Glossary' },
];

/** Drops a leading YAML frontmatter block, if any, and trims the body. */
function stripFrontmatter(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return normalized.trim();
  const end = normalized.indexOf('\n---', 4);
  return (end === -1 ? normalized : normalized.slice(end + 4)).trim();
}

export const GET: APIRoute = () => {
  const sections = SOURCES.map(({ file, url, title }) => {
    const body = stripFrontmatter(readFileSync(join(PUBLIC_DIR, file), 'utf8'));
    return `${'='.repeat(72)}\nSOURCE: ${url}\nSECTION: ${title}\n${'='.repeat(72)}\n\n${body}`;
  });

  const header = [
    '# BreederHQ: Full Text for AI Agents',
    `# ${SITE}`,
    '',
    '> The complete plain-text content of BreederHQ\'s machine-readable pages in one file: product overview, features, audiences, species, comparisons, trust posture, access and pricing, and the breeder software checklist. Each section is headed by its canonical URL. A shorter index is at https://breederhq.com/llms.txt.',
    '',
  ].join('\n');

  const body = `${header}\n${sections.join('\n\n')}\n`;

  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
