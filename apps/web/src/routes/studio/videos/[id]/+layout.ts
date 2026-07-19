import { apiFetch } from '$lib/api';
import { error, redirect } from '@sveltejs/kit';
import type { PublicChannel, PublicVideo, VideoCategory } from '@meshtube/shared';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = async ({ fetch, params }) => {
  const [res, channelsRes, categoriesRes] = await Promise.all([
    apiFetch(`/api/v1/videos/${params.id}`, undefined, fetch),
    apiFetch('/api/v1/channels/mine', undefined, fetch),
    apiFetch('/api/v1/categories', undefined, fetch),
  ]);
  if (res.status === 401) redirect(302, '/login');
  if (!res.ok) error(res.status, 'Video nicht gefunden');
  return {
    video: (await res.json()) as PublicVideo,
    // eigene Kanäle für das Verschieben (bei Fehler: leer → Select bleibt aus)
    myChannels: channelsRes.ok ? ((await channelsRes.json()) as PublicChannel[]) : [],
    categories: categoriesRes.ok ? ((await categoriesRes.json()) as VideoCategory[]) : [],
  };
};
