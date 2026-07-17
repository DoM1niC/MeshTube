import type { PublicVideo } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url }) => {
  const q = url.searchParams.get('q')?.trim() ?? '';
  const rawType = url.searchParams.get('type');
  const type: '' | 'video' | 'short' = rawType === 'video' || rawType === 'short' ? rawType : '';

  let items: PublicVideo[] = [];
  if (q) {
    const params = new URLSearchParams({ q });
    if (type) params.set('type', type);
    const res = await fetch(`/api/v1/search?${params}`);
    if (res.ok) items = ((await res.json()) as { items: PublicVideo[] }).items;
  }
  return { q, type, items };
};
