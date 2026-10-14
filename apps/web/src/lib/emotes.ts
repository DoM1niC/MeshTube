// Instanzweite Chat-Emotes: :code: → Grafik. Registry wird einmal geladen und
// von der chatText-Action (emoji.ts) beim Rendern gelesen.
import { apiFetch, resolveUrl } from '#lib/api.ts';

export interface Emote {
  id: string;
  code: string;
  url: string;
}

let emoteMap: Record<string, string> = {};
let cache: Emote[] | null = null;
let inflight: Promise<Emote[]> | null = null;

/** Aufgelöste Grafik-URL zu einem Emote-Code (oder undefined, wenn unbekannt). */
export function getEmoteUrl(code: string): string | undefined {
  return emoteMap[code];
}

export async function loadEmotes(force = false): Promise<Emote[]> {
  if (cache && !force) return cache;
  if (inflight && !force) return inflight;
  inflight = (async () => {
    try {
      const res = await apiFetch('/api/v1/emotes');
      if (res.ok) {
        const list = (await res.json()) as Emote[];
        cache = list;
        emoteMap = Object.fromEntries(list.map((e) => [e.code, resolveUrl(e.url)]));
        return list;
      }
    } catch {
      /* Instanz kurz nicht erreichbar */
    }
    return cache ?? [];
  })();
  const result = await inflight;
  inflight = null;
  return result;
}
