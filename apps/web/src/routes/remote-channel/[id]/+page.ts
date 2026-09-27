import { apiFetch } from '$lib/api';
import { error } from '@sveltejs/kit';
import type { RemoteChannel, RemoteVideo } from '$lib/subscriptions';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const [channelRes, videosRes] = await Promise.all([
    apiFetch(`/api/v1/subscriptions/remote-channels/${params.id}`, undefined, fetch),
    apiFetch(
      `/api/v1/subscriptions/remote-channels/${params.id}/videos?type=video`,
      undefined,
      fetch,
    ),
  ]);
  if (channelRes.status === 404)
    error(404, 'Dieser föderierte Kanal ist hier nicht (mehr) bekannt.');
  if (!channelRes.ok)
    error(channelRes.status, 'Kanal konnte gerade nicht geladen werden — bitte neu laden.');
  const channel = (await channelRes.json()) as RemoteChannel;
  const videos = videosRes.ok
    ? ((await videosRes.json()) as { items: RemoteVideo[]; nextCursor: number | null })
    : { items: [] as RemoteVideo[], nextCursor: null };
  return { channel, videos };
};
