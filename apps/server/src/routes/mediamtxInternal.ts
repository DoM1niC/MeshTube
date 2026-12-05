import { timingSafeEqual } from 'node:crypto';
import { rkey } from '../lib/redisKeys.js';
import type { FastifyPluginAsync } from 'fastify';
import {
  authorizePublish,
  authorizeRead,
  setStreamLiveByHandle,
  streamUnavailableByHandle,
} from '../services/liveStreams.js';
import { authPayloadIngestProtocol } from '../lib/mediamtx.js';
import { lookupTicketInMemory } from '../services/publishTickets.js';
import { rememberPublisher } from '../services/livePublishers.js';
import { rememberLiveReader } from '../services/liveRevocation.js';
import { restreamBridgeAllowed, syncRestreamByHandle } from '../services/liveRestream.js';
import {
  BRIDGE_PREFIX,
  RESTREAM_USER,
  RESTREAM_VIEWER,
  handleOfBridgePath,
  isRestreamPassword,
} from '../lib/restreamBridge.js';
import { getSettings } from '../services/settings.js';

// Payload, das MediaMTX per POST an den Auth-Hook schickt.
interface MediaMtxAuthPayload {
  user?: string;
  password?: string;
  token?: string;
  ip?: string;
  action?: 'publish' | 'read' | 'playback' | 'api' | 'metrics' | 'pprof';
  path?: string;
  protocol?: string;
  id?: string;
  query?: string;
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

// Shared-Secret aus dem URL-Pfad prüfen (MediaMTX ruft exakt die konfigurierte
// URL inkl. Secret-Segment). Leeres Secret in den Einstellungen ⇒ immer abgelehnt.
async function checkSecret(secret: string): Promise<boolean> {
  const { mediamtxAuthSecret } = await getSettings();
  const expected = mediamtxAuthSecret.trim();
  if (!expected) return false;
  return safeEqual(secret, expected);
}

// Diese Routen werden NUR von MediaMTX aufgerufen (kein Session-/Bearer-Auth).
// Absicherung über das Secret im Pfad + interne Erreichbarkeit.
const mediamtxInternalRoutes: FastifyPluginAsync = async (app) => {
  // Auth-Hook: eine URL für Publish (OBS/WHIP/MoQ) UND Read (WHEP/HLS).
  // Antwort 2xx = erlaubt, 401 = abgelehnt.
  app.post('/internal/mediamtx/auth/:secret', async (req, reply) => {
    const { secret } = req.params as { secret: string };
    if (!(await checkSecret(secret))) {
      return reply.code(401).send({ error: 'invalid secret' });
    }
    const body = (req.body ?? {}) as MediaMtxAuthPayload;
    const path = (body.path ?? '').trim();
    const action = body.action ?? 'read';

    // api/metrics/pprof sind in der mediamtx.yml eigentlich excluded — defensiv erlauben
    if (action === 'api' || action === 'metrics' || action === 'pprof') {
      return reply.code(200).send({ ok: true });
    }
    if (!path) return reply.code(401).send({ error: 'no path' });

    // Ton-Brücke (Multistreaming, Opus → AAC): ffmpeg auf dem MediaMTX-Host
    // liest den Kanal und schreibt `_restream/<handle>`. Nur mit dem
    // abgeleiteten Zugang — RTSP fragt zuerst ohne an, dann mit (401 → Retry).
    if (body.user === RESTREAM_USER) {
      const target = action === 'publish' ? handleOfBridgePath(path) : path;
      const allowed =
        target !== null &&
        ((action === 'publish' && path.startsWith(BRIDGE_PREFIX)) ||
          (action === 'read' && !path.startsWith(BRIDGE_PREFIX))) &&
        isRestreamPassword(target, body.password) &&
        (await restreamBridgeAllowed(target));
      if (!allowed) return reply.code(401).send({ error: 'unauthorized' });
      // Bei einem Widerruf (geschützter Stream) ist das KEIN Zuschauer
      if (action === 'read' && body.id) {
        await rememberLiveReader(body.id, path, RESTREAM_VIEWER, '').catch(() => {});
      }
      return reply.code(200).send({ ok: true });
    }
    // Der interne Pfad gehört allein der Brücke (MediaMTX' forward liest ihn
    // intern, ohne Hook) — niemand sonst darf dort senden oder zusehen.
    if (path.startsWith(BRIDGE_PREFIX)) return reply.code(401).send({ error: 'unauthorized' });

    if (action === 'publish') {
      // Ticket (Browser-WHIP) hat Vorrang; sonst Key aus password/token.
      let ticketChannelId: string | null = null;
      if (body.token) {
        ticketChannelId =
          (await app.redis.get(rkey(`mtx_ticket:${body.token}`)).catch(() => null)) ??
          lookupTicketInMemory(body.token);
      }
      const keyCandidate = body.password || body.token || undefined;
      const result = await authorizePublish(path, { password: keyCandidate, ticketChannelId });
      if (!result.allowed) return reply.code(401).send({ error: 'unauthorized' });
      // Key oder Ticket? Entscheidet später, ob ein sauberes Ende sofort
      // beendet (siehe streamUnavailableByHandle). Abgewartet: Der
      // Unavailable-Hook darf es nicht verpassen; Valkey kostet ~1 ms.
      if (body.id && result.via) {
        await rememberPublisher(body.id, result.via).catch(() => {});
      }
      // Sofort live setzen (Backstop bleibt der Reconciler). Das Protokoll
      // kommt AUS DEM PAYLOAD — hier darf nichts nachgeschlagen werden:
      // MediaMTX wartet auf diese Antwort, bevor es den Stream annimmt.
      if (result.channel) {
        await setStreamLiveByHandle(
          result.channel.handle,
          true,
          req.log,
          authPayloadIngestProtocol(body.protocol),
        ).catch(() => {});
      }
      return reply.code(200).send({ ok: true });
    }

    // read / playback — bei geschützten Streams steckt das Wiedergabe-Ticket in
    // `token` (MediaMTX füllt es aus `Authorization: Bearer …`). Manche Clients
    // können nur Basic-Auth: dort landet es im Passwortfeld.
    const result = await authorizeRead(path, body.token || body.password || null);
    if (!result.allowed) return reply.code(401).send({ error: 'unauthorized' });
    // MediaMTX fragt nur beim Aufbau der Session. Wer sie geöffnet hat, merken
    // wir uns unter ihrer ID (= Session-ID der Control-API) — ein späterer
    // Widerruf prüft genau diese Session nach (services/liveRevocation.ts).
    // Abgewartet, damit ein Widerruf direkt danach den Merker schon findet
    // (sonst träfe er die Session als „unbekannt"); kostet ~1 ms, und ohne
    // bereites Valkey geht es sofort in den Speicher-Fallback.
    if (result.reader && body.id) {
      await rememberLiveReader(body.id, path, result.reader.viewerId, result.reader.epoch).catch(
        () => {},
      );
    }
    return reply.code(200).send({ ok: true });
  });

  // runOnAvailable: Stream sendet → live (path als Query, damit kein Body-Parser nötig)
  app.post('/internal/mediamtx/ready/:secret', async (req, reply) => {
    const { secret } = req.params as { secret: string };
    if (!(await checkSecret(secret))) return reply.code(401).send({ error: 'invalid secret' });
    const { path } = req.query as { path?: string };
    if (path) {
      await setStreamLiveByHandle(path.trim(), true, req.log).catch(() => {});
      // Jetzt stehen die Spuren fest: Multistreaming-Ziele zuordnen (Opus-Quelle
      // → RTMP-Ziele über die Ton-Brücke, sonst direkt). Nicht abwarten.
      void syncRestreamByHandle(path.trim(), req.log).catch(() => {});
    }
    return reply.code(200).send({ ok: true });
  });

  // runOnUnavailable: Publisher weg → je nach Grund sofort Ende (sauber
  // abgemeldet), nichts (neuer Publisher) oder Gnadenfrist. `reason` und
  // `source` kommen aus MTX_UNAVAILABLE_REASON / MTX_SOURCE_ID.
  app.post('/internal/mediamtx/notready/:secret', async (req, reply) => {
    const { secret } = req.params as { secret: string };
    if (!(await checkSecret(secret))) return reply.code(401).send({ error: 'invalid secret' });
    const { path, reason, source } = req.query as {
      path?: string;
      reason?: string;
      source?: string;
    };
    if (path) {
      await streamUnavailableByHandle(
        path.trim(),
        { reason: reason?.trim(), sourceId: source?.trim() },
        req.log,
      ).catch(() => {});
    }
    return reply.code(200).send({ ok: true });
  });
};

export default mediamtxInternalRoutes;
