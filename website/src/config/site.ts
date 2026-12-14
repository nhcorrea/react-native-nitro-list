import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface RootPackageJson {
  name: string;
  version: string;
  description: string;
  license: string;
  author: string;
}

function readRootPackageJson(): RootPackageJson {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../../package.json'),
    resolve(here, '../../../../package.json'),
    resolve(process.cwd(), '../package.json'),
    resolve(process.cwd(), 'package.json'),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as Partial<RootPackageJson>;
      if (parsed.name === '@nhcorrea/react-native-nitro-list' && parsed.version) {
        return {
          name: parsed.name,
          version: parsed.version,
          description:
            parsed.description ??
            'Ultra-fast C++ drop-in FlatList replacement for React Native powered by Nitro Modules.',
          license: parsed.license ?? 'MIT',
          author: parsed.author ?? 'Nathã Corrêa',
        };
      }
    } catch {
      // Try next candidate
    }
  }

  return {
    name: '@nhcorrea/react-native-nitro-list',
    version: '3.0.0',
    description:
      'Ultra-fast C++ drop-in FlatList replacement for React Native powered by Nitro Modules.',
    license: 'MIT',
    author: 'Nathã Corrêa',
  };
}

function normalizeUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withProtocol.replace(/\/+$/, '');
}

const rootPkg = readRootPackageJson();

export const SITE_URL: string =
  normalizeUrl(process.env.SITE_URL) ??
  normalizeUrl(process.env.VERCEL_PROJECT_PRODUCTION_URL) ??
  normalizeUrl(process.env.CF_PAGES_URL) ??
  'https://nitrolist.dev';

export const SITE_TITLE = 'NitroList';
export const PACKAGE_NAME = rootPkg.name;
export const PACKAGE_VERSION = rootPkg.version;
export const AUTHOR_NAME = rootPkg.author;
export const LICENSE_NAME = rootPkg.license;

export const GITHUB_REPO = 'nhcorrea/react-native-nitro-list';
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
export const NPM_URL = `https://www.npmjs.com/package/${PACKAGE_NAME}`;
export const INSTALL_COMMAND = `npm install ${PACKAGE_NAME} react-native-nitro-modules`;

export const INSTALL_COMMANDS = [
  {
    id: 'npm',
    label: 'npm',
    command: `npm install ${PACKAGE_NAME} react-native-nitro-modules`,
  },
  {
    id: 'yarn',
    label: 'yarn',
    command: `yarn add ${PACKAGE_NAME} react-native-nitro-modules`,
  },
  {
    id: 'bun',
    label: 'bun',
    command: `bun add ${PACKAGE_NAME} react-native-nitro-modules`,
  },
] as const;

export const DEFAULT_DESCRIPTION =
  'Ultra-fast C++ drop-in FlatList replacement for React Native (iOS & Android, New Architecture) powered by Nitro Modules — single-View native canvas templates, Hybrid React Islands, Babel Compiler v2, and 1M-item sparse dataSource.';

export const DEFAULT_KEYWORDS = [
  'react-native-nitro-list',
  '@nhcorrea/react-native-nitro-list',
  'react native list',
  'react native flatlist replacement',
  'flashlist alternative',
  'legendlist alternative',
  'nitro modules',
  'react native new architecture',
  'react native fabric list',
  'c++ list virtualization',
  'native template react native',
  'hybrid react islands',
  'nitro draw canvas',
  'ui thread scroll react native',
  '1 million items react native list',
  'NitroListDataSource',
];

export type DocVersionId = 'v3' | 'v2';

export interface DocVersionSpec {
  id: DocVersionId;
  label: string;
  prefix: string;
  defaultHref: string;
}

export const DOC_VERSIONS: readonly DocVersionSpec[] = [
  {
    id: 'v3',
    label: '3.x',
    prefix: '',
    defaultHref: '/getting-started/introduction/',
  },
  {
    id: 'v2',
    label: '2.x',
    prefix: 'v2',
    defaultHref: '/v2/getting-started/introduction/',
  },
] as const;

export interface DocPageSpec {
  slug: string;
  label: string;
  summary: string;
}

export interface DocSectionSpec {
  id: string;
  label: string;
  items: DocPageSpec[];
}

