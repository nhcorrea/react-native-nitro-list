import type { APIRoute, GetStaticPaths } from 'astro';
import { getCollection } from 'astro:content';
import { formatDocPageMarkdown, normalizeDocSlug, type DocsEntry } from '../utils/llms';

export const prerender = true;

export const getStaticPaths: GetStaticPaths = async () => {
  const entries = await getCollection('docs');

  return entries
    .filter((entry) => normalizeDocSlug(entry.id) !== '')
    .map((entry) => ({
      params: { slug: normalizeDocSlug(entry.id) },
      props: { entry },
    }));
};

export const GET: APIRoute = ({ props }) => {
  const { entry } = props as { entry: DocsEntry };
  const markdown = formatDocPageMarkdown(entry);

  return new Response(markdown, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
    },
  });
};
