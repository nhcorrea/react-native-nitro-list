import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import starlight from '@astrojs/starlight';
import {
  DEFAULT_DESCRIPTION,
  DOC_SECTIONS,
  GITHUB_URL,
  NPM_URL,
  SITE_TITLE,
  SITE_URL,
} from './src/config/site';

export default defineConfig({
  site: SITE_URL,
  trailingSlash: 'ignore',
  scopedStyleStrategy: 'where',
  vite: {
    optimizeDeps: {
      exclude: ['@resvg/resvg-js'],
    },
  },
  integrations: [
    starlight({
      title: SITE_TITLE,
      description: DEFAULT_DESCRIPTION,
      favicon: '/favicon.svg',
      logo: {
        dark: './src/assets/logo-dark.svg',
        light: './src/assets/logo-light.svg',
        alt: 'NitroList',
        replacesTitle: false,
      },
      social: [
        { icon: 'github', label: 'GitHub', href: GITHUB_URL },
        { icon: 'npm', label: 'npm', href: NPM_URL },
      ],
      editLink: {
        baseUrl: `${GITHUB_URL}/edit/main/website/`,
      },
      lastUpdated: false,
      customCss: [
        '@fontsource/space-grotesk/500.css',
        '@fontsource/space-grotesk/700.css',
        '@fontsource/inter/400.css',
        '@fontsource/inter/500.css',
        '@fontsource/inter/600.css',
        '@fontsource/jetbrains-mono/400.css',
        '@fontsource/jetbrains-mono/500.css',
        './src/styles/custom.css',
      ],
      components: {
        Head: './src/components/Head.astro',
        Header: './src/components/Header.astro',
        SiteTitle: './src/components/SiteTitle.astro',
        Sidebar: './src/components/Sidebar.astro',
        PageTitle: './src/components/PageTitle.astro',
        Hero: './src/components/Hero.astro',
      },
      sidebar: DOC_SECTIONS.map((section) => ({
        label: section.label,
        items: section.items.map((item) => ({
          label: item.label,
          slug: item.slug,
        })),
      })),
    }),
    sitemap({
      lastmod: new Date(),
      filter: (page) => !page.endsWith('/404/') && !page.endsWith('/404'),
    }),
  ],
});
