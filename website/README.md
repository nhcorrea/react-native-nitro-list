# NitroList Documentation Website

Static documentation and landing site for `@nhcorrea/react-native-nitro-list`, built with **Astro + Starlight**.

## Features

- Zero-JS documentation pages with built-in Pagefind search (`Cmd+K`)
- Canonical URLs, XML sitemap (`sitemap-index.xml`), `robots.txt`, and structured JSON-LD (`WebSite`, `SoftwareSourceCode`, `TechArticle`, `BreadcrumbList`, `FAQPage`)
- Build-time `1200×630` Open Graph PNG cards generated per page via `satori` + `@resvg/resvg-js`
- Machine-readable AI endpoints: `/llms.txt`, `/llms-full.txt`, `/llms-small.txt`, and `<slug>.md` for every documentation page

## Local development

```sh
cd website
npm install
npm run dev
```

## Typechecking, build & verification

```sh
cd website
npm run check
npm run build:verify
npm run preview
```

## Deployment

Both **Vercel** and **Cloudflare Pages** deploy the static output directly with zero configuration changes:

- **Root Directory:** `website`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **Node Version:** `22`
- **Environment Variable (optional):** set `SITE_URL=https://your-domain.com` when pointing a custom domain so canonical URLs, `sitemap-index.xml`, `robots.txt`, and `llms*.txt` links use your exact production origin. When omitted, `src/config/site.ts` falls back to `VERCEL_PROJECT_PRODUCTION_URL`, `CF_PAGES_URL`, or `https://nitrolist.dev`.
