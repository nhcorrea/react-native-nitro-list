import type { APIRoute } from 'astro';
import { DEFAULT_DESCRIPTION } from '../config/site';
import { renderOgPng } from '../utils/og';

export const prerender = true;

export const GET: APIRoute = async () => {
  const png = await renderOgPng({
    title: 'Ultra-fast C++ FlatList replacement for React Native',
    description: DEFAULT_DESCRIPTION,
    section: 'NITRO MODULES · IOS & ANDROID',
  });

  return new Response(png.slice().buffer, {
    headers: {
      'Content-Type': 'image/png',
    },
  });
};