export const DOC_SECTIONS: DocSectionSpec[] = [
  {
    id: 'getting-started',
    label: 'Getting Started',
    items: [
      {
        slug: 'getting-started/introduction',
        label: 'Introduction',
        summary:
          'Architecture overview, C++ LayoutCore & SlotPool design, and comparison against FlashList v2, LegendList, and FlatList.',
      },
      {
        slug: 'getting-started/installation',
        label: 'Installation',
        summary:
          'Requirements (React Native New Architecture / Fabric, react-native-nitro-modules 0.37.2+), package installation, iOS pods, and optional peers.',
      },
      {
        slug: 'getting-started/quick-start',
        label: 'Quick Start',
        summary:
          'Minimal TypeScript usage, the three essential rules (estimatedItemSize, bounded height, recycleItems), and callback stability guidance.',
      },
      {
        slug: 'guides/migrating-from-flatlist',
        label: 'Migrating from FlatList',
        summary:
          'Drop-in FlatList compatibility, prop-by-prop differences, and practical migration steps for existing React Native screens.',
      },
      {
        slug: 'guides/upgrading-from-2x',
        label: 'Upgrading from 2.x',
        summary:
          'Step-by-step upgrade guide from NitroList 2.x to 3.0 covering compatibility, single-View native canvas cells, Babel Compiler v2, /template primitives, live patching, and Hybrid React Islands.',
      },
    ],
  },
  {
    id: 'guides',
    label: 'Guides',
    items: [
      {
        slug: 'features/data-source',
        label: '1M+ Items & Zero-Blank',
        summary:
          'Scale to 1,000,000+ rows with NitroListDataSource and C++ SparseLayoutCore O(log B) mutations, dataKey resets, plus opt-in hideItemsUntilMeasured and preventBlanking for pure JSX.',
      },
      {
        slug: 'features/native-templates',
        label: 'Native Templates & /template',
        summary:
          'Single-View native canvas templates (Android HWUI RenderNode + iOS NLTemplateCanvasCell), /template <Nitro.*> primitives, Babel Compiler v2, live <0.1ms field patching, Hybrid React Islands, <Nitro.Draw>, and native registries.',
      },
      {
        slug: 'guides/chat-and-keyboard',
        label: 'Chat & Keyboard',
        summary:
          'KeyboardAwareNitroList (/keyboard), maintainVisibleContentPosition, alignItemsAtEnd, maintainScrollAtEnd, and anchoredEndSpace for streaming chats.',
      },
      {
        slug: 'features/section-list',
        label: 'Section List',
        summary:
          'NitroSectionList entry point with typed flattened rows, sticky section headers, scrollToLocation, and flattenSections / flatIndexForLocation helpers.',
      },
      {
        slug: 'features/image-prefetching',
        label: 'Image Prefetching',
        summary:
          'Directional native image prefetching via getImageUris / imagePrefetchConfig, imperative helpers, and experimental prepareItem off-window warm-up.',
      },
      {
        slug: 'features/ui-thread-scroll',
        label: 'UI-Thread Scroll',
        summary:
          'Reanimated worklet scroll driver (experimentalUiThreadScroll), onScrollWorklet, scrollOffsetSharedValue, and app-side commit flags.',
      },
      {
        slug: 'guides/recipes',
        label: 'Recipes',
        summary:
          'Copy-paste recipes for streaming AI chat, uniform feeds, auto-learned dynamic rows, multi-column grids, sticky headers, and zero-rerender updates.',
      },
      {
        slug: 'guides/troubleshooting',
        label: 'Troubleshooting',
        summary:
          'Symptom/cause table, complete catalog of [nitro-list] development warnings, and Android prepared text layout guidance.',
      },
    ],
  },
  {
    id: 'api-reference',
    label: 'API Reference',
    items: [
      {
        slug: 'reference/props',
        label: 'Props',
        summary:
          'Complete NitroListProps API grouped by data rendering, layout, structural components, scroll anchoring, sticky headers, viewability, callbacks, and UI-thread scrolling.',
      },
      {
        slug: 'reference/imperative-handle',
        label: 'Imperative Handle',
        summary:
          'NitroListHandle methods for Promise-based convergent scrolling, <0.1ms live patchTemplateFields updates, layout queries, average item sizes, and native scroll interop.',
      },
      {
        slug: 'features/performance-monitoring',
        label: 'Performance Monitor',
        summary:
          'NitroListPerfMonitor snapshots, compile-time instrumentation switches, NitroListBenchmarkScreen, and NitroListDevFlags.',
      },
      {
        slug: 'reference/exported-types',
        label: 'Exported Types',
        summary:
          'All exports and TypeScript types across the root entry point, /template, /babel, /section-list, /keyboard, /dev, and the nitro-list-explain CLI.',
      },
    ],
  },
  {
    id: 'resources',
    label: 'Resources',
    items: [
      {
        slug: 'benchmarks',
        label: 'Benchmarks',
        summary:
          'Paired Android 13 hardware 5-rep PMU benchmarks (v3.0.0) comparing NitroList JSX and single-View nativeTemplate against LegendList and FlashList across feed, grid, chat, busy100, prepend, 100k jump, cold mount, and 1M dataSource.',
      },
      {
        slug: 'llms',
        label: 'LLMs & AI',
        summary:
          'Machine-readable documentation endpoints (/llms.txt, /llms-full.txt, /llms-small.txt, per-page .md) for Cursor, Claude Code, Windsurf, and AI assistants.',
      },
    ],
  },
];

