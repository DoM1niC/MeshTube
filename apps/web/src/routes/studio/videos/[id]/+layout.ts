import { loginPath } from '#lib/loginLink.ts';
import { apiFetch } from '#lib/api.ts';
import { error, redirect } from '@sveltejs/kit';
import type { PublicChannel, PublicVideo, VideoCategory } from '@meshtube/shared';
import { t } from '#lib/i18n/index.svelte.ts';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = async ({ fetch, params, parent, depends, url }) => {
  // Nach dem Speichern neu laden: Format (Short/Video), Kanal usw. stehen erst
  // dann im angezeigten Stand — Link, Vorschaubild-Format und Reiter hängen daran
  depends('app:studio-video');
  const [res, channelsRes, categoriesRes] = await Promise.all([
    apiFetch(`/api/v1/videos/${params.id}`, undefined, fetch),
    apiFetch('/api/v1/channels/mine', undefined, fetch),
    apiFetch('/api/v1/categories', undefined, fetch),
  ]);
  if (res.status === 401) redirect(302, loginPath(url));
  if (!res.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    error(res.status, t('studio.videoNotFound'));
  }
  return {
    video: (await res.json()) as PublicVideo,
    // eigene Kanäle für das Verschieben (bei Fehler: leer → Select bleibt aus)
    myChannels: channelsRes.ok ? ((await channelsRes.json()) as PublicChannel[]) : [],
    categories: categoriesRes.ok ? ((await categoriesRes.json()) as VideoCategory[]) : [],
  };
};
