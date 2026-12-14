import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { PACKAGE_NAME, PACKAGE_VERSION, SITE_TITLE } from '../config/site';

const require = createRequire(import.meta.url);

type SatoriInput = Parameters<typeof satori>[0];
type SatoriOptions = Parameters<typeof satori>[1];

let cachedFonts: SatoriOptions['fonts'] | null = null;
let cachedLogoDataUri: string | null = null;

function loadFonts(): SatoriOptions['fonts'] {
  if (cachedFonts) return cachedFonts;

  const spaceGroteskBold = readFileSync(
    require.resolve('@fontsource/space-grotesk/files/space-grotesk-latin-700-normal.woff')
  );
  const interRegular = readFileSync(
    require.resolve('@fontsource/inter/files/inter-latin-400-normal.woff')
  );
  const interSemiBold = readFileSync(
    require.resolve('@fontsource/inter/files/inter-latin-600-normal.woff')
  );

  cachedFonts = [
    {
      name: 'Space Grotesk',
      data: spaceGroteskBold,
      weight: 700,
      style: 'normal',
    },
    {
      name: 'Inter',
      data: interRegular,
      weight: 400,
      style: 'normal',
    },
    {
      name: 'Inter',
      data: interSemiBold,
      weight: 600,
      style: 'normal',
    },
  ];

  return cachedFonts;
}

function loadLogoDataUri(): string {
  if (cachedLogoDataUri) return cachedLogoDataUri;

  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../assets/logo-dark.svg'),
    resolve(here, '../../src/assets/logo-dark.svg'),
    resolve(process.cwd(), 'src/assets/logo-dark.svg'),
    resolve(process.cwd(), 'website/src/assets/logo-dark.svg'),
  ];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const svg = readFileSync(candidate, 'utf8');
    cachedLogoDataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
    return cachedLogoDataUri;
  }

  throw new Error('Could not locate website/src/assets/logo-dark.svg for OG card rendering');
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

export interface OgCardOptions {
  title: string;
  description: string;
  section?: string;
}

function satoriEl(type: string, props: Record<string, unknown>): SatoriInput {
  return { type, props, key: null } as unknown as SatoriInput;
}

export async function renderOgPng({
  title,
  description,
  section = 'DOCUMENTATION',
}: OgCardOptions): Promise<Uint8Array> {
  const safeTitle = truncateText(title, 68);
  const safeDescription = truncateText(description, 155);
  const safeSection = section.toUpperCase();
  const logoSrc = loadLogoDataUri();

  const tree = satoriEl('div', {
    style: {
      width: '1200px',
      height: '630px',
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      padding: '56px 64px',
      backgroundColor: '#09090b',
      backgroundImage:
        'radial-gradient(circle at 88% 12%, rgba(225, 29, 46, 0.22), transparent 46%), radial-gradient(circle at 12% 88%, rgba(225, 29, 46, 0.08), transparent 42%)',
      color: '#f5f5f7',
      fontFamily: 'Inter',
      border: '1px solid #222229',
    },
    children: [
      satoriEl('div', {
        style: {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
        },
        children: [
          satoriEl('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: '14px',
            },
            children: [
              satoriEl('img', {
                src: logoSrc,
                width: 44,
                height: 44,
                style: {
                  width: '44px',
                  height: '44px',
                  borderRadius: '10px',
                },
              }),
              satoriEl('div', {
                style: {
                  fontFamily: 'Space Grotesk',
                  fontSize: '28px',
                  fontWeight: 700,
                  color: '#f5f5f7',
                },
                children: SITE_TITLE,
              }),
              satoriEl('div', {
                style: {
                  marginLeft: '10px',
                  padding: '6px 14px',
                  borderRadius: '9999px',
                  backgroundColor: '#2a0d11',
                  border: '1px solid rgba(225, 29, 46, 0.5)',
                  color: '#ff858f',
                  fontSize: '14px',
                  fontWeight: 600,
                  letterSpacing: '0.06em',
                },
                children: safeSection,
              }),
            ],
          }),
          satoriEl('div', {
            style: {
              padding: '6px 14px',
              borderRadius: '8px',
              backgroundColor: '#151519',
              border: '1px solid #27272a',
              color: '#d4d4d8',
              fontSize: '17px',
              fontWeight: 600,
            },
            children: `v${PACKAGE_VERSION}`,
          }),
        ],
      }),
      satoriEl('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '20px',
          marginTop: '16px',
        },
        children: [
          satoriEl('div', {
            style: {
              fontFamily: 'Space Grotesk',
              fontSize: safeTitle.length > 42 ? '50px' : '60px',
              fontWeight: 700,
              lineHeight: 1.08,
              color: '#f5f5f7',
              letterSpacing: '-0.025em',
            },
            children: safeTitle,
          }),
          satoriEl('div', {
            style: {
              fontSize: '25px',
              lineHeight: 1.45,
              color: '#b4b4be',
              maxWidth: '1000px',
            },
            children: safeDescription,
          }),
        ],
      }),
      satoriEl('div', {
        style: {
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        },
        children: [
          satoriEl('div', {
            style: {
              height: '3px',
              width: '100%',
              borderRadius: '9999px',
              background:
                'linear-gradient(90deg, #e11d2e 0%, #7f1d1d 45%, #27272a 100%)',
            },
          }),
          satoriEl('div', {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: '19px',
              color: '#82828e',
            },
            children: [
              satoriEl('div', {
                style: {
                  color: '#e4e4e7',
                  fontWeight: 600,
                },
                children: PACKAGE_NAME,
              }),
              satoriEl('div', {
                children: 'C++ Lists for React Native',
              }),
            ],
          }),
        ],
      }),
    ],
  });

  const svg = await satori(tree, {
    width: 1200,
    height: 630,
    fonts: loadFonts(),
  });

  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: 1200,
    },
  });

  return resvg.render().asPng();
}
