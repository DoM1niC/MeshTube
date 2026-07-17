import { redirect } from '@sveltejs/kit';
import { apiFetch } from '$lib/api';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = async ({ parent, fetch }) => {
  const { user } = await parent();
  if (!user) redirect(302, '/login');
  if (user.role !== 'admin') redirect(302, '/');

  // Offene-Meldungen-Zahl für das Nav-Badge
  let openReports = 0;
  try {
    const res = await apiFetch('/api/v1/admin/stats', undefined, fetch);
    if (res.ok) openReports = ((await res.json()) as { openReports?: number }).openReports ?? 0;
  } catch {
    /* Nav funktioniert auch ohne Badge */
  }
  return { openReports };
};
