import { apiFetch } from './api';
import { toast } from './ui.svelte';
import { t } from '#lib/i18n/index.svelte.ts';

// Kanäle blockieren (lokal oder föderiert). Blockierte Kanäle verschwinden aus
// Feeds, Empfehlungen und der Suche; Verwaltung unter /settings → Privatsphäre.
async function post(body: Record<string, string>, name?: string): Promise<boolean> {
  const res = await apiFetch('/api/v1/users/me/blocked-channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.ok) {
    toast(name ? t('channel.blockedNamed', { name }) : t('channel.blocked'), 'success');
    return true;
  }
  toast(t('channel.blockFailed'), 'error');
  return false;
}

/** Lokalen Kanal blockieren. */
export function blockChannel(channelId: string, name?: string): Promise<boolean> {
  return post({ channelId }, name);
}

/** Föderierten (Remote-)Kanal blockieren. */
export function blockRemoteActor(remoteActorId: string, name?: string): Promise<boolean> {
  return post({ remoteActorId }, name);
}
