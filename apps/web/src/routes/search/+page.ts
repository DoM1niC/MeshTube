import { apiFetch } from '#lib/api.ts';
import type { PublicChannel, PublicVideo } from '@meshtube/shared';
import type { RemoteVideo } from '#lib/subscriptions.ts';
import type { PageLoad } from './$types';

export type SearchType = '' | 'video' | 'short' | 'channel';
export type SearchDuration = '' | 'kurz' | 'mittel' | 'lang';
export type SearchDate = '' | 'heute' | 'woche' | 'monat' | 'jahr';
export type SearchSort = '' | 'relevance' | 'newest' | 'popular';

function pick<T extends string>(raw: string | null, allowed: readonly T[]): T | '' {
  return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : '';
}

export const load: PageLoad = async ({ fetch, url }) => {
  const q = url.searchParams.get('q')?.trim() ?? '';
  const type = pick(url.searchParams.get('type'), ['video', 'short', 'channel'] as const);
  const duration = pick(url.searchParams.get('duration'), ['kurz', 'mittel', 'lang'] as const);
  const date = pick(url.searchParams.get('date'), ['heute', 'woche', 'monat', 'jahr'] as const);
  const category = url.searchParams.get('category')?.trim() ?? '';
  const sort = pick(url.searchParams.get('sort'), ['relevance', 'newest', 'popular'] as const);

  let items: PublicVideo[] = [];
  let channels: PublicChannel[] = [];
  let remoteItems: RemoteVideo[] = [];
  if (q) {
    const params = new URLSearchParams({ q });
    if (type) params.set('type', type);
    if (duration) params.set('duration', duration);
    if (date) params.set('date', date);
    if (category) params.set('category', category);
    if (sort) params.set('sort', sort);
    const res = await apiFetch(`/api/v1/search?${params}`, undefined, fetch);
    if (res.ok) {
      const body = (await res.json()) as {
        items: PublicVideo[];
        channels?: PublicChannel[];
        remoteItems?: RemoteVideo[];
      };
      items = body.items ?? [];
      channels = body.channels ?? [];
      remoteItems = body.remoteItems ?? [];
    }
  }
  return { q, type, duration, date, category, sort, items, channels, remoteItems };
};
