import { apiFetch } from '$lib/api';
import type { PublicChannel, PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export type SearchType = '' | 'video' | 'short' | 'channel';

export const load: PageLoad = async ({ fetch, url }) => {
  const q = url.searchParams.get('q')?.trim() ?? '';
  const rawType = url.searchParams.get('type');
  const type: SearchType =
    rawType === 'video' || rawType === 'short' || rawType === 'channel' ? rawType : '';

  let items: PublicVideo[] = [];
  let channels: PublicChannel[] = [];
  if (q) {
    const params = new URLSearchParams({ q });
    if (type) params.set('type', type);
    const res = await apiFetch(`/api/v1/search?${params}`, undefined, fetch);
    if (res.ok) {
      const body = (await res.json()) as { items: PublicVideo[]; channels?: PublicChannel[] };
      items = body.items ?? [];
      channels = body.channels ?? [];
    }
  }
  return { q, type, items, channels };
};
