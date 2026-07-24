import { apiFetch } from '$lib/api';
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

export const load: PageLoad = async ({ fetch }) => {
  const [runnersRes, failedRes] = await Promise.all([
    apiFetch('/api/v1/admin/runners', undefined, fetch),
    apiFetch('/api/v1/admin/videos?status=failed', undefined, fetch),
  ]);
  const failed = failedRes.ok
    ? ((await failedRes.json()) as { items: FailedVideo[] }).items
    : [];
  return {
    runners: (runnersRes.ok ? await runnersRes.json() : []) as AdminRunner[],
    failed,
  };
};
