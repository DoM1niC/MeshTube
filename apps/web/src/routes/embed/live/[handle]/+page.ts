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
  // `?autoplay=0` (auch `false`/`no`): erst auf Klick verbinden — wie bei
  // YouTube-/Twitch-Embeds. Standard ist Autostart (stumm, je nach Browser).
  const autoplayParam = url.searchParams.get('autoplay')?.toLowerCase();
  return {
    stream: (await res.json()) as PublicLiveStream,
    autoplay: !(autoplayParam === '0' || autoplayParam === 'false' || autoplayParam === 'no'),
  };
};
