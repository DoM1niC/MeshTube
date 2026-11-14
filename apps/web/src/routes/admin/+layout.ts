import { loginPath } from '#lib/loginLink.ts';
import { redirect } from '@sveltejs/kit';
import { isModeratorRole } from '@meshtube/shared/constants';
import { apiFetch } from '#lib/api.ts';
import { loadManageTexts } from '#lib/i18n/index.svelte.ts';
import type { LayoutLoad } from './$types';

export const load: LayoutLoad = async ({ parent, fetch, url }) => {
  const { user } = await parent();
  if (!user) redirect(302, loginPath(url));
  // Moderatoren bekommen den Bereich als „Moderation" (Verwaltungs-Tabs
  // blendet das Layout aus, die Server-Routen erzwingen es zusätzlich)
  if (!isModeratorRole(user.role)) redirect(302, '/');

  // Offene-Meldungen-Zahl für das Nav-Badge — parallel zu den Verwaltungstexten
  // (#lib/i18n: nur diese Seiten laden sie)
  let openReports = 0;
  const [res] = await Promise.all([
    apiFetch('/api/v1/admin/stats', undefined, fetch).catch(() => null),
    loadManageTexts(),
  ]);
  try {
    if (res?.ok) openReports = ((await res.json()) as { openReports?: number }).openReports ?? 0;
  } catch {
    /* Nav funktioniert auch ohne Badge */
  }
  return { openReports };
};
