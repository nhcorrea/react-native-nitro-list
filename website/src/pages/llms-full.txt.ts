import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { buildLlmsFullTxt } from '../utils/llms';

export const prerender = true;

export const GET: APIRoute = async () => {
  const entries = await getCollection('docs');
  const body = buildLlmsFullTxt(entries);

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
