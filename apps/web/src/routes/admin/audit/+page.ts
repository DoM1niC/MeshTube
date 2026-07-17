import type { PageLoad } from './$types';

export interface AuditEntry {
  id: string;
  actorEmail: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: string | null;
  createdAt: number;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await fetch('/api/v1/admin/audit');
  return { entries: (res.ok ? await res.json() : []) as AuditEntry[] };
};
