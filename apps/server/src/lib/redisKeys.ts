import { env } from '../env.js';

// Eine Valkey wird in der Praxis von mehreren Anwendungen geteilt (auf
// meshtube.eu lagen MeshTube, MeshPix und eine Mastodon-Instanz in derselben
// DB 0). Ohne Namensraum kollidieren nicht nur Schlüssel, sondern auch
// BullMQ-QUEUES: Der Worker der Nachbar-App zieht unsere Jobs aus
// `bull:ap-delivery`, findet in `job.data` seine erwarteten Felder nicht und
// verwirft sie — bei uns bleibt es dabei komplett still. Genau so verschwanden
// wochenlang alle ausgehenden Likes und Kommentare.
export const redisPrefix = env.REDIS_PREFIX;

/** Schlüssel oder Pub/Sub-Kanal dieser Instanz. */
export function rkey(key: string): string {
  return `${redisPrefix}:${key}`;
}

/**
 * BullMQ-Präfix. NICHT über ioredis' `keyPrefix` lösen — BullMQ ruft Lua-Skripte
 * mit selbst gebauten Schlüsselnamen auf und bricht damit.
 */
export const bullPrefix = `${redisPrefix}:bull`;
