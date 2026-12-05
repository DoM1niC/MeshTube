import { readFile } from 'node:fs/promises';
import { posix, sep } from 'node:path';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { LogController, type FastifyError } from 'fastify';
import { ZodError } from 'zod';
import { env, isDev, isTest } from './env.js';
import { ApiError, errorBody } from './lib/errors.js';
import { localeOf, tr } from './lib/i18n.js';
import authPlugin from './plugins/auth.js';
import castPlugin from './plugins/cast.js';
import watchPartyPlugin from './plugins/watchParty.js';
import chatPlugin from './plugins/chat.js';
import metricsPlugin from './plugins/metrics.js';
import queuePlugin from './plugins/queue.js';
import redisPlugin from './plugins/redis.js';
import { setLivePublisherStore } from './services/livePublishers.js';
import { setLiveReaderStore } from './services/liveRevocation.js';
import uploadPlugin from './plugins/upload.js';
import adminRoutes from './routes/admin.js';
import apiTokenRoutes from './routes/apiTokens.js';
import authRoutes from './routes/auth.js';
import deviceLoginRoutes from './routes/deviceLogin.js';
import handoffRoutes from './routes/handoff.js';
import analyticsRoutes from './routes/analytics.js';
import castRoutes from './routes/cast.js';
import watchPartyRoutes from './routes/watchParties.js';
import channelRoutes from './routes/channels.js';
import chatRoutes from './routes/chat.js';
import collaborationRoutes from './routes/collaborations.js';
import emoteRoutes from './routes/emotes.js';
import engagementRoutes from './routes/engagement.js';
import healthzRoutes from './routes/healthz.js';
import instanceRoutes from './routes/instance.js';
import activityPubRoutes from './routes/activitypub.js';
import liveRoutes from './routes/live.js';
import mediamtxInternalRoutes from './routes/mediamtxInternal.js';
import mentionRoutes from './routes/mentions.js';
import metricsRoutes from './routes/metrics.js';
import notificationRoutes from './routes/notifications.js';
import oembedRoutes from './routes/oembed.js';
import oidcRoutes from './routes/oidc.js';
import playlistRoutes from './routes/playlists.js';
import pushRoutes from './routes/push.js';
import remoteMediaRoutes from './routes/remoteMedia.js';
import runnerRoutes from './routes/runner.js';
import subscriptionRoutes from './routes/subscriptions.js';
import userRoutes from './routes/users.js';
import videoRoutes from './routes/videos.js';
import wellKnownAndroidRoutes from './routes/wellKnownAndroid.js';
import seoRoutes from './routes/seo.js';
import { rewriteHlsPlaylist } from './lib/hlsRewrite.js';
import { mediaTokenFromUrl, signMediaToken } from './lib/mediaToken.js';
import { mediaFilePath } from './services/media.js';
import { canReadVideoMedia, viewerFromMediaToken } from './services/mediaAccess.js';
import { ensureThumbVariant, requestedThumbWidth } from './services/thumbVariants.js';
import { loadRemoteMediaHosts } from './services/remoteMediaHosts.js';

