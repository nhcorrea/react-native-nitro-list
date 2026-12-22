import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(websiteRoot, 'dist');
const docsContentDir = join(websiteRoot, 'src', 'content', 'docs');

const failures = [];

function fail(message) {
  failures.push(message);
}

function readNonEmptyText(relPath) {
  const fullPath = join(distDir, relPath);
  if (!existsSync(fullPath)) {
    fail(`Missing required build output: dist/${relPath}`);
    return null;
  }
  const content = readFileSync(fullPath, 'utf8');
  if (!content.trim()) {
    fail(`Empty build output: dist/${relPath}`);
    return null;
  }
  return content;
}

function verifyPng(relPath) {
  const fullPath = join(distDir, relPath);
  if (!existsSync(fullPath)) {
    fail(`Missing required PNG output: dist/${relPath}`);
    return;
  }
  const bytes = readFileSync(fullPath);
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    fail(`Invalid PNG header in dist/${relPath}`);
  }
}

function extractProseOutsideCode(markdown) {
  const segments = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g);
  return segments.filter((_segment, index) => index % 2 === 0).join('\n');
}

function assertCleanMarkdown(relPath, markdown) {
  const prose = extractProseOutsideCode(markdown);
  const leakedPatterns = [
    { label: 'MDX import statement', regex: /^\s*import\s+[\s\S]*?\s+from\s+['"][^'"]+['"]/m },
    { label: 'raw <Aside> tag', regex: /<\/?Aside\b/ },
    { label: 'raw <Tabs> tag', regex: /<\/?Tabs\b/ },
    { label: 'raw <TabItem> tag', regex: /<\/?TabItem\b/ },
    { label: 'raw <Card> tag', regex: /<\/?Card\b/ },
    { label: 'raw <CardGrid> tag', regex: /<\/?CardGrid\b/ },
    { label: 'raw <LinkCard> tag', regex: /<\/?LinkCard\b/ },
    { label: 'raw <Steps> tag', regex: /<\/?Steps\b/ },
  ];

  for (const { label, regex } of leakedPatterns) {
    if (regex.test(prose)) {
      fail(`dist/${relPath} contains leaked MDX syntax (${label}) outside code fences`);
    }
  }
}

function discoverDocSlugs(dir) {
  const slugs = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      slugs.push(...discoverDocSlugs(fullPath));
    } else if (entry.endsWith('.mdx') || entry.endsWith('.md')) {
      const rel = relative(docsContentDir, fullPath).split(/[\\/]/).join(posix.sep);
      const slug = rel.replace(/\.(mdx|md)$/, '');
      if (slug !== 'index') {
        slugs.push(slug);
      }
    }
  }
  return slugs.sort();
}

if (!existsSync(distDir)) {
  console.error('dist/ directory does not exist — run `npm run build` first');
  process.exit(1);
}

const homeHtml = readNonEmptyText('index.html');
const notFoundHtml = readNonEmptyText('404.html');
const sitemapXml = readNonEmptyText('sitemap-index.xml');
const sitemapUrlsXml = readNonEmptyText('sitemap-0.xml');
const robotsTxt = readNonEmptyText('robots.txt');
const llmsTxt = readNonEmptyText('llms.txt');
const llmsFullTxt = readNonEmptyText('llms-full.txt');
const llmsSmallTxt = readNonEmptyText('llms-small.txt');
const repository = 'nhcorrea/react-native-nitro-list';
const githubUrl = `https://github.com/${repository}`;
const githubTokens = [
  `href="${githubUrl}"`,
  `"codeRepository":"${githubUrl}"`,
];
for (const [file, text] of Object.entries({
  'llms.txt': llmsTxt,
  'llms-full.txt': llmsFullTxt,
  'llms-small.txt': llmsSmallTxt,
})) {
  if (!text?.includes(githubUrl)) fail(`dist/${file} is missing the repository link`);
}
readNonEmptyText('site.webmanifest');
verifyPng('og-image.png');
const banner = join(distDir, 'images/nitrolist-banner.jpg');
if (!existsSync(banner) || !readFileSync(banner).subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
  fail('Missing or invalid README banner');
}
verifyPng('favicon-48x48.png');
verifyPng('favicon-96x96.png');
verifyPng('apple-touch-icon.png');

if (robotsTxt) {
  for (const token of ['Allow: /', 'Sitemap:', 'llms.txt']) {
    if (!robotsTxt.includes(token)) {
      fail(`dist/robots.txt is missing "${token}"`);
    }
  }
}

