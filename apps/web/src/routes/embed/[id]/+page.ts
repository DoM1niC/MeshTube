import { apiFetch } from '#lib/api.ts';
import { error } from '@sveltejs/kit';
import type { PublicVideo } from '@meshtube/shared';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, parent }) => {
  const res = await apiFetch(`/api/v1/videos/${params.id}`, undefined, fetch);
  if (!res.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    if (res.status === 404) error(404, t('error.videoNotFound'));
    error(res.status, t('error.embedLoadFailed'));
  }
  return { video: (await res.json()) as PublicVideo };
};
