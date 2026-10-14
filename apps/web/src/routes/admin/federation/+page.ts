import { apiFetch } from '#lib/api.ts';
import type { PageLoad } from './$types';

/** Fremde Quelle, der UNSERE Instanz folgt (PeerTube & Co.). */
export interface RemoteSource {
  id: string;
  uri: string;
  handle: string;
  domain: string;
  name: string;
  type: string;
  avatarUrl: string | null;
  subscribers: number;
  accepted: number;
  videos: number;
  lastFetchedAt: number | null;
  createdAt: number;
  domainBlocked: boolean;
}

/** Fremde Instanz, die einem UNSERER Kanäle folgt. */
export interface RemoteFollower {
  remoteActorId: string;
  handle: string;
  domain: string;
  name: string;
  avatarUrl: string | null;
  channels: { id: string; handle: string; name: string }[];
  createdAt: number;
  domainBlocked: boolean;
}

/**
 * Fremder Host, von dem Mediendateien (HLS) föderierter Videos kommen.
 * `proxied` = wird gerade über die eigene Instanz ausgeliefert.
 */
export interface RemoteMediaHost {
  host: string;
  mode: 'auto' | 'always' | 'never';
  corsOk: boolean | null;
  reason: string | null;
  checkedAt: number | null;
  sampleUrl: string | null;
  failures: number;
  lastFailureAt: number | null;
  proxied: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FederationOverview {
  sources: number;
  domains: number;
  remoteVideos: number;
  followers: number;
  subscriptions: number;
  blockedDomains: string[];
  federationEnabled: boolean;
}

const EMPTY: FederationOverview = {
  sources: 0,
  domains: 0,
  remoteVideos: 0,
  followers: 0,
  subscriptions: 0,
  blockedDomains: [],
  federationEnabled: false,
};

export const load: PageLoad = async ({ fetch }) => {
  const res = await apiFetch('/api/v1/admin/federation', undefined, fetch);
  if (!res.ok) return { overview: EMPTY, sources: [], followers: [], mediaHosts: [] };
  const body = (await res.json()) as {
    overview: FederationOverview;
    sources: RemoteSource[];
    followers: RemoteFollower[];
    mediaHosts: RemoteMediaHost[];
  };
  return body;
};