if (sitemapXml && !sitemapXml.includes('sitemap-0.xml')) {
  fail('dist/sitemap-index.xml does not reference sitemap-0.xml');
}

if (sitemapUrlsXml) {
  if (!sitemapUrlsXml.includes('<lastmod>')) {
    fail('dist/sitemap-0.xml is missing <lastmod> timestamps');
  }
  if (sitemapUrlsXml.includes('/404')) {
    fail('dist/sitemap-0.xml should exclude 404 route');
  }
}

if (notFoundHtml) {
  if (!notFoundHtml.includes('noindex, nofollow')) {
    fail('dist/404.html is missing "noindex, nofollow" robots directive');
  }
  for (const unwanted404 of ['/og/404.png', '/404.md', 'TechArticle', 'rel="canonical"']) {
    if (notFoundHtml.includes(unwanted404)) {
      fail(`dist/404.html should not include "${unwanted404}"`);
    }
  }
}

if (homeHtml) {
  for (const token of [
    '<title>NitroList — C++-powered lists for React Native</title>',
    'rel="canonical"',
    'property="og:type" content="website"',
    'property="og:image"',
    '/og-image.png',
    'application/ld+json',
    'SoftwareSourceCode',
    'SoftwareApplication',
    '"sameAs"',
    'nl-hero-cinema',
    'nitro-hero-stage',
    'data-hero-canvas',
    'data-car-src',
    '<noscript>',
    'C++-powered lists for React Native.',
    'nl-editorial-grid',
    'nl-landing-header',
    'nl-landing-cta',
    'nl-brand-wordmark',
    'Get started',
    ...githubTokens,
    'nl-landing-github',
    'href="https://www.npmjs.com/package/@nhcorrea/react-native-nitro-list"',
    'nl-landing-npm',
    'yarn add @nhcorrea/react-native-nitro-list react-native-nitro-modules',
    'bun add @nhcorrea/react-native-nitro-list react-native-nitro-modules',
  ]) {
    if (!homeHtml.includes(token)) {
      fail(`dist/index.html is missing "${token}"`);
    }
  }
  for (const unwanted of [
    '| NitroList</title>',
    'Only requires',
    'iOS &amp; Android Fabric',
    '#eab308',
    '#10b981',
    '<site-search',
    'nl-header-nav',
    'NITRO ENGINE',
    'data-hero-toggle',
    'data-hero-speed',
    'data-gh-stars',
    'data-gh-stars-count',
    'nl-gh-stars',
  ]) {
    if (homeHtml.includes(unwanted)) {
      fail(`dist/index.html still contains removed token "${unwanted}"`);
    }
  }
}

const astroDir = join(distDir, '_astro');
let heroScriptBundle = null;
let heroScriptBytes = 0;

if (existsSync(astroDir)) {
  for (const entry of readdirSync(astroDir)) {
    const fullPath = join(astroDir, entry);
    if (entry.endsWith('.css')) {
      const css = readFileSync(fullPath, 'utf8');
      for (const oldColor of ['#eab308', '#fde047', '#10b981', '#047857']) {
        if (css.toLowerCase().includes(oldColor)) {
          fail(`dist/_astro/${entry} still contains legacy color ${oldColor}`);
        }
      }
    } else if (entry.endsWith('.js') && entry.includes('HeroStage')) {
      heroScriptBundle = entry;
      heroScriptBytes = statSync(fullPath).size;
      if (heroScriptBytes > 45000) {
        fail(`dist/_astro/${entry} is too large (${heroScriptBytes} B > 45000 B)`);
      }
    }
  }
}

if (!heroScriptBundle) {
  fail('Expected dedicated HeroStage JS chunk under dist/_astro/');
} else if (homeHtml && !homeHtml.includes(heroScriptBundle)) {
  fail(`dist/index.html does not reference HeroStage chunk ${heroScriptBundle}`);
}

const ipTerms = ['senna', 'ayrton', 'mclaren', 'marlboro', 'interlagos'];
function scanForForbiddenTerms(dir) {
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      scanForForbiddenTerms(fullPath);
    } else if (/\.(astro|ts|tsx|js|mjs|mdx|md|html|css|svg|txt)$/.test(entry)) {
      const lower = readFileSync(fullPath, 'utf8').toLowerCase();
      if (entry.endsWith('.html') && countOccurrences(lower, '<vercel-analytics') !== 1) {
        fail(`Expected one analytics component in ${relative(distDir, fullPath)}`);
      }
      for (const term of ipTerms) {
        if (lower.includes(term)) {
          fail(`Forbidden trademarked term "${term}" found in ${relative(websiteRoot, fullPath)}`);
        }
      }
    }
  }
}
scanForForbiddenTerms(join(websiteRoot, 'src'));
scanForForbiddenTerms(distDir);

