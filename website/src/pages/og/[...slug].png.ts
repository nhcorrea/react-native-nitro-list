import type { APIRoute, GetStaticPaths } from 'astro';
import { getCollection } from 'astro:content';
import { DEFAULT_DESCRIPTION, findSectionForSlug } from '../../config/site';
import { renderOgPng } from '../../utils/og';

export const prerender = true;

export const getStaticPaths: GetStaticPaths = async () => {
  const docs = await getCollection('docs');

  return docs
    .filter((entry) => {
      const slug = entry.id.replace(/^\/+|\/+$/g, '');
      return slug !== '' && slug !== 'index';
    })
    .map((entry) => {
      const slug = entry.id.replace(/^\/+|\/+$/g, '');
      const section = entry.data.section ?? findSectionForSlug(slug)?.label ?? 'Documentation';
      return {
        params: { slug },
        props: {
          title: entry.data.title,
          description: entry.data.description ?? DEFAULT_DESCRIPTION,
          section,
        },
      };
    });
};

export const GET: APIRoute = async ({ props }) => {
  const { title, description, section } = props as {
    title: string;
    description: string;
    section: string;
  };

  const png = await renderOgPng({ title, description, section });

  return new Response(png.slice().buffer, {
    headers: {
      'Content-Type': 'image/png',
    },
  });
};