export async function buildApp() {
  const app = Fastify({
    // Hinter dem Reverse-Proxy (nginx/Caddy): X-Forwarded-For/Proto auswerten,
    // damit req.ip die echte Client-IP ist (sonst landen alle im selben
    // Rate-Limit-Bucket) und secure-Cookies das https-Schema erkennen.
    // Voraussetzung: Der App-Port ist NICHT öffentlich exponiert, nur der Proxy.
    trustProxy: true,
    // Keine automatischen Per-Request-Zeilen („incoming request"/„request
    // completed") — bei Polling (Glocke, Runner) und Föderation spammt das nur.
    // Fehler bleiben sichtbar: der setErrorHandler unten loggt sie explizit.
    // (Über den LogController — die Top-Level-Option `disableRequestLogging`
    // ist seit Fastify 5.12 veraltet und fällt mit Fastify 6 weg.)
    logController: new LogController({ disableRequestLogging: true }),
    logger: isTest
      ? false
      : isDev
        ? {
            level: 'debug',
            transport: {
              target: 'pino-pretty',
              options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
            },
          }
        : { level: 'info' },
  });

  // In Produktion nur die eigene Web-Origin zulassen (sonst kann jede fremde
  // Website credentialisierte API-Calls lesen). Anfragen OHNE Origin gehen
  // durch — so spricht die native App (OkHttp schickt keinen Origin-Header),
  // ebenso Skripte und Server. Die früheren localhost-/capacitor://-Origins der
  // WebView-App sind bewusst weg: Unter http://localhost läuft auf einem
  // Rechner auch jeder beliebige lokale Dev-Server. In Dev/Test bleibt es
  // offen, damit LAN-Tests von anderen Geräten nicht am CORS scheitern.
  const allowedOrigins = new Set([env.PUBLIC_BASE_URL]);
  await app.register(cors, {
    origin:
      env.NODE_ENV === 'production'
        ? (origin, cb) => cb(null, !origin || allowedOrigins.has(origin))
        : true,
    credentials: true,
    // Default wäre nur GET,HEAD,POST → PATCH/DELETE (Kommentar bearbeiten/löschen,
    // Video-/Kanal-Updates) scheiterten cross-origin (Dev-Server im LAN) am Preflight.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // tus-Uploads: Resumable-Header cross-origin lesbar machen (Medien-/API-
    // Domain getrennt von der Web-Origin, Dev-Server im LAN)
    exposedHeaders: [
      'Location',
      'Upload-Offset',
      'Upload-Length',
      'Tus-Resumable',
      'Tus-Version',
      'Tus-Max-Size',
      'Tus-Extension',
    ],
  });

  // Security-Header. Der Fastify-Server liefert nur JSON-API + Medien (kein HTML),
  // daher CSP hier aus — die HTML-CSP gehört zur Web-App (nginx/SvelteKit). CORP
  // muss cross-origin sein, sonst können andere Origins (separate Medien-Domain,
  // eingebettete Player auf fremden Seiten) /media + HLS nicht laden.
  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginEmbedderPolicy: false,
    hsts: { maxAge: 63072000, includeSubDomains: true },
  });
  await app.register(redisPlugin);
  // Widerruf laufender Live-Wiedergaben: Session → Zuschauer liegt in Valkey,
  // damit jede Server-Instanz die Sessions der anderen nachprüfen kann.
  setLiveReaderStore(app.redis);
  // Key oder Ticket je Publisher-Session (sauberes Ende → sofort beenden?)
  setLivePublisherStore(app.redis);
  await app.register(authPlugin);
  await app.register(queuePlugin);
  await app.register(uploadPlugin);
  // WebSocket-Unterstützung + Livechat-Hub (Valkey Pub/Sub Fan-out)
  await app.register(websocket);
  await app.register(metricsPlugin);
  await app.register(chatPlugin);
  // „Auf dem Fernseher abspielen": Fernseher ↔ Handy (ebenfalls Valkey Pub/Sub)
  await app.register(castPlugin);
  // Gemeinsam ansehen (Watch Party): Wiedergabestand, Mitglieder, Chat
  await app.register(watchPartyPlugin);
  if (!isTest) {
    await app.register(rateLimit, { global: false });
  }

  // Bild-Uploads (Avatare, Banner, Thumbnails) als roher image/*-Body
  app.addContentTypeParser(
    /^image\/(png|jpe?g|webp|gif|avif)$/,
    { parseAs: 'buffer', bodyLimit: 15 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );

  // Untertitel-Uploads (.vtt/.srt) als roher Text-Body
  app.addContentTypeParser(
    /^(text\/plain|text\/vtt|application\/x-subrip)/,
    { parseAs: 'string', bodyLimit: 2 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );

  // Medien (Avatare, Thumbnails, HLS) aus MEDIA_DIR.
  // Caching: Avatare/Banner/Thumbnails/Preview/HLS-Segmente haben stabile bzw.
  // zeitgestempelte Dateinamen (Avatar-Wechsel ⇒ neuer Name) → lange, immutable
  // cachen. Das verhindert den Revalidierungs-Sturm (max-age=0), der iOS-Safari
  // beim Scrollen/Rerendern alle Bilder neu über den SSR-Proxy laden ließ und
  // dort intermittierend abbrach ("?"-Broken-Image). Ausnahmen: HLS-Playlists
  // (.m3u8) nur kurz (können bei VOD/Live-Aufnahme aktualisiert werden) und
  // Live-Thumbnails (/media/live/…, ändern sich in-place) gar nicht cachen.
  // Zugriffsschutz für /media. Ohne ihn wäre jede Datei allein über ihre URL
  // abrufbar — auch private Videos, Videos eingeschränkter Kanäle (audience)
  // und Originaldateien bei deaktiviertem Download. Läuft als preHandler, damit
  // req.user (onRequest-Hook in plugins/auth.ts) bereits gesetzt ist.
  // Antwort ist immer 404 (nicht 403), um die Existenz nicht zu verraten.
  app.addHook('preHandler', async (req, reply) => {
    const rawPath = req.url.split('?')[0] ?? '';
    if (!rawPath.startsWith('/media/')) return;

    const notFound = () =>
      reply
        .code(404)
        .header('cache-control', 'no-store')
        .send(errorBody(req, 'NOT_FOUND', 'Nicht gefunden.'));

    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      decoded = rawPath;
    }

    // Die Sicht des Wächters MUSS der Sicht des Dateiservers entsprechen.
    // @fastify/send normalisiert intern (normalize('.' + sep + path)) und faltet
    // dabei leere und Punkt-Segmente weg. Ohne dieselbe Normalisierung hier
    // umging '/media//videos/<id>/…' JEDE Prüfung: der Anker-Regex traf nicht,
    // der Hook ließ durch, und fastify-static lieferte die Datei aus — private
    // Videos und laufende tus-Uploads kamen so mit 200 heraus (nachgewiesen).
    const norm = posix.normalize(decoded);
    if (!norm.startsWith('/media/')) return notFound();
    const rel = norm.slice('/media/'.length);
    if (rel === '' || rel.startsWith('/') || rel.includes('..')) return notFound();

    // Laufende tus-Uploads sind nie öffentlich abrufbar
    if (rel.startsWith('tmp-uploads/')) return notFound();

    // Fail-closed: Nur bekannte öffentliche Präfixe passieren ungeprüft. Früher
    // galt „kein Treffer ⇒ durchlassen"; jedes neue Medien-Verzeichnis wäre
    // damit automatisch öffentlich gewesen.
    const match = /^videos\/([^/]+)\//.exec(rel);
    if (!match) {
      // Vollständige Liste der Schreibpfade außerhalb von videos/:
      // avatars/ (users.ts, avatar.ts), emotes/ (emotes.ts),
      // channels/<id>/ (channels.ts, channelImports.ts — Avatar + Banner),
      // live/<channelId>/ (liveThumbnail.ts).
      const PUBLIC_PREFIXES = ['avatars/', 'channels/', 'emotes/', 'live/'];
      if (!PUBLIC_PREFIXES.some((p) => rel.startsWith(p))) return notFound();
      return;
    }
    const videoId = match[1]!;

    // case-insensitiv: Auf APFS/exFAT/SMB trifft 'ORIGINAL.mp4' dieselbe Datei,
    // würde hier aber nicht als Original erkannt — und damit die
    // Download-Schalter und die Token-Sperre unten umgehen.
    const original = /(^|\/)original\.[^/]+$/i.test(rel);

    // Session zuerst; der Medien-Token ist nur der Fallback für die separate
    // Medien-Domain (dorthin geht das host-only Cookie nicht) und für Player,
    // die keine Session mitschicken (native App).
    let viewer = req.user;
    if (!viewer) {
      const token = mediaTokenFromUrl(req.url);
      // Der 'm'-Token gilt ausdrücklich NICHT für Originaldateien — sonst wäre
      // jedes ausgelieferte Thumbnail ein Download-Schlüssel.
      if (token && !original) viewer = await viewerFromMediaToken(token, videoId);
    }

    if (!(await canReadVideoMedia(videoId, viewer, { original }))) return notFound();

    // Cache-Klasse bestimmen: Was auch ohne Anmeldung abrufbar ist, darf
    // öffentlich gecacht werden — alles andere niemals (sonst liefert der erste
    // Zwischen-Cache es danach ungeprüft an alle aus).
    const isPublic = await canReadVideoMedia(videoId, null, { original });
    req.mediaPublic = isPublic;

    // Kleine Variante eines Vorschaubilds (?w=320|640, services/thumbVariants.ts).
    // Geht dabei etwas schief, liefert fastify-static unten einfach das Original.
    const width = requestedThumbWidth(req.url, rel);
    if (width) {
      const variant = await ensureThumbVariant(rel, width).catch((err: unknown) => {
        req.log.warn({ err, rel, width }, 'Vorschaubild-Variante fehlgeschlagen');
        return null;
      });
      const body = variant ? await readFile(mediaFilePath(variant)).catch(() => null) : null;
      if (body) {
        return reply
          .type('image/webp')
          .header(
            'cache-control',
            isPublic ? 'public, max-age=31536000, immutable' : 'private, max-age=300',
          )
          .send(body);
      }
    }

    // Geschützte HLS-Playlists umschreiben, damit Varianten und Segmente den
    // Token mitbekommen. Deckt auch natives HLS (iOS) ab, wo es keinen
    // Client-Hook gibt. Öffentliche Playlists gehen unverändert durch
    // fastify-static (immutable, CDN-freundlich).
    if (!isPublic && rel.endsWith('.m3u8') && viewer) {
      const body = await readFile(mediaFilePath(rel), 'utf8').catch(() => null);
      if (body === null) return notFound();
      const token = signMediaToken(viewer.id, videoId, 'm', viewer.mediaEpoch);
      return reply
        .type('application/vnd.apple.mpegurl')
        .header('cache-control', 'private, max-age=30')
        .send(rewriteHlsPlaylist(body, token));
    }
  });

  // Cache-Klasse durchsetzen: setHeaders von fastify-static kennt den Request
  // nicht, deshalb hier. Öffentliches behält seine immutable-Header.
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/media/') && req.mediaPublic === false) {
      // Einen bereits gesetzten Wert NICHT überschreiben: die umgeschriebene
      // HLS-Playlist oben wählt bewusst kürzere 30 s, damit ein entzogener
      // Zugriff nicht bis zu 5 min aus dem Browser-Cache weiterläuft.
      if (!reply.getHeader('cache-control')) {
        reply.header('cache-control', 'private, max-age=300');
      }
      reply.header('vary', 'Origin, Cookie, Authorization');
    }
    return payload;
  });

  await app.register(fastifyStatic, {
    root: env.MEDIA_DIR,
    prefix: '/media/',
    decorateReply: false,
    cacheControl: false, // Cache-Control setzen wir selbst je nach Dateityp
    setHeaders: (reply, filePath) => {
      if (filePath.endsWith('.m3u8')) {
        reply.header('cache-control', 'public, max-age=30');
      } else if (filePath.includes(`${sep}live${sep}`)) {
        reply.header('cache-control', 'no-cache');
      } else {
        reply.header('cache-control', 'public, max-age=31536000, immutable');
      }
    },
  });

  // Meldungen in der Sprache der Anfrage (lib/i18n.ts)
  app.setErrorHandler((err: FastifyError | ApiError | ZodError, req, reply) => {
    const locale = localeOf(req);
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          // Eigene Schema-Meldungen sind deutsche Texte → übersetzbar; Zods
          // eigene (englische) bleiben unverändert
          message: err.issues
            .map((issue) => `${issue.path.join('.') || 'body'}: ${tr(issue.message, locale)}`)
            .join('; '),
        },
      });
    }
    if (err instanceof ApiError) {
      return reply.code(err.statusCode).send({
        error: { code: err.code, message: tr(err.template, locale, err.params) },
      });
    }
    req.log.error({ err }, 'Unbehandelter Fehler');
    const statusCode = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    return reply.code(statusCode).send({
      error: {
        code: typeof err.code === 'string' ? err.code : 'INTERNAL_ERROR',
        message: statusCode >= 500 ? tr('Interner Serverfehler', locale) : err.message,
      },
    });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: tr('Route {method} {url} existiert nicht', localeOf(req), {
          method: req.method,
          url: req.url,
        }),
      },
    });
  });

  await app.register(healthzRoutes, { prefix: '/api/v1' });
  await app.register(instanceRoutes, { prefix: '/api/v1' });
  await app.register(authRoutes, { prefix: '/api/v1' });
  await app.register(deviceLoginRoutes, { prefix: '/api/v1' });
  await app.register(apiTokenRoutes, { prefix: '/api/v1' });
  await app.register(oidcRoutes, { prefix: '/api/v1' });
  await app.register(handoffRoutes, { prefix: '/api/v1' });
  await app.register(adminRoutes, { prefix: '/api/v1' });
  await app.register(channelRoutes, { prefix: '/api/v1' });
  await app.register(videoRoutes, { prefix: '/api/v1' });
  await app.register(collaborationRoutes, { prefix: '/api/v1' });
  await app.register(analyticsRoutes, { prefix: '/api/v1' });
  await app.register(userRoutes, { prefix: '/api/v1' });
  await app.register(subscriptionRoutes, { prefix: '/api/v1' });
  await app.register(remoteMediaRoutes, { prefix: '/api/v1' });
  await app.register(notificationRoutes, { prefix: '/api/v1' });
  await app.register(pushRoutes, { prefix: '/api/v1' });
  await app.register(engagementRoutes, { prefix: '/api/v1' });
  await app.register(mentionRoutes, { prefix: '/api/v1' });
  await app.register(playlistRoutes, { prefix: '/api/v1' });
  await app.register(oembedRoutes, { prefix: '/api/v1' });
  await app.register(liveRoutes, { prefix: '/api/v1' });
  await app.register(chatRoutes, { prefix: '/api/v1' });
  await app.register(castRoutes, { prefix: '/api/v1' });
  await app.register(watchPartyRoutes, { prefix: '/api/v1' });
  await app.register(emoteRoutes, { prefix: '/api/v1' });
  // Interne MediaMTX-Hooks (secret-gesichert, kein Session-Auth)
  await app.register(mediamtxInternalRoutes, { prefix: '/api/v1' });
  await app.register(runnerRoutes, { prefix: '/api/v1/runner' });
  // ActivityPub-Föderation (Root-Scope: /.well-known, /ap, /nodeinfo)
  await app.register(activityPubRoutes);
  // Android App Links (Root-Scope: /.well-known/assetlinks.json)
  await app.register(wellKnownAndroidRoutes);
  // robots.txt + Sitemaps (Root-Pfade, das Web reicht sie durch)
  await app.register(seoRoutes);
  // Prometheus (Root-Pfad, nur mit METRICS_TOKEN; das Web reicht ihn NICHT durch)
  await app.register(metricsRoutes);

  // Medien-Politik fremder Hosts vorwärmen: Die Video-Serialisierung liest den
  // Cache SYNCHRON — ohne Vorlauf ginge die erste Feed-Antwort nach einem
  // Neustart direkt an eine bekannt kaputte Instanz.
  void loadRemoteMediaHosts().catch(() => {});

  return app;
}
