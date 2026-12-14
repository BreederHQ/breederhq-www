// Builds src/data/feature-lists.json: the "See All" list for each area of the
// Better Every Day page, from the product's help article titles (one article per
// thing a breeder can do).
//
// Usage: node scripts/build-feature-lists.mjs <path-to-breederhq-repo>
//
// Reads <repo>/docs/help/articles/<folder>/**/*.md, takes each article's title,
// drops titles that are not product capabilities or that site copy rules forbid,
// groups the rest by area and writes the sorted, de-duplicated lists. The area
// names match AREAS in src/lib/betterEveryDay.ts. Rerun after the help articles
// change; the output is committed so a refresh is reproducible and reviewable.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = process.argv[2];
if (!repo) {
  console.error("Usage: node scripts/build-feature-lists.mjs <path-to-breederhq-repo>");
  process.exit(2);
}
const root = path.join(repo, "docs", "help", "articles");
if (!fs.existsSync(root)) {
  console.error(`No help articles folder at ${root}`);
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const outFile = path.join(here, "..", "src", "data", "feature-lists.json");

// Area names, in page order. Must match AREAS in src/lib/betterEveryDay.ts.
const AREAS = [
  "Breeding",
  "Offspring and Rearing",
  "Buyers and Waitlist",
  "Contracts and Money",
  "Animals and Health",
  "Genetics and Pedigree",
  "Storefront and Marketplace",
  "Scout",
  "Mobile",
  "Every Day",
];

// Help folder -> area index. Folders not listed are skipped.
const FOLDER = {
  breeding: 0,
  offspring: 1,
  waitlist: 2,
  contacts: 2,
  portal: 2,
  contracts: 3,
  finance: 3,
  animals: 4,
  media: 4,
  genetics: 5,
  bloodlines: 5,
  marketplace: 6,
  marketing: 6,
  mobile: 8,
  "getting-started": 9,
  communications: 9,
  herd: 9,
};

// Title keywords that move an article to a different area than its folder.
const RULES = [
  [/\bscout\b/i, 7],
  [/\b(mobile|phone|tablet|face id|fingerprint)\b/i, 8],
  [/\bcontract|sign(ing|ed)?\b|fill & sign/i, 3],
  [/invoice|deposit|payment|expense|credit|refund|receipt|\btax\b|pric(e|ing)|discount|money|financ|mileage|ledger/i, 3],
  [/genetic|pedigree|coat colou?r|\bcoi\b|carrier|bloodline|progeny|ancestor/i, 5],
];

// Titles that are account upkeep, onboarding, internal or retired, or that
// carry words the site's copy rules forbid. The first group is the mockup's
// DROP filter; the second group adds the copy-rule words and an exclamation
// point, so a banned word can never reach the public page.
const DROP = new RegExp(
  [
    "retired", "found(ers|ing)", "\\bAI\\b", "billing", "subscription", "super admin", "password",
    "email address", "support", "welcome to", "paused registration", "breeder cloud", "boost",
    "listing fees", "closing your", "setting up your account", "latest version",
    "navigating the platform", "module tours", "replaying", "coaching", "you're on breederhq",
    "verif", "business name", "archive, delete and trash",
    // Copy-rule words and punctuation.
    "\\brail\\b", "tenant", "unlock", "empower", "!",
    // Dog-specific words: this list appears on a shared, species-neutral page.
    "\\bpupp(y|ies)\\b", "whelp",
  ].join("|"),
  "i",
);

function walk(dir) {
  return fs.readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return fs.statSync(p).isDirectory() ? walk(p) : p.endsWith(".md") ? [p] : [];
  });
}

function titleOf(file) {
  const s = fs.readFileSync(file, "utf8");
  const m = s.match(/^title:\s*["']?(.+?)["']?\s*$/m) || s.match(/^#\s+(.+)$/m);
  return m ? m[1] : path.basename(file, ".md");
}

const lists = AREAS.map(() => new Set());
for (const folder of fs.readdirSync(root)) {
  const dir = path.join(root, folder);
  if (!fs.statSync(dir).isDirectory() || !(folder in FOLDER)) continue;
  for (const file of walk(dir)) {
    // Em dashes become a colon; whitespace is normalized.
    const title = titleOf(file)
      .replace(/\s+/g, " ")
      .replace(/\s*—\s*/g, ": ")
      .replace(/\s+:/g, ":")
      .trim();
    if (!title || DROP.test(title)) continue;
    let g = FOLDER[folder];
    for (const [re, to] of RULES) {
      if (re.test(title)) {
        g = to;
        break;
      }
    }
    // Buyer-facing breeding articles belong with buyers.
    if (g === 0 && /\b(waitlist|buyer|placement|go-home|pickup)\b/i.test(title)) g = 2;
    lists[g].add(title);
  }
}

const data = {};
AREAS.forEach((name, i) => {
  data[name] = [...lists[i]].sort((a, b) => a.localeCompare(b));
});
fs.writeFileSync(outFile, JSON.stringify(data, null, 1) + "\n");
let total = 0;
for (const n of AREAS) {
  total += data[n].length;
  console.log(n, data[n].length);
}
console.log("total", total);
