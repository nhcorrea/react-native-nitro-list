import type { APIRoute } from 'astro';
import { SITE_URL } from '../config/site';

export const prerender = true;

export const GET: APIRoute = () => {
  const body = `User-agent: *
Allow: /

# AI crawlers & LLM documentation
# Structured index: ${SITE_URL}/llms.txt
# Full corpus:      ${SITE_URL}/llms-full.txt
# Compact summary:  ${SITE_URL}/llms-small.txt

Sitemap: ${SITE_URL}/sitemap-index.xml
`;

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
