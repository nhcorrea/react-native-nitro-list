import type { CollectionEntry } from 'astro:content';
import {
  ALL_DOC_SLUGS,
  DEFAULT_DESCRIPTION,
  DOC_SECTIONS,
  GITHUB_URL,
  INSTALL_COMMAND,
  NPM_URL,
  PACKAGE_NAME,
  PACKAGE_VERSION,
  SITE_TITLE,
  SITE_URL,
  V2_DOC_SECTIONS,
  findDocSpec,
  isV2Slug,
} from '../config/site';

export type DocsEntry = CollectionEntry<'docs'>;

export function normalizeDocSlug(id: string): string {
  const clean = id.replace(/^\/+|\/+$/g, '');
  return clean === 'index' ? '' : clean;
}

function getAttr(attrs: string, name: string): string | undefined {
  const doubleQuoted = new RegExp(`${name}\\s*=\\s*"([^"]*)"`);
  const singleQuoted = new RegExp(`${name}\\s*=\\s*'([^']*)'`);
  const match = attrs.match(doubleQuoted) ?? attrs.match(singleQuoted);
  return match?.[1];
}

function formatBlockquote(label: string, inner: string): string {
  const lines = inner
    .trim()
    .split('\n')
    .map((line) => line.trim());
  if (lines.length === 0) return '';
  const suffix = /[?!:]$/.test(label) ? '' : ':';
  const firstLine = `> **${label}${suffix}** ${lines[0] ?? ''}`;
  const rest = lines.slice(1).map((line) => (line ? `> ${line}` : '>'));
  return [firstLine, ...rest].join('\n');
}

function transformMdxProse(prose: string): string {
  let out = prose;

  // Strip MDX ESM imports at top of prose blocks
  out = out.replace(/^\s*import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];?\s*$/gm, '');
  out = out.replace(/^\s*import\s+['"][^'"]+['"];?\s*$/gm, '');

  // Convert simple HTML formatting tags used inside MDX callouts to Markdown
  out = out.replace(/<(?:strong|b)>([\s\S]*?)<\/(?:strong|b)>/g, '**$1**');
  out = out.replace(/<(?:em|i)>([\s\S]*?)<\/(?:em|i)>/g, '*$1*');
  out = out.replace(/<code>([\s\S]*?)<\/code>/g, '`$1`');

  // Convert <LinkCard ... /> (possibly multi-line)
  out = out.replace(/<LinkCard\b([\s\S]*?)\/>/g, (_match, attrs: string) => {
    const title = getAttr(attrs, 'title') ?? 'Documentation';
    const href = getAttr(attrs, 'href') ?? '/';
    const description = getAttr(attrs, 'description');
    const resolvedHref = href.startsWith('http') ? href : `${SITE_URL}${href}`;
    return description
      ? `- [${title}](${resolvedHref}) — ${description}`
      : `- [${title}](${resolvedHref})`;
  });

  // Convert <Aside ...>...</Aside>
  out = out.replace(
    /<Aside\b([^>]*)>([\s\S]*?)<\/Aside>/g,
    (_match, attrs: string, inner: string) => {
      const rawType = getAttr(attrs, 'type') ?? 'note';
      const title =
        getAttr(attrs, 'title') ?? rawType.charAt(0).toUpperCase() + rawType.slice(1);
      return `\n${formatBlockquote(title, inner)}\n`;
    }
  );

  // Convert <TabItem label="...">...</TabItem> (dedent inner indented code fences cleanly)
  out = out.replace(
    /<TabItem\b([^>]*)>([\s\S]*?)<\/TabItem>/g,
    (_match, attrs: string, inner: string) => {
      const label = getAttr(attrs, 'label') ?? 'Option';
      const dedented = inner
        .replace(/^\n+|\n+$/g, '')
        .split('\n')
        .map((line) => line.replace(/^ {4}/, ''))
        .join('\n');
      return `\n#### ${label}\n\n${dedented}\n`;
    }
  );

  // Convert <Card title="...">...</Card>
  out = out.replace(
    /<Card\b([^>]*)>([\s\S]*?)<\/Card>/g,
    (_match, attrs: string, inner: string) => {
      const title = getAttr(attrs, 'title');
      return title ? `\n### ${title}\n\n${inner.trim()}\n` : `\n${inner.trim()}\n`;
    }
  );

  // Strip structural Starlight container tags while keeping inner content
  out = out.replace(/<\/?(?:Tabs|CardGrid|Steps|div|section|span)\b[^>]*>/g, '');

  // Strip any leftover PascalCase MDX component tags outside fenced code blocks
  out = out.replace(/<\/?[A-Z][A-Za-z0-9]*(?:\s+[\s\S]*?)?\/?>/g, '');

  return out;
}

