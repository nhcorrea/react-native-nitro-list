# NitroList Documentation Website

Static documentation and landing site for `@nhcorrea/react-native-nitro-list`, built with **Astro + Starlight**.

## Features

- Static documentation pages with built-in Pagefind search (`Cmd+K`)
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

## Deploying on Vercel

Import `nhcorrea/react-native-nitro-list` from GitHub as a single Astro project. The production branch is `main`. Set **Root Directory** to `website` and enable **Include source files outside of the Root Directory** so the site can read the library version from the repository's root package.json.

| Setting | Value |
| --- | --- |
| Project name | `website` |
| Framework preset | Astro |
| Node.js | 22.x |
| Install command | `npm ci` |
| Build command | `npm run check && npm run build:verify` |
| Output directory | `dist` |

The site is static. The included `vercel.json` defines the build, trailing slashes and headers for Markdown, plain text and versioned assets. Production and preview builds use `https://nitrolist.nhcorrea.com` for canonical URLs, social previews, the sitemap and machine-readable links. No environment variables are required. Set `SITE_URL` only to override the canonical origin.

### Connecting the subdomain

1. Check the preview deployment, including the migration guide, search and `/llms.txt`.
2. In the project's **Settings → Domains**, add `nitrolist.nhcorrea.com` to Production.
3. At the DNS provider for `nhcorrea.com`, set a CNAME for `nitrolist` to the exact target shown by Vercel for this project. Keep the root and `www` records unchanged.
4. After DNS and TLS verification, open [the docs](https://nitrolist.nhcorrea.com/), [the sitemap](https://nitrolist.nhcorrea.com/sitemap-index.xml) and [the migration guide](https://nitrolist.nhcorrea.com/guides/upgrading-from-2x/).

Pushes limited to `website/`, the Website workflow, and Markdown or MDX files skip the npm release workflow. Use `docs(website)` for site commits. Vercel deploys the site from `main` independently of npm.

The header and documentation sidebar link to GitHub and npm. The build fetches the GitHub star count once. The browser refreshes the count on page load and caches it for ten minutes per session. If GitHub is unavailable, the link stays visible and any build-time count is preserved.

For DNS details see [Vercel's domain guide](https://vercel.com/docs/domains/working-with-domains/add-a-domain).

### Traffic and indexing

Enable Web Analytics in the Vercel project. The shared header loads the Astro integration on every page.

Add `https://nitrolist.nhcorrea.com/` as a URL-prefix property in [Google Search Console](https://search.google.com/search-console/). If Google requires HTML tag verification, set `GOOGLE_SITE_VERIFICATION` to the tag's `content` value in the Vercel production environment, redeploy, and verify the property. Submit `sitemap-index.xml` in **Sitemaps**.

Before publishing a README change, check that the [banner](https://nitrolist.nhcorrea.com/images/nitrolist-banner.jpg) loads without authentication.
