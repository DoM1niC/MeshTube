import { apiFetch } from '#lib/api.ts';
import { error } from '@sveltejs/kit';
import type { PublicLiveStream } from '@meshtube/shared';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, url, parent }) => {
  const res = await apiFetch(`/api/v1/live/${params.handle}`, undefined, fetch);
  if (!res.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    if (res.status === 404) error(404, t('error.noLivestream'));
    error(res.status, t('error.liveLoadFailed'));
  }
  return {
    stream: (await res.json()) as PublicLiveStream,
    // Absolute Basis-URL für die Link-Vorschau (og:-Tags brauchen absolute URLs)
    origin: url.origin,
  };
};