export function mdxToCleanMarkdown(rawBody: string | undefined): string {
  if (!rawBody) return '';

  // Temporarily mask fenced code blocks and inline code spans so tags spanning across code blocks
  // (like <Tabs>/<TabItem> and <Aside>) still transform cleanly while JSX inside code stays intact.
  const codeTokens: string[] = [];
  const masked = rawBody.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g, (match) => {
    const token = `__NITRO_CODE_TOKEN_${codeTokens.length}__`;
    codeTokens.push(match);
    return token;
  });

  const transformed = transformMdxProse(masked);
  const restored = transformed.replace(/__NITRO_CODE_TOKEN_(\d+)__/g, (_match, idx: string) => {
    return codeTokens[Number(idx)] ?? '';
  });

  return restored
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function sortDocsCanonically(entries: DocsEntry[]): DocsEntry[] {
  const orderIndex = new Map<string, number>();
  ALL_DOC_SLUGS.forEach((slug, idx) => orderIndex.set(slug, idx));

  return entries
    .filter((entry) => {
      const slug = normalizeDocSlug(entry.id);
      return slug !== '' && !isV2Slug(slug);
    })
    .sort((a, b) => {
      const slugA = normalizeDocSlug(a.id);
      const slugB = normalizeDocSlug(b.id);
      const idxA = orderIndex.get(slugA) ?? Number.MAX_SAFE_INTEGER;
      const idxB = orderIndex.get(slugB) ?? Number.MAX_SAFE_INTEGER;
      if (idxA !== idxB) return idxA - idxB;
      return slugA.localeCompare(slugB);
    });
}

export function formatDocPageMarkdown(entry: DocsEntry, siteUrl = SITE_URL): string {
  const slug = normalizeDocSlug(entry.id);
  const title = entry.data.title;
  const description = entry.data.description ?? findDocSpec(slug)?.summary ?? DEFAULT_DESCRIPTION;
  const canonicalUrl = slug ? `${siteUrl}/${slug}/` : `${siteUrl}/`;
  const cleanBody = mdxToCleanMarkdown(entry.body);

  return [
    `# ${title}`,
    '',
    `> ${description}`,
    '',
    `Source: ${canonicalUrl}`,
    '',
    cleanBody,
    '',
  ].join('\n');
}

export function buildLlmsTxt(entries: DocsEntry[], siteUrl = SITE_URL): string {
  const bySlug = new Map<string, DocsEntry>();
  for (const entry of entries) {
    const slug = normalizeDocSlug(entry.id);
    if (slug) bySlug.set(slug, entry);
  }

  const lines: string[] = [
    `# ${SITE_TITLE} (${PACKAGE_NAME})`,
    '',
    `> ${DEFAULT_DESCRIPTION}`,
    '',
    `- Current package version: \`v${PACKAGE_VERSION}\``,
    `- Install: \`${INSTALL_COMMAND}\``,
    `- Required peer dependency: \`react-native-nitro-modules\` (>= 0.37.2, React Native New Architecture / Fabric)`,
    `- Optional peers: \`react-native-reanimated\` (>= 4.0.0) & \`react-native-worklets\` (>= 0.10.0) for \`experimentalUiThreadScroll\`; \`react-native-keyboard-controller\` (>= 1.21.7) for \`/keyboard\``,
    `- Entry points: \`${PACKAGE_NAME}\`, \`${PACKAGE_NAME}/template\`, \`${PACKAGE_NAME}/babel\`, \`${PACKAGE_NAME}/section-list\`, \`${PACKAGE_NAME}/keyboard\`, \`${PACKAGE_NAME}/dev\``,
    `- CLI: \`npx nitro-list-explain <path>\` (inspect Babel nativeTemplate coverage & bailout hints)`,
    `- GitHub: ${GITHUB_URL}`,
    `- npm: ${NPM_URL}`,
    '',
    '## Full Documentation Files',
    '',
    `- [Complete Documentation (Markdown Corpus)](${siteUrl}/llms-full.txt): Single concatenated Markdown file containing all pages in reading order.`,
    `- [Compact Reference (Cheat Sheet)](${siteUrl}/llms-small.txt): Token-efficient summary covering installation, quick start, key props, nativeTemplate, imperative handle, and common pitfalls.`,
    '',
  ];

  for (const section of DOC_SECTIONS) {
    lines.push(`## ${section.label}`, '');
    for (const spec of section.items) {
      const entry = bySlug.get(spec.slug);
      const title = entry?.data.title ?? spec.label;
      const summary = entry?.data.description ?? spec.summary;
      lines.push(`- [${title}](${siteUrl}/${spec.slug}.md): ${summary}`);
    }
    lines.push('');
  }

  lines.push('## Archived 2.x Documentation', '');
  for (const section of V2_DOC_SECTIONS) {
    for (const spec of section.items) {
      const entry = bySlug.get(spec.slug);
      const title = entry?.data.title ?? spec.label;
      lines.push(`- [2.x · ${title}](${siteUrl}/${spec.slug}.md)`);
    }
  }
  lines.push('');

  return lines.join('\n').trimEnd() + '\n';
}

