import { loginPath } from '#lib/loginLink.ts';
import { redirect } from '@sveltejs/kit';
import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

export interface StudioSubscriber {
  id: string;
  /** 'remote' = folgt über ActivityPub von einer anderen Instanz */
  kind: 'local' | 'remote';
  name: string;
  handle: string | null;
  avatarUrl: string | null;
  /** Kanalseite (lokal) bzw. Profil auf der fremden Instanz */
  profileUrl: string | null;
  domain: string | null;
  channel: { id: string; handle: string; name: string };
  subscribedAt: number;
}

export interface StudioSubscriberList {
  items: StudioSubscriber[];
  nextCursor: number | null;
  total: number;
}

export interface SubscriberChannelOption {
  id: string;
  name: string;
  handle: string;
}

export const load: PageLoad = async ({ fetch, url }) => {
  const [res, channelsRes] = await Promise.all([
    apiFetch('/api/v1/channels/subscribers', undefined, fetch),
    apiFetch('/api/v1/channels/mine', undefined, fetch),
  ]);
  if (res.status === 401) redirect(302, loginPath(url));
  const channels = channelsRes.ok
    ? ((await channelsRes.json()) as SubscriberChannelOption[]).map((c) => ({
        id: c.id,
        name: c.name,
        handle: c.handle,
      }))
    : [];
  return {
    channels,
    subscribers: (res.ok
      ? await res.json()
      : { items: [], nextCursor: null, total: 0 }) as StudioSubscriberList,
  };
};
