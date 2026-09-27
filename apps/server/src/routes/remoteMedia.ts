// Auslieferung fremder HLS-Dateien über die eigene Instanz.
//
// Aufgerufen wird das NUR mit URLs, die dieser Server selbst signiert hat
// (siehe lib/remoteMediaProxy.ts) — die Route ist damit kein offener Proxy,
// obwohl sie ohne Anmeldung erreichbar sein muss: föderierte Videos sehen auch
// Gäste, und hls.js schickt weder Cookie noch Bearer an Medien-URLs.
//
// Abgelehnt wird wie beim /media-Wächter immer mit 404: Ein 403 würde
// bestätigen, dass es die Ressource gibt.

import type { IncomingMessage } from 'node:http';
import type { FastifyPluginAsync } from 'fastify';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.js';
import { remoteVideos } from '../db/schema.js';
import { isTest } from '../env.js';
import {
  MAX_PLAYLIST_BYTES,
  MAX_PLAYLIST_DEPTH,
  fetchRemoteMedia,
  hostOfUrl,
  isRelatedHost,
  looksLikePlaylist,
  rewriteRemotePlaylist,
  verifyProxyTarget,
} from '../lib/remoteMediaProxy.js';
import {
  isKnownRemoteMediaHost,
  isRemoteMediaProxyAllowed,
  reportRemoteMediaFailure,
} from '../services/remoteMediaHosts.js';

import { errorBody } from '../lib/errors.js';
const proxyQuerySchema = z.object({
  v: z.string().max(4),
  u: z.string().max(4096),
  e: z.string().max(16),
  d: z.string().max(2),
  r: z.string().max(512),
  s: z.string().max(64),
});

/**
 * Deckel für eine einzelne Nicht-Playlist-Antwort. HLS-Segmente liegen im
 * einstelligen MB-Bereich; alles darüber ist keine Wiedergabe mehr, sondern
 * jemand, der unsere Leitung als Downloadbeschleuniger benutzt.
 */
const MAX_SEGMENT_BYTES = 256 * 1024 * 1024;

const reportSchema = z.object({
  videoId: z.string().min(1).max(64),
});

/** Header, die wir vom fremden Server übernehmen. Alles andere bleibt draußen
 *  (insbesondere set-cookie und fremde CORS-/CSP-Header). */
const PASS_THROUGH = [
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
] as const;

/**
 * Erlaubte Inhaltstypen für gestreamte Antworten.
 *
 * WICHTIG, kein Detail: Was hier herauskommt, liegt auf UNSEREM Origin. Würden
 * wir den Content-Type der Gegenseite ungefiltert übernehmen, könnte eine
 * fremde Instanz in ihrer Playlist auf eine HTML-Datei zeigen — und dieser
 * Server lieferte sie als `text/html` unter der eigenen Domain aus: fremdes
 * Skript im Kontext unserer Sitzung. Alles, was nicht nach Medien aussieht,
 * wird deshalb zu `application/octet-stream` (plus nosniff und eine
 * Sperr-CSP), damit der Browser es nie ausführt.
 */
const MEDIA_TYPE_PREFIXES = ['video/', 'audio/', 'image/'];
const MEDIA_TYPE_EXACT = new Set([
  'application/mp4',
  'application/octet-stream',
  'binary/octet-stream',
  'text/vtt',
]);

function safeContentType(raw: string | null): string {
  const value = (raw ?? '').split(';')[0]!.trim().toLowerCase();
  if (MEDIA_TYPE_PREFIXES.some((p) => value.startsWith(p))) return raw!;
  if (MEDIA_TYPE_EXACT.has(value)) return raw!;
  return 'application/octet-stream';
}

/** Playlist-Body mit Deckel lesen — ein fremder Server darf uns nicht mit einer
 *  endlosen „Playlist" den Speicher fluten (Vorbild: readCappedJson in AP). */