export const V2_DOC_SECTIONS: DocSectionSpec[] = DOC_SECTIONS.map((section) => ({
  id: section.id,
  label: section.label,
  items: section.items
    .filter((item) => item.slug !== 'guides/upgrading-from-2x')
    .map((item) => ({
      ...item,
      label: item.slug === 'features/native-templates' ? 'Native Templates' : item.label,
      slug: `v2/${item.slug}`,
    })),
}));

export const ALL_DOC_SLUGS: string[] = DOC_SECTIONS.flatMap((section) =>
  section.items.map((item) => item.slug)
);

export const ALL_V2_DOC_SLUGS: string[] = V2_DOC_SECTIONS.flatMap((section) =>
  section.items.map((item) => item.slug)
);

const V3_SLUG_SET = new Set(ALL_DOC_SLUGS);
const V2_SLUG_SET = new Set(ALL_V2_DOC_SLUGS);

export function isV2Slug(slug: string): boolean {
  const clean = slug.replace(/^\/+|\/+$/g, '');
  return clean === 'v2' || clean.startsWith('v2/');
}

export function getDocVersionForSlug(slug: string): DocVersionSpec {
  return isV2Slug(slug) ? DOC_VERSIONS[1]! : DOC_VERSIONS[0]!;
}

export function stripVersionPrefix(slug: string): string {
  const clean = slug.replace(/^\/+|\/+$/g, '');
  return clean.startsWith('v2/') ? clean.slice(3) : clean;
}

export function resolveVersionHref(currentSlug: string, targetVersion: DocVersionId): string {
  const clean = currentSlug.replace(/^\/+|\/+$/g, '');
  const baseSlug = stripVersionPrefix(clean);
  if (targetVersion === 'v3') {
    if (baseSlug && V3_SLUG_SET.has(baseSlug)) {
      return `/${baseSlug}/`;
    }
    return DOC_VERSIONS[0]!.defaultHref;
  }
  const v2Candidate = baseSlug ? `v2/${baseSlug}` : '';
  if (v2Candidate && V2_SLUG_SET.has(v2Candidate)) {
    return `/${v2Candidate}/`;
  }
  return DOC_VERSIONS[1]!.defaultHref;
}

export function findSectionForSlug(slug: string): DocSectionSpec | undefined {
  const clean = slug.replace(/^\/+|\/+$/g, '');
  const sections = isV2Slug(clean) ? V2_DOC_SECTIONS : DOC_SECTIONS;
  return sections.find((section) => section.items.some((item) => item.slug === clean));
}

export function findDocSpec(slug: string): DocPageSpec | undefined {
  const clean = slug.replace(/^\/+|\/+$/g, '');
  const sections = isV2Slug(clean) ? V2_DOC_SECTIONS : DOC_SECTIONS;
  for (const section of sections) {
    const match = section.items.find((item) => item.slug === clean);
    if (match) return match;
  }
  return undefined;
}
