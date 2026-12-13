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
    version: '2.6.2',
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

export const GITHUB_URL = 'https://github.com/nhcorrea/react-native-nitro-list';
export const NPM_URL = `https://www.npmjs.com/package/${PACKAGE_NAME}`;
export const INSTALL_COMMAND = `npm install ${PACKAGE_NAME} react-native-nitro-modules`;

export const DEFAULT_DESCRIPTION =
  'Ultra-fast C++ drop-in FlatList replacement for React Native (iOS & Android, New Architecture) powered by Nitro Modules — UI-thread scroll/recycling host, native image prefetching, and opt-in zero-JS native templates.';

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
  'ui thread scroll react native',
];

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
    id: 'start-here',
    label: 'Start Here',
    items: [
      {
        slug: 'getting-started/introduction',
        label: 'Introduction',
        summary:
          'Architecture overview, key highlights, C++ LayoutCore & SlotPool design, and comparison against FlashList v2, LegendList, and FlatList.',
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
    ],
  },
  {
    id: 'guides',
    label: 'Guides',
    items: [
      {
        slug: 'guides/migrating-from-flatlist',
        label: 'Migrating from FlatList',
        summary:
          'Drop-in FlatList compatibility, prop-by-prop differences, and practical migration steps for existing React Native screens.',
      },
      {
        slug: 'guides/recipes',
        label: 'Recipes',
        summary:
          'Copy-paste recipes for streaming AI chat, uniform feeds, auto-learned dynamic rows, multi-column grids, sticky headers, and zero-rerender updates.',
      },
      {
        slug: 'guides/chat-and-keyboard',
        label: 'Chat & Keyboard',
        summary:
          'KeyboardAwareNitroList (/keyboard), maintainVisibleContentPosition, alignItemsAtEnd, maintainScrollAtEnd, and anchoredEndSpace for streaming chats.',
      },
      {
        slug: 'guides/troubleshooting',
        label: 'Troubleshooting & Warnings',
        summary:
          'Symptom/cause table, complete catalog of [nitro-list] development warnings, and Android prepared text layout guidance.',
      },
    ],
  },
  {
    id: 'core-features',
    label: 'Core Features',
    items: [
      {
        slug: 'features/native-templates',
        label: 'Native Templates (Zero-JS)',
        summary:
          'Opt-in zero-JS declarative nativeTemplate renderer on Android Views and iOS UIKit with runtime enabled flag and 0.0% blank frames under 100 ms JS stalls.',
      },
      {
        slug: 'features/section-list',
        label: 'Section List (/section-list)',
        summary:
          'NitroSectionList entry point with typed flattened rows, sticky section headers, scrollToLocation, and flattenSections / flatIndexForLocation helpers.',
      },
      {
        slug: 'features/image-prefetching',
        label: 'Image Prefetching & prepareItem',
        summary:
          'Directional native image prefetching via getImageUris / imagePrefetchConfig, imperative helpers, and experimental prepareItem off-window warm-up.',
      },
      {
        slug: 'features/ui-thread-scroll',
        label: 'UI-Thread Scroll (Experimental)',
        summary:
          'Reanimated worklet scroll driver (experimentalUiThreadScroll), onScrollWorklet, scrollOffsetSharedValue, and app-side commit flags.',
      },
      {
        slug: 'features/performance-monitoring',
        label: 'Performance Monitoring (/dev)',
        summary:
          'NitroListPerfMonitor snapshots, compile-time instrumentation switches, NitroListBenchmarkScreen, and NitroListDevFlags.',
      },
    ],
  },
  {
    id: 'api-reference',
    label: 'API Reference',
    items: [
      {
        slug: 'reference/props',
        label: 'Props Reference',
        summary:
          'Complete NitroListProps API grouped by data rendering, layout, structural components, scroll anchoring, sticky headers, viewability, callbacks, and UI-thread scrolling.',
      },
      {
        slug: 'reference/imperative-handle',
        label: 'Imperative Handle',
        summary:
          'NitroListHandle methods for Promise-based convergent scrolling, layout queries, average item sizes, and native scroll interop.',
      },
      {
        slug: 'reference/exported-types',
        label: 'Exported Types & Entry Points',
        summary:
          'All exports and TypeScript types across the root entry point, /section-list, /keyboard, and /dev.',
      },
    ],
  },
  {
    id: 'performance-and-ai',
    label: 'Performance & AI',
    items: [
      {
        slug: 'benchmarks',
        label: 'Benchmarks',
        summary:
          'Paired Android 13 hardware simpleperf and FrameTimeline benchmarks comparing NitroList JSX and nativeTemplate against FlashList 2.3.3 and LegendList 3.7.1.',
      },
      {
        slug: 'llms',
        label: 'LLMs & AI Documentation',
        summary:
          'Machine-readable documentation endpoints (/llms.txt, /llms-full.txt, /llms-small.txt, per-page .md) for Cursor, Claude Code, Windsurf, and AI assistants.',
      },
    ],
  },
];

export const ALL_DOC_SLUGS: string[] = DOC_SECTIONS.flatMap((section) =>
  section.items.map((item) => item.slug)
);

export function findSectionForSlug(slug: string): DocSectionSpec | undefined {
  return DOC_SECTIONS.find((section) => section.items.some((item) => item.slug === slug));
}

export function findDocSpec(slug: string): DocPageSpec | undefined {
  for (const section of DOC_SECTIONS) {
    const match = section.items.find((item) => item.slug === slug);
    if (match) return match;
  }
  return undefined;
}
