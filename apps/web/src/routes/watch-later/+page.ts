import { apiFetch } from '$lib/api';
import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, parent }) => {
  const { user } = await parent();
  if (!user) return { loggedIn: false, items: [] as PublicVideo[] };
  const res = await apiFetch('/api/v1/playlists/watch-later', undefined, fetch);
  const items = res.ok ? ((await res.json()) as { items: PublicVideo[] }).items : [];
  return { loggedIn: true, items };
};
