import { apiFetch } from '#lib/api.ts';
import type { ReportReason, ReportStatus } from '@meshtube/shared';
import type { PageLoad } from './$types';

export interface AdminReport {
  id: string;
  reason: ReportReason;
  detail: string | null;
  status: ReportStatus;
  reporterEmail: string | null;
  createdAt: number;
}

export interface AdminReportGroup {
  video: {
    id: string;
    title: string;
    isShort: boolean;
    thumbnailUrl: string | null;
    channel: { id: string; handle: string; name: string };
  };
  reports: AdminReport[];
  openCount: number;
  latestAt: number;
}

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/reports?status=open', undefined, fetch);
  return {
    groups: (res.ok ? await res.json() : []) as AdminReportGroup[],
  };
};