const docSlugs = discoverDocSlugs(docsContentDir);
if (docSlugs.length === 0) {
  fail('No documentation slugs discovered under src/content/docs');
}

if (llmsTxt) {
  for (const token of ['# NitroList', '/llms-full.txt', '/llms-small.txt']) {
    if (!llmsTxt.includes(token)) {
      fail(`dist/llms.txt is missing "${token}"`);
    }
  }
  for (const slug of docSlugs) {
    if (!llmsTxt.includes(`/${slug}.md`)) {
      fail(`dist/llms.txt is missing link to /${slug}.md`);
    }
  }
}

if (llmsFullTxt) {
  assertCleanMarkdown('llms-full.txt', llmsFullTxt);
  if (!llmsFullTxt.includes('<NitroList')) {
    fail('dist/llms-full.txt lost TSX <NitroList> examples during MDX cleanup');
  }
  if (!llmsFullTxt.includes('#### npm')) {
    fail('dist/llms-full.txt did not preserve <TabItem label="npm"> as #### npm');
  }
  if (!llmsFullTxt.includes('> **Single required peer dependency:**')) {
    fail('dist/llms-full.txt did not preserve <Aside> callouts as Markdown blockquotes');
  }
}

if (llmsSmallTxt && !llmsSmallTxt.includes('<NitroList')) {
  fail('dist/llms-small.txt is missing <NitroList> quick-start snippet');
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

for (const slug of docSlugs) {
  const htmlRel = `${slug}/index.html`;
  const html = readNonEmptyText(htmlRel);
  if (html) {
    for (const token of [
      'rel="canonical"',
      'property="og:image"',
      `/og/${slug}.png`,
      'application/ld+json',
      'TechArticle',
      'BreadcrumbList',
      'rel="alternate" type="text/markdown"',
      'nl-sidebar-top',
      'nl-sidebar-footer',
      'nl-theme-toggle',
      'nl-brand-wordmark',
      'data-nl-open-search',
      ...githubTokens,
      'href="https://www.npmjs.com/package/@nhcorrea/react-native-nitro-list"',
    ]) {
      if (!html.includes(token)) {
        fail(`dist/${htmlRel} is missing "${token}"`);
      }
    }
    if (html.includes('data-gh-stars') || html.includes('nl-sidebar-stars')) {
      fail(`dist/${htmlRel} still contains GitHub star counter markup`);
    }
    const descMatch = html.match(/<meta name="description" content="([^"]*)"/);
    if (!descMatch) {
      fail(`dist/${htmlRel} is missing <meta name="description">`);
    } else if (descMatch[1].length > 160) {
      fail(
        `dist/${htmlRel} <meta name="description"> is ${descMatch[1].length} chars (> 160)`
      );
    }
    const siteSearchCount = countOccurrences(html, '<site-search');
    if (siteSearchCount !== 1) {
      fail(`dist/${htmlRel} must contain exactly 1 <site-search> (found ${siteSearchCount})`);
    }
    const searchRootCount = countOccurrences(html, 'id="starlight__search"');
    if (searchRootCount !== 1) {
      fail(
        `dist/${htmlRel} must contain exactly 1 id="starlight__search" (found ${searchRootCount})`
      );
    }
    if (html.includes('data-hero-canvas') || (heroScriptBundle && html.includes(heroScriptBundle))) {
      fail(`dist/${htmlRel} unexpectedly includes HeroStage canvas or script`);
    }
  }

  const mdRel = `${slug}.md`;
  const md = readNonEmptyText(mdRel);
  if (md) {
    if (!md.startsWith('# ')) {
      fail(`dist/${mdRel} does not start with an H1 heading`);
    }
    assertCleanMarkdown(mdRel, md);
  }

  verifyPng(`og/${slug}.png`);
}

if (failures.length > 0) {
  console.error(`Website verification failed with ${failures.length} issue(s):`);
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log(
  `Website verification OK — ${docSlugs.length} doc pages, ${docSlugs.length + 1} OG PNGs, ` +
    `hero JS ${heroScriptBundle} (${heroScriptBytes} B), ` +
    `llms.txt (${llmsTxt.length} B), llms-small.txt (${llmsSmallTxt.length} B), ` +
    `llms-full.txt (${llmsFullTxt.length} B)`
);
