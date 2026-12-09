// Renders public/og/providers.jpg (1200x630) from providers.template.html.
// Headless Chromium via Playwright (already a dependency); sharp encodes the JPEG.
// Run: node scripts/og/render-providers-og.mjs
import { chromium } from 'playwright';
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const logo = readFileSync(resolve(root, 'public/logo.png')).toString('base64');
const html = readFileSync(resolve(here, 'providers.template.html'), 'utf8').replace(
  '{{LOGO}}',
  `data:image/png;base64,${logo}`,
);

const browser = await chromium.launch({
  headless: true,
  // Optional: point at an already-installed headless Chromium when the
  // browser build Playwright expects has not been downloaded.
  executablePath: process.env.OG_CHROMIUM_PATH || undefined,
});
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(html, { waitUntil: 'load' });
  const png = await page.screenshot({ type: 'png' });
  const out = resolve(root, 'public/og/providers.jpg');
  await sharp(png).jpeg({ quality: 88, mozjpeg: true }).toFile(out);
  console.log(`Wrote ${out}`);
} finally {
  await browser.close();
}
