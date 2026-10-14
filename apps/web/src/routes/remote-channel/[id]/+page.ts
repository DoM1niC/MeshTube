import { apiFetch } from '#lib/api.ts';
import { error } from '@sveltejs/kit';
import type { RemoteChannel, RemoteVideo } from '#lib/subscriptions.ts';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params, parent }) => {
  const [channelRes, videosRes] = await Promise.all([
    apiFetch(`/api/v1/subscriptions/remote-channels/${params.id}`, undefined, fetch),
    apiFetch(
      `/api/v1/subscriptions/remote-channels/${params.id}/videos?type=video`,
      undefined,
      fetch,
    ),
  ]);
  if (!channelRes.ok) {
    // Erst übersetzen, wenn das Wörterbuch sicher da ist (Root-Layout)
    await parent();
    if (channelRes.status === 404) error(404, t('error.remoteChannelGone'));
    error(channelRes.status, t('error.channelLoadFailed'));
  }
  const channel = (await channelRes.json()) as RemoteChannel;
  const videos = videosRes.ok
    ? ((await videosRes.json()) as { items: RemoteVideo[]; nextCursor: number | null })
    : { items: [] as RemoteVideo[], nextCursor: null };
  return { channel, videos };
};
