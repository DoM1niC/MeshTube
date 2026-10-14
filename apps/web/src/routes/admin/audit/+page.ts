import { apiFetch } from '#lib/api.ts';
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

export interface AuditResponse {
  entries: AuditEntry[];
  /** tatsächlich im Log vorhandene Aktionen — füttert das Filter-Dropdown */
  actions: string[];
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/audit', undefined, fetch);
  const body = (res.ok ? await res.json() : { entries: [], actions: [] }) as AuditResponse;
  return { entries: body.entries, actions: body.actions };
};