async function readCappedText(stream: IncomingMessage, limit: number): Promise<string | null> {
  const declared = Number(stream.headers['content-length'] ?? '');
  if (Number.isFinite(declared) && declared > limit) {
    stream.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > limit) {
      stream.destroy();
      return null;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const remoteMediaRoutes: FastifyPluginAsync = async (app) => {
  app.route({
    method: ['GET', 'HEAD'],
    url: '/remote-media/hls',
    ...(isTest ? {} : { config: { rateLimit: { max: 600, timeWindow: '1 minute' } } }),
    handler: async (req, reply) => {
      const parsed = proxyQuerySchema.safeParse(req.query);
      if (!parsed.success) return reply.status(404).send();

      const target = verifyProxyTarget(parsed.data);
      if (!target) return reply.status(404).send();

      // Die Kette darf den Ursprung nicht verlassen. Playlists sind
      // fremdkontrolliert: Ohne diese Prüfung genügte eine Zeile
      // `https://fremdes-opfer.example/riesendatei` in der Playlist einer
      // abonnierten Instanz, um unsere Leitung als Verstärker zu benutzen.
      // Erlaubt sind der Ursprungs-Host, seine Subdomains und Hosts, die diese
      // Instanz ohnehin schon als Medienquelle kennt (fremder Objektspeicher).
      const targetHost = hostOfUrl(target.url);
      if (
        !isRelatedHost(targetHost, target.rootHost) &&
        !(await isKnownRemoteMediaHost(targetHost))
      ) {
        req.log.warn(
          { target: target.url, rootHost: target.rootHost },
          'Föderiertes Medium zeigt aus dem Ursprung heraus — abgelehnt',
        );
        return reply.status(404).send();
      }

      // Signierte URLs bleiben Stunden gültig — Aus-Schalter, Domain-Sperre und
      // ein auf „nie" gestellter Host müssen deshalb hier greifen, nicht erst
      // bei der nächsten Serialisierung.
      if (!(await isRemoteMediaProxyAllowed(target.url))) return reply.status(404).send();

      const range = req.headers.range;
      const result = await fetchRemoteMedia(target.url, {
        ...(typeof range === 'string' ? { range } : {}),
      });
      if ('error' in result) {
        req.log.warn(
          { target: target.url, reason: result.reason ?? result.error },
          'Föderiertes Medium nicht abrufbar',
        );
        return reply
          .status(502)
          .send(errorBody(req, 'REMOTE_MEDIA_UNAVAILABLE', 'Quelle nicht erreichbar.'));
      }

      const { stream, status, headers, finalUrl } = result;
      const ok = status >= 200 && status < 300;

      // Playlist? Dann umschreiben, damit auch Varianten und Segmente über uns
      // laufen — sonst greift der Player wieder direkt auf den kaputten Host zu.
      if (
        target.depth < MAX_PLAYLIST_DEPTH &&
        looksLikePlaylist(headers['content-type'] ?? null, finalUrl)
      ) {
        if (!ok) {
          stream.destroy();
          return reply
            .status(status === 404 ? 404 : 502)
            .header('cache-control', 'no-store')
            .send();
        }
        const body = await readCappedText(stream, MAX_PLAYLIST_BYTES);
        if (body === null) return reply.status(502).header('cache-control', 'no-store').send();
        return reply
          .type('application/vnd.apple.mpegurl')
          .header('cache-control', 'public, max-age=30')
          .send(rewriteRemotePlaylist(body, finalUrl, target.depth, target.rootHost));
      }

      const declared = Number(headers['content-length'] ?? '');
      if (Number.isFinite(declared) && declared > MAX_SEGMENT_BYTES) {
        stream.destroy();
        req.log.warn({ target: target.url, declared }, 'Föderiertes Medium zu groß — abgelehnt');
        return reply.status(502).header('cache-control', 'no-store').send();
      }

      reply.status(status);
      for (const name of PASS_THROUGH) {
        // Bei dekomprimierter Übertragung passt die gemeldete Länge nicht mehr
        // zum Body — dann lieber gar keine Angabe als eine falsche (der Client
        // wartete sonst auf Bytes, die nie kommen).
        if (name === 'content-length' && headers['content-encoding']) continue;
        const value = headers[name];
        if (typeof value === 'string') reply.header(name, value);
      }
      reply.header('content-type', safeContentType(headers['content-type'] ?? null));
      reply.header('x-content-type-options', 'nosniff');
      reply.header('content-security-policy', "default-src 'none'; sandbox");
      // Nur Erfolge zwischenspeichern: Ein kurzzeitiges 503 der Gegenseite eine
      // Stunde lang festzuhalten hieße, dass der Player auch nach der Erholung
      // weiter den Fehler aus dem Browser-Cache liest.
      reply.header('cache-control', ok ? 'public, max-age=3600' : 'no-store');

      if (req.method === 'HEAD') {
        stream.destroy();
        return reply.send();
      }
      // Notbremse für Antworten ohne Längenangabe (chunked): mitzählen und
      // kappen, statt beliebig viel fremden Traffic durchzureichen.
      let sent = 0;
      stream.on('data', (chunk: Buffer) => {
        sent += chunk.length;
        if (sent > MAX_SEGMENT_BYTES) stream.destroy();
      });
      return reply.send(stream);
    },
  });

  // Der Player meldet, dass die direkte Wiedergabe scheiterte. Wir prüfen den
  // Host daraufhin selbst nach und schalten ihn bei wiederholten Meldungen auf
  // den Proxy um — deshalb genügt hier die Video-ID: Die URL nimmt der Server
  // aus seiner eigenen Datenbank, nicht aus dem Request.
  app.post(
    '/remote-media/report',
    {
      // Anmeldung erforderlich: Die Meldung kostet fremde Bandbreite (wir
      // liefern danach selbst aus). Anonym wäre das ein Einzeiler, um jede
      // gesunde Instanz dauerhaft über unseren Server zu zwingen.
      preHandler: app.requireAuth,
      ...(isTest ? {} : { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }),
    },
    async (req, reply) => {
      const parsed = reportSchema.safeParse(req.body);
      if (!parsed.success) return reply.status(204).send();

      const video = await db
        .select({ hlsUrl: remoteVideos.hlsUrl })
        .from(remoteVideos)
        .where(eq(remoteVideos.id, parsed.data.videoId))
        .get();
      if (video?.hlsUrl) await reportRemoteMediaFailure(video.hlsUrl, req.user!.id);
      return reply.status(204).send();
    },
  );
};

export default remoteMediaRoutes;
