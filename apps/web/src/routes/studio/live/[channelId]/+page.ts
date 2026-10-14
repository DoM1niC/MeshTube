import { apiFetch } from '#lib/api.ts';
import { error } from '@sveltejs/kit';
import type { StudioLiveStream } from '@meshtube/shared';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, parent }) => {
  const res = await apiFetch(`/api/v1/live/studio/${params.channelId}`, undefined, fetch);
  if (!res.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    if (res.status === 401 || res.status === 403) error(403, t('live.dashNoAccess'));
    if (res.status === 404) error(404, t('live.dashChannelNotFound'));
    error(res.status, t('live.dashLoadFailed'));
  }
  return {
    channelId: params.channelId,
    stream: (await res.json()) as StudioLiveStream,
  };
};
