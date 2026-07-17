import { apiFetch } from '$lib/api';
import { redirect } from '@sveltejs/kit';
import type { PublicChannel, PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => {
  const [videosRes, channelsRes] = await Promise.all([
    apiFetch('/api/v1/videos/mine', undefined, fetch),
    apiFetch('/api/v1/channels/mine', undefined, fetch),
  ]);
  if (videosRes.status === 401) redirect(302, '/login');
  return {
    videos: (videosRes.ok ? await videosRes.json() : []) as PublicVideo[],
    channels: (channelsRes.ok ? await channelsRes.json() : []) as PublicChannel[],
  };
};