export function buildLlmsFullTxt(entries: DocsEntry[], siteUrl = SITE_URL): string {
  const ordered = sortDocsCanonically(entries);

  const header = [
    `# ${SITE_TITLE} — Complete Documentation`,
    '',
    `> Package: \`${PACKAGE_NAME}\` v${PACKAGE_VERSION}`,
    `> Documentation Index: ${siteUrl}/llms.txt`,
    `> Compact Summary: ${siteUrl}/llms-small.txt`,
    `> Repository: ${GITHUB_URL}`,
    '',
    '---',
    '',
  ].join('\n');

  const sections = ordered.map((entry) => formatDocPageMarkdown(entry, siteUrl));
  return `${header}${sections.join('\n---\n\n')}`;
}

export function buildLlmsSmallTxt(siteUrl = SITE_URL): string {
  return `# ${SITE_TITLE} (${PACKAGE_NAME} v${PACKAGE_VERSION}) — Compact LLM Reference

> ${DEFAULT_DESCRIPTION}

- Docs index: ${siteUrl}/llms.txt
- Full corpus: ${siteUrl}/llms-full.txt
- GitHub: ${GITHUB_URL}

## Installation

\`\`\`sh
${INSTALL_COMMAND}
cd ios && pod install
\`\`\`

Requirements:
- React Native New Architecture (Fabric) enabled (developed against RN 0.86)
- \`react-native-nitro-modules\` >= 0.37.2 (only required peer dependency)
- Optional: \`react-native-reanimated\` >= 4.0.0 & \`react-native-worklets\` >= 0.10.0 (only for \`experimentalUiThreadScroll\`, \`onScrollWorklet\`, \`scrollOffsetSharedValue\`)
- Optional: \`react-native-keyboard-controller\` >= 1.21.7 (only for \`${PACKAGE_NAME}/keyboard\`)

## Quick Start

\`\`\`tsx
import { NitroList, type NitroListRenderItem } from '${PACKAGE_NAME}';

type Item = { id: string; title: string };

const renderItem: NitroListRenderItem<Item> = ({ item }) => <Row title={item.title} />;
const keyExtractor = (item: Item) => item.id;

export function MyList({ items }: { items: Item[] }) {
  return (
    <NitroList
      data={items}
      renderItem={renderItem}
      estimatedItemSize={64}
      keyExtractor={keyExtractor}
      recycleItems
    />
  );
}
\`\`\`

## Critical Rules

1. \`estimatedItemSize\` is **required** — drives initial layout until measured sizes arrive.
2. **Bounded height** is required (\`flex: 1\` inside a flex parent or explicit height) — nothing renders while viewport measures 0.
3. Enable \`recycleItems\` unless cells need fresh state per item; keep \`renderItem\` and \`ItemSeparatorComponent\` referentially stable.
4. Always provide \`keyExtractor\` for prepends, inserts, and \`maintainVisibleContentPosition\`.
5. Keep \`removeClippedSubviews\` **off** on any custom \`renderScrollComponent\`.

## Essential Props

- Core: \`data\` (auto-sparse \`>= 20,000\` items), \`dataSource\` (\`NitroListDataSource<T>\` for 100k–1M+ lists with \`O(log B)\` \`splice\`/\`move\`/\`update\`/\`reset\`), \`dataKey\` (clean dataset reset without remount), \`renderItem\`, \`estimatedItemSize\`, \`keyExtractor\`, \`getItemType\`, \`getFixedItemSize\`, \`autoFixedItemSizes\`, \`itemsAreEqual\`, \`dataVersion\`
- Recycling, Zero-Blank & Performance: \`recycleItems\`, \`drawDistance\` (default \`250\`), \`hideItemsUntilMeasured\` (native pre-draw gate), \`preventBlanking\` (\`boolean | { maxHoldMs?: number }\`, default \`32 ms\`, clamped \`0–120 ms\`), \`clipItemsToBounds\` (Android, default \`true\`), \`adaptiveRenderMode\`, \`experimentalEagerMount\`, \`prepareItem\`
- Native Media & Templates: \`getImageUris\`, \`imagePrefetchConfig\`, \`nativeTemplate\` (requires \`recycleItems\`; single-View HWUI \`RenderNode\` on Android API 29+ & \`NLTemplateCanvasCell\` on iOS powered by shared C++ \`TemplateLayoutEngine\`; full CSS/borders/shadows/typography, inline \`spans[]\`, \`gradient\`, SVG \`path\`, \`tintColor\`, \`onLongPress\`/\`pressOpacity\`/\`pressScale\`/\`androidRippleColor\`, \`numericRoll\`, \`renderIsland\` Hybrid React Islands, \`<NitroList.Draw>\`, and \`NitroTemplateRegistry\`/\`NLTemplateRegistry\`)
- Live Patching & Imperative Handle: \`ref.current.patchTemplateFields(patches)\` for \`< 0.1 ms\` in-place UI-thread field updates without chunk repacks (automatic for visible-window \`DataSource.update\`)
- Grids & Sticky: \`horizontal\`, \`numColumns\`, \`overrideItemLayout\`, \`columnWrapperStyle\`, \`snapToIndices\`, \`stickyHeaderIndices\`, \`stickyHeaderConfig\`, \`onChangeStickyIndex\`
- Anchoring & Chat: \`initialScrollIndex\`, \`initialScrollOffset\`, \`initialScrollAtEnd\`, \`maintainVisibleContentPosition\`, \`alignItemsAtEnd\`, \`maintainScrollAtEnd\`, \`anchoredEndSpace\`, \`alwaysRender\`
- Events & Viewability: \`viewabilityConfig\`, \`onViewableItemsChanged\`, \`onEndReached\`, \`onEndReachedThreshold\`, \`onStartReached\`, \`onStartReachedThreshold\`, \`onLoad\`, \`onFirstVisibleItemChanged\`, \`onItemSizeChanged\`
- UI-Thread Scroll: \`experimentalUiThreadScroll\`, \`onScrollWorklet\`, \`scrollOffsetSharedValue\`

## Opt-In Zero-JS Native Templates (\`nativeTemplate\`)

\`\`\`tsx
import { NitroList, resolveNativeImageUri, type NativeTemplateConfig } from '${PACKAGE_NAME}';

const nativeTemplate: NativeTemplateConfig<Post> = {
  enabled: true, // false falls back to renderItem
  getTemplateKey: (item) => (item.photo ? 'photo' : 'text'),
  onPress: (index, action) => { /* ... */ },
  templates: {
    text: {
      type: 'column',
      paddingHorizontal: 16,
      paddingVertical: 12,
      gap: 8,
      pressAction: 'open',
      children: [
        { type: 'text', textField: 'author', fontSize: 15, fontWeight: '600' },
        { type: 'text', textField: 'body', fontSize: 15, lineHeight: 21 },
      ],
    },
  },
  extractFields: (item) => ({
    author: item.author,
    body: item.body,
    photo: item.photo ? resolveNativeImageUri(item.photo) : null,
  }),
};
\`\`\`

## Imperative Handle (\`NitroListHandle\`)

All scroll commands return a \`Promise<void>\` that resolves when scrolling settles (or immediately if superseded):
- \`scrollToOffset({ offset, animated? })\`
- \`scrollToIndex({ index, animated?, viewPosition?, viewOffset?, viewPositionFallback? })\`
- \`scrollToEnd(animated?)\`
- \`scrollIndexIntoView({ index, animated?, viewOffset? })\`
- \`scrollItemIntoView({ item, animated?, viewOffset? })\`
- Layout getters: \`getItemOffset\`, \`getItemSize\`, \`getLayout\`, \`getTotalSize\`, \`getFirstItemOffset\`, \`getWindowSize\`, \`getAbsoluteLastScrollOffset\`, \`getAverageItemSizes\`
- Interop: \`getScrollableNode\`, \`getNativeScrollRef\`, \`reportContentInset({ bottom })\`

## Additional Entry Points & CLI

- \`${PACKAGE_NAME}/template\`: Named \`NitroListView\`..\`NitroListIsland\` & \`NitroListTemplate\` primitives (also attached as \`NitroList.View\`..\`NitroList.Island\` directly on \`NitroList\`) + \`NitroListDrawWriter\` / \`buildNitroListDrawOps\`
- \`${PACKAGE_NAME}/babel\`: Zero-dependency Babel Compiler v2 lowering JSX / \`<NitroList.*>\` directly into \`nativeTemplate\` + \`renderIsland\` (with opt-in \`autoIslands: true\`)
- \`npx nitro-list-explain <path>\`: CLI reporting native compilation coverage and actionable bailout hints
- \`${PACKAGE_NAME}/section-list\`: \`NitroSectionList\`, \`scrollToLocation\`, \`flattenSections\`, \`flatIndexForLocation\`
- \`${PACKAGE_NAME}/keyboard\`: \`KeyboardAwareNitroList\`, \`useKeyboardScrollToEnd\`, \`getKeyboardControllerModule\`
- \`${PACKAGE_NAME}/dev\`: \`NitroListBenchmarkScreen\`, \`NITRO_LIST_PERF_COMPILED\`, \`NitroListDevFlags\`, \`NITRO_LIST_DEV_FLAG_KEYS\` (and \`NitroListPerfMonitor\` from root)
`;
}
