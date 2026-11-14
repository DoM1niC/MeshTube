import { loginPath } from '#lib/loginLink.ts';
import { redirect } from '@sveltejs/kit';
import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

export interface StudioComment {
  id: string;
  text: string;
  createdAt: number;
  parentId: string | null;
  likes: number;
  author: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    /** Instanz eines föderierten Autors (null = von hier) */
    domain: string | null;
  };
  video: { id: string; title: string; thumbnailUrl: string | null; isShort: boolean };
}

export interface StudioCommentList {
  items: StudioComment[];
  nextCursor: number | null;
  total: number;
}

export const load: PageLoad = async ({ fetch, url }) => {
  const res = await apiFetch('/api/v1/studio/comments', undefined, fetch);
  if (res.status === 401) redirect(302, loginPath(url));
  return {
    comments: (res.ok
      ? await res.json()
      : { items: [], nextCursor: null, total: 0 }) as StudioCommentList,
  };
};
