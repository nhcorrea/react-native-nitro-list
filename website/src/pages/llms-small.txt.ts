import type { APIRoute } from 'astro';
import { buildLlmsSmallTxt } from '../utils/llms';

export const prerender = true;

export const GET: APIRoute = () => {
  const body = buildLlmsSmallTxt();

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
