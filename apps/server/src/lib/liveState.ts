// Leichter In-Memory-Cache der aktuell live sendenden Kanäle. Wird vom
// Live-Reconciler (alle 15 s aus der DB) + den Status-Hooks gepflegt und erlaubt
// überall (Video-/Kanal-Listen) einen billigen Live-Check ohne DB-Zugriff, um den
// roten Live-Ring am Avatar zu zeigen. Eigenes Modul (keine Fremd-Imports), damit
// channels.ts UND liveStreams.ts es ohne Zirkelbezug nutzen können.

const liveChannelIds = new Set<string>();

export function markChannelLive(channelId: string, live: boolean): void {
  if (live) liveChannelIds.add(channelId);
  else liveChannelIds.delete(channelId);
}

export function setLiveChannels(ids: Iterable<string>): void {
  liveChannelIds.clear();
  for (const id of ids) liveChannelIds.add(id);
}

export function isChannelLive(channelId: string): boolean {
  return liveChannelIds.has(channelId);
}
