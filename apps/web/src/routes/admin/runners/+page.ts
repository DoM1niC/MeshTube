import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

export interface AdminRunner {
  id: string;
  name: string;
  online: boolean;
  /** true = nimmt keine neuen Jobs mehr an (laufende laufen zu Ende) */
  disabled: boolean;
  lastSeenAt: number | null;
  currentJob: { id: string; videoId: string; progress: number } | null;
  createdAt: number;
}

export interface FailedVideo {
  id: string;
  title: string;
  isShort: boolean;
  importedFrom: string | null;
  createdAt: number;
  channel: { id: string; handle: string; name: string };
}

export const load: PageLoad = async ({ fetch, depends }) => {
  // Der 10-s-Takt der Seite lädt gezielt nur diese Listen neu
  depends('app:admin-runners');
  const [runnersRes, failedRes] = await Promise.all([
    apiFetch('/api/v1/admin/runners', undefined, fetch),
    apiFetch('/api/v1/admin/videos?status=failed', undefined, fetch),
  ]);
  // Die Liste ist serverseitig auf eine Seite (50) begrenzt. nextCursor verrät,
  // ob es mehr gibt — „Alle erneut starten" betrifft ALLE fehlgeschlagenen
  // Videos der Instanz, nicht nur die hier sichtbaren.
  const failedBody = failedRes.ok
    ? ((await failedRes.json()) as { items: FailedVideo[]; nextCursor: number | null })
    : { items: [] as FailedVideo[], nextCursor: null };
  return {
    runners: (runnersRes.ok ? await runnersRes.json() : []) as AdminRunner[],
    failed: failedBody.items,
    failedHasMore: failedBody.nextCursor !== null,
  };
};
