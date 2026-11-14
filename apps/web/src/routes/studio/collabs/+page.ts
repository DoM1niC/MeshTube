import { loginPath } from '#lib/loginLink.ts';
import { apiFetch } from '#lib/api.ts';
import { redirect } from '@sveltejs/kit';
import type { CollabInvite, LiveCollabInvite } from '@meshtube/shared';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, url }) => {
  // Video- UND Live-Einladungen: Beide laufen über dieselbe Seite, liegen aber
  // in getrennten Tabellen (video_collaborators / live_stream_collaborators)
  // und haben je einen eigenen Endpunkt.
  const [videoRes, liveRes] = await Promise.all([
    apiFetch('/api/v1/collaborations/invites', undefined, fetch),
    apiFetch('/api/v1/live/collab-invites', undefined, fetch),
  ]);
  if (videoRes.status === 401) redirect(302, loginPath(url));
  return {
    invites: videoRes.ok ? ((await videoRes.json()) as CollabInvite[]) : [],
    liveInvites: liveRes.ok ? ((await liveRes.json()) as LiveCollabInvite[]) : [],
  };
};
