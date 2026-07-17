import { error } from '@sveltejs/kit';
import type { PublicChannel, PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
  const [channelRes, videosRes] = await Promise.all([
    fetch(`/api/v1/channels/${params.handle}`),
    fetch(`/api/v1/channels/${params.handle}/videos`),
  ]);
  if (!channelRes.ok) error(channelRes.status, 'Kanal nicht gefunden');
  return {
    channel: (await channelRes.json()) as PublicChannel,
    videos: (videosRes.ok ? (await videosRes.json()).items : []) as PublicVideo[],
  };
};
