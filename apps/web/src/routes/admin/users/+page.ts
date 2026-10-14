import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  role: 'admin' | 'moderator' | 'user';
  authProvider: 'local' | 'oidc';
  banned: boolean;
  canLivestream: boolean;
  /** Speicherkontingent in Bytes; -1 = unbegrenzt */
  videoQuotaBytes: number;
  /** Tageslimit (letzte 24 h) in Bytes; -1 = unbegrenzt */
  videoQuotaDailyBytes: number;
  /** aktuell belegter Speicher aller Videos des Nutzers */
  storageUsedBytes: number;
  createdAt: number;
}

export interface AdminUserList {
  items: AdminUser[];
  nextCursor: number | null;
}

export const load: PageLoad = async ({ fetch }) => {
  const [res, settingsRes] = await Promise.all([
    apiFetch('/api/v1/admin/users', undefined, fetch),
    // Nur Admins dürfen die Einstellungen lesen; Moderatoren bekommen 403 →
    // dann bleibt der Default und die Streaming-Freigabe wird angezeigt.
    apiFetch('/api/v1/admin/settings', undefined, fetch).catch(() => null),
  ]);
  const settings = (settingsRes && settingsRes.ok ? await settingsRes.json() : null) as {
    livestreamPermission?: 'all' | 'selected';
    livestreamingEnabled?: boolean;
  } | null;
  return {
    users: (res.ok ? await res.json() : { items: [], nextCursor: null }) as AdminUserList,
    livestreamPermission: settings?.livestreamPermission ?? 'selected',
    livestreamingEnabled: settings?.livestreamingEnabled ?? true,
  };
};
