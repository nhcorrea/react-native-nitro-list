import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { PACKAGE_NAME, PACKAGE_VERSION, SITE_TITLE } from '../config/site';

const require = createRequire(import.meta.url);

type SatoriInput = Parameters<typeof satori>[0];
type SatoriOptions = Parameters<typeof satori>[1];

let cachedFonts: SatoriOptions['fonts'] | null = null;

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

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

export interface OgCardOptions {
  title: string;
  description: string;
  section?: string;
}

export async function renderOgPng({
  title,
  description,
  section = 'DOCUMENTATION',
}: OgCardOptions): Promise<Uint8Array> {
  const safeTitle = truncateText(title, 68);
  const safeDescription = truncateText(description, 155);
  const safeSection = section.toUpperCase();

  const tree: SatoriInput = {
    type: 'div',
    props: {
      style: {
        width: '1200px',
        height: '630px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '56px 64px',
        backgroundColor: '#090b0f',
        backgroundImage:
          'radial-gradient(circle at 88% 12%, rgba(234, 179, 8, 0.2), transparent 45%), radial-gradient(circle at 12% 90%, rgba(16, 185, 129, 0.14), transparent 40%)',
        color: '#f8fafc',
        fontFamily: 'Inter',
        border: '1px solid #1e2636',
      },
      children: [
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              width: '100%',
            },
            children: [
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '14px',
                  },
                  children: [
                    {
                      type: 'div',
                      props: {
                        style: {
                          width: '18px',
                          height: '34px',
                          borderRadius: '4px',
                          backgroundColor: '#eab308',
                          transform: 'skewX(-16deg)',
                        },
                      },
                    },
                    {
                      type: 'div',
                      props: {
                        style: {
                          fontFamily: 'Space Grotesk',
                          fontSize: '28px',
                          fontWeight: 700,
                          color: '#ffffff',
                        },
                        children: SITE_TITLE,
                      },
                    },
                    {
                      type: 'div',
                      props: {
                        style: {
                          marginLeft: '10px',
                          padding: '6px 14px',
                          borderRadius: '9999px',
                          backgroundColor: 'rgba(234, 179, 8, 0.14)',
                          border: '1px solid rgba(234, 179, 8, 0.45)',
                          color: '#fde047',
                          fontSize: '15px',
                          fontWeight: 600,
                          letterSpacing: '0.06em',
                        },
                        children: safeSection,
                      },
                    },
                  ],
                },
              },
              {
                type: 'div',
                props: {
                  style: {
                    padding: '6px 14px',
                    borderRadius: '8px',
                    backgroundColor: '#121825',
                    border: '1px solid #2d384f',
                    color: '#10b981',
                    fontSize: '18px',
                    fontWeight: 600,
                  },
                  children: `v${PACKAGE_VERSION}`,
                },
              },
            ],
          },
        },
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: '20px',
              marginTop: '16px',
            },
            children: [
              {
                type: 'div',
                props: {
                  style: {
                    fontFamily: 'Space Grotesk',
                    fontSize: safeTitle.length > 42 ? '50px' : '60px',
                    fontWeight: 700,
                    lineHeight: 1.1,
                    color: '#ffffff',
                    letterSpacing: '-0.025em',
                  },
                  children: safeTitle,
                },
              },
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: '25px',
                    lineHeight: 1.45,
                    color: '#c4ccd8',
                    maxWidth: '1000px',
                  },
                  children: safeDescription,
                },
              },
            ],
          },
        },
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
            },
            children: [
              {
                type: 'div',
                props: {
                  style: {
                    height: '4px',
                    width: '100%',
                    borderRadius: '9999px',
                    background:
                      'linear-gradient(90deg, #eab308 0%, #10b981 55%, rgba(30, 38, 54, 0.4) 100%)',
                  },
                },
              },
              {
                type: 'div',
                props: {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: '19px',
                    color: '#8c96a8',
                  },
                  children: [
                    {
                      type: 'div',
                      props: {
                        style: {
                          color: '#e2e8f0',
                          fontWeight: 600,
                        },
                        children: PACKAGE_NAME,
                      },
                    },
                    {
                      type: 'div',
                      props: {
                        children: 'C++ Layout Engine · UI-Thread Host · Zero-JS Native Templates',
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  };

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
