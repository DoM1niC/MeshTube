import { loginPath } from '#lib/loginLink.ts';
import { apiFetch } from '#lib/api.ts';
import { redirect } from '@sveltejs/kit';
import type { PublicChannel, PublicVideo, VideoCategory } from '@meshtube/shared';
import type { PageLoad } from './$types';

export interface MyVideoList {
  items: PublicVideo[];
  nextCursor: number | null;
}

export const load: PageLoad = async ({ fetch, url }) => {
  const [videosRes, channelsRes, catRes] = await Promise.all([
    apiFetch('/api/v1/videos/mine', undefined, fetch),
    apiFetch('/api/v1/channels/mine', undefined, fetch),
    apiFetch('/api/v1/categories?ranked=1', undefined, fetch),
  ]);
  if (videosRes.status === 401) redirect(302, loginPath(url));
  return {
    videos: (videosRes.ok
      ? await videosRes.json()
      : { items: [], nextCursor: null }) as MyVideoList,
    channels: (channelsRes.ok ? await channelsRes.json() : []) as PublicChannel[],
    categories: (catRes.ok ? await catRes.json() : []) as VideoCategory[],
  };
};
