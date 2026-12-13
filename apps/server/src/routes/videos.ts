import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { FastifyPluginAsync } from 'fastify';
import {
  clipVideoSchema,
  trimVideoSchema,
  createReportSchema,
  createVideoSchema,
  feedEngagementSchema,
  updateVideoSchema,
  type PublicVideo,
  type SearchSuggestChannel,
} from '@meshtube/shared';
import { z } from 'zod';
import { isTest } from '../env.js';
import { ApiError } from '../lib/errors.js';
import { mediaFilePath, videoMediaUrl } from '../services/media.js';
import { getSettings } from '../services/settings.js';
import { searchUsersForAudience } from '../services/channelAccess.js';
import { invalidateMediaAccess } from '../services/mediaAccess.js';
import {
  addVideoAudienceMember,
  listVideoAudienceMembers,
  removeVideoAudienceMember,
} from '../services/videoAudience.js';
import {
  discoveryHiddenTypes,
  hiddenSensitiveTypes,
  mergeSensitiveTypes,
} from '../services/sensitive.js';
import {
  assertVideoOwner,
  createImportDraft,
  createVideoDraft,
  deleteVideo,
  findVideoById,
  getVideoForViewer,
  getWatchProgress,
  listContinueWatching,
  listGuestShortsFeed,
  listMyVideos,
  MY_VIDEOS_IDS_MAX,
  listPersonalizedFeed,
  listPersonalizedShortsFeed,
  listPublicFeed,
  listRelatedVideos,
  listSubscribedFeed,
  listVideosByTag,
  mayDownloadVideo,
  saveWatchProgress,
  setVideoThumbnail,
  suggestTags,
  toPublicVideo,
  updateVideo,
} from '../services/videos.js';
import { blockedChannelIds, blockedRemoteActorIds } from '../services/blocks.js';
import { remoteHlsFields } from '../services/remoteMediaHosts.js';

const feedQuerySchema = z.object({
  type: z.enum(['video', 'short']).optional(),
  cursor: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  // Kategorie-Slug (Filter auf der Startseite)
  category: z.string().trim().min(1).max(50).optional(),
  // Feed-Variante (nur eingeloggt): personalisiert / Abos / Weiterschauen
  feed: z.enum(['neu', 'fuer-dich', 'abos', 'weiterschauen']).optional(),
  // Personalisierte Feeds paginieren mengenbasiert statt per Offset: `session`
  // klammert alle Seiten EINES Durchwischens, `page` zählt sie durch. Der Server
  // liefert beides in der Antwort zurück (siehe services/feedMemory.ts).
  session: z.string().trim().min(1).max(64).optional(),
  page: z.coerce.number().int().min(1).max(500).optional(),
  // Einstieg über eine Kanalseite (Handle oder Kanal-ID): dessen Inhalte werden
  // VOLLSTÄNDIG durchgespielt, danach läuft der Feed normal weiter. Der Lauf ist
  // positionsbasiert: `channelSort` ist die Reihenfolge der Kanalseite,
  // `channelAnchor` das Video, mit dem der Lauf begonnen hat (er setzt dahinter
  // an), `channelCursor` die vom Client zurückgeschickte Position im Lauf.
  channel: z.string().trim().min(1).max(120).optional(),
  channelSort: z.enum(['newest', 'popular', 'oldest']).optional(),
  channelAnchor: z.string().trim().min(1).max(64).optional(),
  channelCursor: z.coerce.number().int().min(0).max(100_000).optional(),
  // Gäste haben kein serverseitiges Gedächtnis und führen ihre zuletzt
  // gesehenen Shorts selbst mit (localStorage) — kommagetrennte IDs.
  exclude: z.string().trim().max(12_000).optional(),
  // browse=1: immersiver Shorts-Feed (Durchwischen) — die instanzweite
  // Discovery-Regel (sexuell/gewalttätig ausblenden) greift dort NICHT;
  // die Zuschauer-Richtlinie (Warnschirm/Blur/hide) gilt weiterhin.
  browse: z.enum(['1']).optional(),
});

const videoRoutes: FastifyPluginAsync = async (app) => {
  // Rate-Limit-Helper (im Test aus, sonst pro IP/Minute) — für teure/anonyme
  // bzw. ressourcenintensive Routen (Volltextsuche, Import-Jobs).
  const rl = (max: number) =>
    isTest ? {} : { config: { rateLimit: { max, timeWindow: '1 minute' } } };

  // Autocomplete für Tags (global, nach Nutzungshäufigkeit)
  app.get('/tags/suggest', async (req, reply) => {
    const { q } = z.object({ q: z.string().trim().min(1).max(30) }).parse(req.query);
    return reply.send(await suggestTags(q));
  });

  // Öffentliche Kategorie-Liste (Dropdowns + Startseiten-Filter)
  app.get('/categories', async (req, reply) => {
    // ?ranked=1 → nach Popularität (meiste sichtbare Videos/Stories) für die Chips;
    // ohne Parameter die feste Reihenfolge (Dropdowns)
    const ranked = (req.query as { ranked?: string }).ranked === '1';
    const { listCategories, listCategoriesRanked } = await import('../services/categories.js');
    return reply.send(await (ranked ? listCategoriesRanked() : listCategories()));
  });

  // Öffentlicher Feed für die Startseite
  app.get('/videos/feed', async (req, reply) => {
    const query = feedQuerySchema.parse(req.query);
    const { feed, cursor, limit, session, page } = query;
    // Personalisierte Feeds nur für eingeloggte Nutzer — sonst öffentlicher Feed.
    if (req.user && feed && feed !== 'neu') {
      if (feed === 'fuer-dich') {
        return reply.send(
          await listPersonalizedFeed(req.user.id, {
            cursor,
            limit,
            session,
            page,
            category: query.category,
          }),
        );
      }
      if (feed === 'abos') {
        // type steuert Abo-Videos (Default) vs. Abo-Shorts (type=short).
        // Die Shorts-REIHE wird gemischt (Kanal-Vielfalt + Rotation) — sie lädt
        // nicht nach. Das Video-GRID bleibt strikt chronologisch, weil sein
        // Infinite Scroll auf dem publishedAt-Cursor aufsetzt.
        return reply.send(
          await listSubscribedFeed(req.user.id, {
            cursor,
            limit,
            type: query.type,
            arrange: query.type === 'short',
          }),
        );
      }
      if (feed === 'weiterschauen') {
        return reply.send(await listContinueWatching(req.user.id));
      }
    }
    // Discovery-Fläche (Start-Feeds/-Reihen) vs. immersiver Shorts-Feed: nur
    // beim Durchwischen (type=short&browse=1) greift die instanzweite Regel
    // „sexuell/gewalttätig ausblenden" NICHT — dort übernimmt der Warnschirm.
    const discovery = !(query.type === 'short' && query.browse === '1');

    // Kanal-Einstieg (Handle oder ID). Unbekannter Kanal ⇒ ignorieren, der Feed
    // läuft dann einfach normal — ein toter Parameter darf nichts kaputt machen.
    let channelId: string | undefined;
    if (query.channel) {
      const { findChannelById, findChannelByHandle } = await import('../services/channels.js');
      const found =
        (await findChannelByHandle(query.channel)) ?? (await findChannelById(query.channel));
      // Gesperrte Kanäle bekommen keinen Vorrang
      if (found && found.bannedAt === null) channelId = found.id;
    }

    // Föderierte Shorts in den Swipe-Feed einstreuen (Admin-Setting; nur erste
    // Seite — Folgeseiten bleiben rein lokal, der Client dedupliziert per ID).
    // Position: jedes 4. Element, damit sie nicht blockweise auftauchen.
    //
    // GILT NUR FÜR GÄSTE. Angemeldete Zuschauer bekommen ihre föderierten Shorts
    // aus `rankedFeed` — dort gerankt statt chronologisch (Actor-Interesse,
    // Frische, Beliebtheit, Impressions-Malus), über alle Seiten hinweg und mit
    // Sitzungs-Gedächtnis. Beides gleichzeitig anzuwenden hieße: doppelt
    // einstreuen. Gäste haben kein Profil und keine Sitzung, für sie bleibt die
    // chronologische Beimischung genau richtig.
    async function withRemoteShorts<T extends { items: PublicVideo[]; nextCursor: number | null }>(
      page: T,
    ): Promise<T> {
      if (discovery || cursor || (query.page ?? 1) > 1) return page;
      // Kanal-Einstieg bleibt unberührt: Wer gezielt einen Kanal öffnet, will
      // dessen Videos sehen und nichts dazwischen.
      if (channelId) return page;
      const settings = await getSettings();
      if (!settings.remoteShortsInFeed) return page;
      const { latestRemoteShortsAsPublic } = await import('../services/federation.js');
      const hidden = await hiddenSensitiveTypes(req.user);
      let remote = await latestRemoteShortsAsPublic(8, {
        hideSensitive: hidden.includes('other'),
        blockedActorIds: req.user ? await blockedRemoteActorIds(req.user.id) : [],
      });
      // Auch föderierte Shorts unterliegen dem Cooldown — sonst stehen bei
      // jedem Neuladen dieselben acht an denselben Positionen.
      if (req.user && remote.length > 0) {
        const { recentlyServedItemIds } = await import('../services/feedMemory.js');
        const seen = await recentlyServedItemIds(
          req.user.id,
          remote.map((v) => v.id),
        );
        const unseen = remote.filter((v) => !seen.has(v.id));
        if (unseen.length > 0) remote = unseen;
      }
      if (remote.length === 0) return page;
      const items = [...page.items];
      remote.forEach((video, index) => {
        const pos = (index + 1) * 4 - 1;
        if (pos <= items.length) items.splice(pos, 0, video);
        else items.push(video);
      });
      return { ...page, items };
    }

    // Shorts werden für eingeloggte Nutzer automatisch personalisiert
    // („Für dich" für Stories): bevorzugt die Art Shorts, die man gern schaut.
    // Ausnahme: feed=neu ⇒ strikt chronologische Shorts-Reihe (Startseite „Neueste").
    if (query.type === 'short' && req.user && query.feed !== 'neu') {
      // Kein withRemoteShorts: das Ranking mischt föderierte Shorts selbst bei.
      return reply.send(
        await listPersonalizedShortsFeed(req.user.id, {
          cursor,
          limit,
          session,
          page,
          discovery,
          channelId,
          channelSort: query.channelSort,
          channelAnchorId: query.channelAnchor,
          channelCursor: query.channelCursor,
        }),
      );
    }
    const hidden = mergeSensitiveTypes(
      await hiddenSensitiveTypes(req.user),
      discovery ? await discoveryHiddenTypes() : [],
    );
    // Gäste im Shorts-Swipe: rotierender Feed mit dem Gedächtnis, das der
    // Client mitschickt — sonst sähen Ausgeloggte bei jedem Einstieg exakt
    // dieselben Shorts in derselben Reihenfolge.
    if (query.type === 'short' && query.browse === '1' && !req.user) {
      return reply.send(
        await withRemoteShorts(
          await listGuestShortsFeed({
            channelId,
            channelSort: query.channelSort,
            channelAnchorId: query.channelAnchor,
            channelCursor: query.channelCursor,
            excludeIds: query.exclude ? query.exclude.split(',').filter(Boolean) : [],
            limit,
            page,
            hidden,
            viewer: null,
          }),
        ),
      );
    }
    return reply.send(
      await withRemoteShorts(
        await listPublicFeed({
          ...query,
          hidden,
          blockedIds: req.user ? await blockedChannelIds(req.user.id) : [],
          viewer: req.user ?? null,
        }),
      ),
    );
  });

  // Föderierte Videos (Abo-Kanäle anderer Instanzen) für die Startseite —
  // nur wenn der Admin es aktiviert hat (Einstellung remoteVideosOnHome).
  app.get('/videos/home-remote', async (req, reply) => {
    const settings = await getSettings();
    if (!settings.remoteVideosOnHome) return reply.send({ items: [] });
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(50).optional() })
      .parse(req.query);
    const { latestRemoteVideos } = await import('../services/federation.js');
    const hidden = await hiddenSensitiveTypes(req.user);
    const rows = await latestRemoteVideos(limit ?? 24, {
      hideSensitive: hidden.includes('other'),
      blockedActorIds: req.user ? await blockedRemoteActorIds(req.user.id) : [],
    });
    return reply.send({
      items: rows.map(({ video, actor }) => ({
        id: video.id,
        uri: video.uri,
        title: video.title,
        description: video.description,
        durationSeconds: video.durationSeconds,
        isShort: video.isShort,
        sensitive: video.sensitive,
        views: video.views,
        likesCount: video.likesCount,
        dislikesCount: video.dislikesCount,
        commentsCount: video.commentsCount,
        thumbnailUrl: video.thumbnailUrl,
        ...remoteHlsFields(video.hlsUrl),
        watchUrl: video.watchUrl,
        publishedAt: video.publishedAt ?? video.createdAt,
        channel: {
          id: actor.id,
          handle: actor.handle,
          name: actor.name || actor.handle,
          avatarUrl: actor.avatarUrl,
        },
      })),
    });
  });

  // Volltextsuche (FTS5) für Videos + LIKE-Suche für Kanäle
  app.get('/search', rl(30), async (req, reply) => {
    const { q, type, duration, date, category, sort } = z
      .object({
        q: z.string().trim().min(1).max(100),
        type: z.enum(['video', 'short', 'channel']).optional(),
        // Filter der Suchseite (optional)
        duration: z.enum(['kurz', 'mittel', 'lang']).optional(),
        date: z.enum(['heute', 'woche', 'monat', 'jahr']).optional(),
        category: z.string().trim().min(1).max(50).optional(),
        sort: z.enum(['relevance', 'newest', 'popular']).optional(),
      })
      .parse(req.query);
    const { searchChannels, searchVideos, trackSearchQuery } =
      await import('../services/search.js');
    const hidden = await hiddenSensitiveTypes(req.user);
    const blockedIds = req.user ? await blockedChannelIds(req.user.id) : [];
    const items =
      type === 'channel'
        ? []
        : await searchVideos(q, {
            type,
            duration,
            date,
            category,
            sort,
            hidden,
            blockedIds,
            viewer: req.user ?? null,
          });
    const channels =
      type === 'video' || type === 'short'
        ? []
        : await searchChannels(q, type === 'channel' ? 24 : 6, req.user ?? null);

    // Föderierte Videos (aus abonnierten Remote-Kanälen) mitsuchen. remote_videos
    // liegen nicht im FTS5-Index. Nicht bei Kanal-Suche; Kategorie ist ein rein
    // lokales Konzept (AP kennt keine) ⇒ bei Kategorie-Filter keine Remote-Treffer.
    const { searchRemoteVideos } = await import('../services/federation.js');
    const remoteRows =
      type === 'channel' || category
        ? []
        : await searchRemoteVideos(q, { type, hideSensitive: hidden.includes('other') });
    const remoteItems = remoteRows.map(({ video, actor }) => ({
      id: video.id,
      uri: video.uri,
      title: video.title,
      description: video.description,
      durationSeconds: video.durationSeconds,
      isShort: video.isShort,
      sensitive: video.sensitive,
      views: video.views,
      likesCount: video.likesCount,
      dislikesCount: video.dislikesCount,
      commentsCount: video.commentsCount,
      thumbnailUrl: video.thumbnailUrl,
      ...remoteHlsFields(video.hlsUrl),
      watchUrl: video.watchUrl,
      // published_at ist nullable — sonst 1970-Datum (wie /videos/home-remote)
      publishedAt: video.publishedAt ?? video.createdAt,
      channel: {
        id: actor.id,
        handle: actor.handle,
        name: actor.name || actor.handle,
        avatarUrl: actor.avatarUrl,
      },
    }));

    // Nur Suchen mit Treffern für „meistgesucht" zählen — und Tracking-Fehler
    // dürfen die Suche selbst nie scheitern lassen.
    if (items.length > 0 || channels.length > 0 || remoteItems.length > 0) {
      try {
        await trackSearchQuery(q);
      } catch (err) {
        req.log.warn({ err }, 'Suchanfragen-Tracking fehlgeschlagen');
      }
    }
    return reply.send({ items, channels, remoteItems });
  });

  // Suchvorschläge: meistgesuchte Begriffe + passende Kanäle (öffentlich)
  app.get('/search/suggest', async (req, reply) => {
    const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query);
    const { normalizeSearchQuery, searchChannels, suggestSearchQueries } =
      await import('../services/search.js');
    const normalized = normalizeSearchQuery(q ?? '');
    if (!normalized) {
      return reply.send({ queries: await suggestSearchQueries('', 8), channels: [], tags: [] });
    }
    const [queries, channelHits, tagHits] = await Promise.all([
      suggestSearchQueries(normalized, 6),
      searchChannels(normalized, 3, req.user ?? null),
      suggestTags(normalized),
    ]);
    const channels: SearchSuggestChannel[] = channelHits.map((c) => ({
      id: c.id,
      name: c.name,
      handle: c.handle,
      avatarUrl: c.avatarUrl,
    }));
    return reply.send({ queries, channels, tags: tagHits.slice(0, 5) });
  });

  // Videos zu einem Tag
  app.get('/tags/:name/videos', async (req, reply) => {
    const { name } = req.params as { name: string };
    const query = feedQuerySchema.parse(req.query);
    return reply.send(
      await listVideosByTag(name, {
        ...query,
        hidden: await hiddenSensitiveTypes(req.user),
        blockedIds: req.user ? await blockedChannelIds(req.user.id) : [],
        viewer: req.user ?? null,
      }),
    );
  });

  app.post(
    '/videos',
    { preHandler: app.requireAuth, ...rl(20), config: { apiScopes: ['upload:write'] } },
    async (req, reply) => {
      const body = createVideoSchema.parse(req.body);
      const video = await createVideoDraft(req.user!, body);
      return reply.code(201).send({
        ...(await toPublicVideo(video)),
        uploadEndpoint: '/api/v1/upload',
      });
    },
  );

  // Ganzen Kanal importieren (YouTube/@handle, Instagram-Profil, …):
  // Runner holt Metadaten + Videoliste, Server legt Kanal an, Videos laufen
  // durch die normale Import-Pipeline.
  app.post(
    '/channels/import',
    { preHandler: app.requireAuth, ...rl(5), config: { apiScopes: ['upload:write'] } },
    async (req, reply) => {
      const body = z
        .object({
          url: z.url().refine((u) => u.startsWith('http://') || u.startsWith('https://'), {
            message: 'Nur http(s)-URLs',
          }),
          // 0 = unbegrenzt (alle Videos importieren)
          maxVideos: z.number().int().min(0).default(20),
          // nach dem Import automatisch synchron halten
          keepInSync: z.boolean().default(false),
          // was geholt wird: alles, nur Langvideos oder nur Shorts
          contentKind: z.enum(['all', 'videos', 'shorts']).default('all'),
        })
        .parse(req.body);
      // Kontingent des Starters (er wird Inhaber des importierten Kanals)
      const { assertQuotaAllows } = await import('../services/quota.js');
      await assertQuotaAllows(req.user!.id, 0);
      const { createChannelImport } = await import('../services/channelImports.js');
      const job = await createChannelImport(
        req.user!,
        body.url,
        body.maxVideos,
        body.keepInSync,
        body.contentKind,
      );
      return reply.code(201).send({ id: job.id, status: job.status });
    },
  );

  app.get('/channels/import/mine', { preHandler: app.requireAuth }, async (req, reply) => {
    const { listMyChannelImports } = await import('../services/channelImports.js');
    return reply.send(await listMyChannelImports(req.user!.id));
  });

  // Import von externen Plattformen (YouTube, TikTok, Instagram, …) via yt-dlp im Runner
  app.post(
    '/videos/import',
    { preHandler: app.requireAuth, ...rl(10), config: { apiScopes: ['upload:write'] } },
    async (req, reply) => {
      const body = z
        .object({
          channelId: z.string().min(1),
          url: z.url().refine((u) => u.startsWith('http://') || u.startsWith('https://'), {
            message: 'Nur http(s)-URLs',
          }),
        })
        .parse(req.body);
      const video = await createImportDraft(req.user!, body.channelId, body.url);
      return reply.code(201).send(await toPublicVideo(video));
    },
  );

  // Eigenes Speicherkontingent + Verbrauch (Upload-Seite zeigt Balken und
  // prüft die Dateigröße VOR dem tus-Start; maxUploadBytes spart den Extra-Call)
  app.get('/videos/quota', { preHandler: app.requireAuth }, async (req, reply) => {
    const { getQuotaStatus } = await import('../services/quota.js');
    const settings = await getSettings();
    return reply.send({
      ...(await getQuotaStatus(req.user!.id)),
      maxUploadBytes: settings.maxUploadMb * 1024 * 1024,
    });
  });

  // Studio: eigene Videos, alle Status — vor /videos/:id registrieren!
  app.get(
    '/videos/mine',
    { preHandler: app.requireAuth, config: { apiScopes: ['videos:read'] } },
    async (req, reply) => {
      const query = z
        .object({
          cursor: z.coerce.number().int().nonnegative().optional(),
          sort: z.string().max(30).optional(),
          dir: z.enum(['asc', 'desc']).optional(),
          q: z.string().max(100).optional(),
          channel: z.string().min(1).optional(),
          type: z.enum(['video', 'short']).optional(),
          // Kommagetrennte Video-IDs: nur diese (Status/Fortschritt fürs
          // Studio-Polling), gedeckelt — Suche, Art und Cursor gelten dann nicht
          ids: z
            .string()
            .max(MY_VIDEOS_IDS_MAX * 65)
            .transform((raw) => raw.split(',').filter((id) => id.length > 0))
            .pipe(z.array(z.string().max(64)).max(MY_VIDEOS_IDS_MAX))
            .optional(),
        })
        .parse(req.query);
      return reply.send(
        await listMyVideos(req.user!, {
          ids: query.ids,
          offset: query.cursor,
          sort: query.sort,
          dir: query.dir,
          q: query.q,
          channelId: query.channel,
          type: query.type,
        }),
      );
    },
  );

  app.get('/videos/:id', { config: { apiScopes: ['videos:read'] } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    return reply.send(await getVideoForViewer(id, req.user));
  });

  // Leichte Live-Zähler (Aufrufe/Likes/…) fürs Echtzeit-Polling auf Watch/Shorts.
  app.get('/videos/:id/stats', async (req, reply) => {
    const { id } = req.params as { id: string };
    const video = await getVideoForViewer(id, req.user); // erzwingt Sichtbarkeit
    return reply.send({
      views: video.views,
      likes: video.likes,
      dislikes: video.dislikes,
      commentsCount: video.commentsCount,
    });
  });

  // Chat-Replay eines Live-VODs: Nachrichten der aufgezeichneten Session mit
  // Sekunden-Offsets (leer, wenn das Video keine Live-Aufnahme ist).
  app.get('/videos/:id/chat-replay', async (req, reply) => {
    const { id } = req.params as { id: string };
    const video = await getVideoForViewer(id, req.user); // erzwingt Sichtbarkeit
    const { findVideoById } = await import('../services/videos.js');
    const dbVideo = await findVideoById(id);
    if (!dbVideo?.liveStreamId || dbVideo.liveStartedAt === null) {
      return reply.send({ items: [] });
    }
    const { findChannelById } = await import('../services/channels.js');
    const channel = await findChannelById(dbVideo.channelId);
    if (!channel) return reply.send({ items: [] });
    const { loadChatReplay } = await import('../services/chat.js');
    const items = await loadChatReplay(
      channel,
      dbVideo.liveStreamId,
      dbVideo.liveStartedAt,
      video.durationSeconds,
    );
    return reply.send({ items });
  });

  // ── Untertitel (WebVTT) ─────────────────────────────────────────────

  // Spuren eines Videos (öffentlich — Sichtbarkeit wie das Video selbst)
  app.get('/videos/:id/captions', async (req, reply) => {
    const { id } = req.params as { id: string };
    await getVideoForViewer(id, req.user); // erzwingt Sichtbarkeitsregeln
    const { listCaptions } = await import('../services/captions.js');
    return reply.send({ items: await listCaptions(id) });
  });

  // Laufende/fehlgeschlagene Auto-Untertitel-Jobs (nur Inhaber/Admin) — für die
  // Fortschrittsanzeige im Studio (das Video bleibt bei Caption-Jobs 'ready').
  app.get('/videos/:id/captions/jobs', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { assertVideoOwner } = await import('../services/videos.js');
    await assertVideoOwner(id, req.user!);
    const { listCaptionJobs } = await import('../services/transcodeJobs.js');
    const { listTranslationJobs } = await import('../services/ai.js');
    const transcribing = (await listCaptionJobs(id)).map((job) => ({
      ...job,
      kind: 'transcribe' as const,
    }));
    return reply.send({ items: [...transcribing, ...listTranslationJobs(id)] });
  });

  // Untertitelspur vom Sprachmodell übersetzen lassen (läuft im Hintergrund,
  // Fortschritt über /captions/jobs)
  app.post(
    '/videos/:id/captions/translate',
    { preHandler: app.requireAuth, ...rl(10) },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { assertVideoOwner } = await import('../services/videos.js');
      const { video } = await assertVideoOwner(id, req.user!);
      const { normalizeCaptionLang } = await import('../services/captions.js');
      const body = z
        .object({ from: z.string().min(2).max(12), to: z.string().min(2).max(12) })
        .parse(req.body ?? {});
      const { startCaptionTranslation } = await import('../services/ai.js');
      await startCaptionTranslation(
        video,
        normalizeCaptionLang(body.from),
        normalizeCaptionLang(body.to),
      );
      return reply.code(202).send({ queued: true });
    },
  );

  // Vorschlag für Titel, Beschreibung, Tags und Kapitel aus dem Transkript —
  // nur ein Vorschlag: gespeichert wird erst über das normale PATCH.
  app.post(
    '/videos/:id/ai/suggest',
    { preHandler: app.requireAuth, ...rl(10) },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { assertVideoOwner } = await import('../services/videos.js');
      const { video } = await assertVideoOwner(id, req.user!);
      const { suggestVideoMetadata } = await import('../services/ai.js');
      return reply.send(await suggestVideoMetadata(video));
    },
  );

  // Spur hochladen/ersetzen (Inhaber/Bearbeiter). Body: WebVTT oder SRT als Text.
  app.put('/videos/:id/captions/:lang', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id, lang: rawLang } = req.params as { id: string; lang: string };
    const { assertVideoOwner } = await import('../services/videos.js');
    await assertVideoOwner(id, req.user!);
    const { normalizeCaptionLang, toVtt, upsertCaption } = await import('../services/captions.js');
    const lang = normalizeCaptionLang(rawLang);
    if (typeof req.body !== 'string' || req.body.length === 0) {
      throw new ApiError(400, 'INVALID_CAPTIONS', 'Untertitel als Text-Body senden.');
    }
    if (req.body.length > 2 * 1024 * 1024) {
      throw new ApiError(400, 'TOO_LARGE', 'Untertitel-Datei ist zu groß (max. 2 MB).');
    }
    const caption = await upsertCaption(id, lang, toVtt(req.body), false);
    return reply.send(caption);
  });

  // Automatische Transkription (Whisper auf dem Runner) einreihen
  app.post('/videos/:id/captions/auto', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { assertVideoOwner } = await import('../services/videos.js');
    const { video } = await assertVideoOwner(id, req.user!);
    const { normalizeCaptionLang } = await import('../services/captions.js');
    const body = z.object({ lang: z.string().min(2).max(12) }).parse(req.body ?? {});
    const lang = normalizeCaptionLang(body.lang);
    if (!video.originalPath) {
      throw new ApiError(409, 'NO_ORIGINAL', 'Für dieses Video liegt keine Originaldatei vor.');
    }
    const { createCaptionJob } = await import('../services/transcodeJobs.js');
    await createCaptionJob(id, lang);
    return reply.code(202).send({ queued: true });
  });

  app.delete('/videos/:id/captions/:lang', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id, lang: rawLang } = req.params as { id: string; lang: string };
    const { assertVideoOwner } = await import('../services/videos.js');
    await assertVideoOwner(id, req.user!);
    const { deleteCaption, normalizeCaptionLang } = await import('../services/captions.js');
    await deleteCaption(id, normalizeCaptionLang(rawLang));
    return reply.send({ ok: true });
  });

  // „Weitere Videos" für die Watch-Seite
  app.get('/videos/:id/related', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { filter, tag } = z
      .object({
        filter: z
          .enum(['alle', 'kanal', 'aehnlich', 'empfehlungen', 'neu', 'angesehen', 'tag'])
          .optional(),
        // Themen-Chip: Tag-Name (normalisiert, wie in video.tags geliefert)
        tag: z.string().min(1).max(64).optional(),
      })
      .parse(req.query);
    return reply.send({
      items: await listRelatedVideos(id, { filter, tag, userId: req.user?.id }),
    });
  });

  // Video-Download (Original-Datei) — Instanz- + Uploader-Schalter, der Inhaber darf immer.
  app.get('/videos/:id/download', async (req, reply) => {
    const { id } = req.params as { id: string };
    await getVideoForViewer(id, req.user); // Sichtbarkeit erzwingen (404 wenn nicht erlaubt)
    const video = await findVideoById(id);
    if (!video || !video.originalPath) {
      throw new ApiError(404, 'NOT_FOUND', 'Download für dieses Video nicht verfügbar.');
    }
    const { findChannelById } = await import('../services/channels.js');
    const channel = await findChannelById(video.channelId);
    if (!channel || !mayDownloadVideo(video, channel, req.user, await getSettings())) {
      throw new ApiError(403, 'DOWNLOAD_DISABLED', 'Downloads sind für dieses Video deaktiviert.');
    }
    const absPath = mediaFilePath(video.originalPath);
    const info = await stat(absPath).catch(() => null);
    if (!info || !info.isFile()) {
      throw new ApiError(404, 'NOT_FOUND', 'Datei nicht gefunden.');
    }
    const ext = (video.originalPath.split('.').pop() ?? 'mp4').toLowerCase();
    const mime =
      { mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime' }[
        ext
      ] ?? 'application/octet-stream';
    // Dateiname aus dem Titel: Umlaute via filename* erhalten, ASCII-Fallback für alte Clients
    const base =
      (video.title || 'video')
        .replace(/[\\/:*?"<>|]+/g, '')
        .trim()
        .slice(0, 80) || 'video';
    const fullName = `${base}.${ext}`;
    const asciiName = fullName.normalize('NFKD').replace(/[^\x20-\x7E]/g, '_');
    reply.header('Content-Length', info.size);
    reply.header('Content-Type', mime);
    reply.header(
      'Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fullName)}`,
    );
    return reply.send(createReadStream(absPath));
  });

  // Aufruf zählen (Client sendet nach ≥ 10 s Wiedergabe; dedupliziert pro Zuschauer)
  app.post('/videos/:id/view', async (req, reply) => {
    const { id } = req.params as { id: string };
    await getVideoForViewer(id, req.user); // erzwingt Sichtbarkeitsregeln
    const viewerKey = req.user?.id ?? `${req.ip}|${req.headers['user-agent'] ?? ''}`;
    const { registerView } = await import('../services/views.js');
    await registerView(app.redis ?? null, id, viewerKey);

    // Wiedergabeverlauf für eingeloggte Nutzer (jeder Aufruf aktualisiert watchedAt)
    if (req.user) {
      const { db } = await import('../db/index.js');
      const { watchHistory } = await import('../db/schema.js');
      await db
        .insert(watchHistory)
        .values({ userId: req.user.id, videoId: id, watchedAt: Date.now() })
        .onConflictDoUpdate({
          target: [watchHistory.userId, watchHistory.videoId],
          set: { watchedAt: Date.now() },
        });
      // Ein erreichter View-Ping ist ein echtes (wenn auch schwaches) Interesse.
      const { trackInterest } = await import('../services/interests.js');
      trackInterest(req.user.id, id, 'watch');
    }
    return reply.send({ ok: true });
  });

  // Rückmeldung des Shorts-Feeds: Verweildauer, abgespielte Zeit und Schleifen
  // je durchgewischtem Short. Das ist das Signal, das bisher komplett fehlte —
  // wer weiterwischt, bevor der View-Ping feuert, hinterließ vorher KEINE Spur
  // und bekam denselben Short sofort wieder. Gäste bekommen 200 ohne Wirkung.
  app.post('/feed/engagement', rl(120), async (req, reply) => {
    const body = feedEngagementSchema.parse(req.body);
    if (!req.user) return reply.send({ ok: true });
    const { recordEngagement } = await import('../services/feedMemory.js');
    await recordEngagement(
      req.user.id,
      body.events.map((e) => ({
        itemId: e.videoId,
        dwellMs: e.dwellMs,
        playedMs: e.playedMs,
        loops: e.loops,
        durationSeconds: e.durationSeconds ?? null,
        local: e.remote !== true,
      })),
    );
    return reply.send({ ok: true });
  });

  // Wiedergabe-Fortschritt speichern (sitzungsübergreifend). Nur Videos, keine
  // Shorts. Der Player sendet regelmäßig + bei Pause/Ende.
  app.post('/videos/:id/progress', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { position, duration } = z
      .object({
        position: z.number().nonnegative(),
        duration: z.number().positive().nullish(),
      })
      .parse(req.body);
    const video = await getVideoForViewer(id, req.user); // Sichtbarkeit + Existenz
    if (video.isShort) return reply.send({ ok: true }); // Shorts nicht tracken
    await saveWatchProgress(req.user!.id, id, position, duration ?? video.durationSeconds ?? null);
    return reply.send({ ok: true });
  });

  // Gespeicherten Fortschritt abrufen (Player setzt darauf fort)
  app.get('/videos/:id/progress', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const progress = await getWatchProgress(req.user!.id, id);
    return reply.send(progress ?? { position: 0, duration: null, completed: false });
  });

  // Video/Short melden (nur eingeloggte Nutzer)
  app.post('/videos/:id/report', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = createReportSchema.parse(req.body);
    const { createReport } = await import('../services/reports.js');
    await createReport(req.user!, id, body);
    return reply.code(201).send({ ok: true });
  });

  app.patch(
    '/videos/:id',
    { preHandler: app.requireAuth, config: { apiScopes: ['videos:write'] } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const patch = updateVideoSchema.parse(req.body);
      return reply.send(await updateVideo(req.user!, id, patch));
    },
  );

  // ── Nutzer-Kreis eines Videos (visibility='circle') — nur Berechtigte ────
  // Gleiche Rechte wie das Bearbeiten des Videos (assertVideoOwner: Inhaber,
  // Kanal-Bearbeiter, Collab-Bearbeiter, Admin).
  app.get('/videos/:id/audience-members', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await assertVideoOwner(id, req.user!);
    return reply.send(await listVideoAudienceMembers(id));
  });

  app.get(
    '/videos/:id/audience-members/search',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      await assertVideoOwner(id, req.user!);
      const { q } = z.object({ q: z.string().max(100).optional() }).parse(req.query);
      return reply.send(await searchUsersForAudience(q ?? '', 10));
    },
  );

  app.post('/videos/:id/audience-members', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await assertVideoOwner(id, req.user!);
    const { userId } = z.object({ userId: z.string().min(1) }).parse(req.body);
    await addVideoAudienceMember(id, userId);
    // Der Medien-Wächter cached pro Zuschauer 60 s — sonst bliebe der neue
    // Nutzer bis zu einer Minute ausgesperrt.
    invalidateMediaAccess(id);
    return reply.send(await listVideoAudienceMembers(id));
  });

  app.delete(
    '/videos/:id/audience-members/:userId',
    { preHandler: app.requireAuth },
    async (req, reply) => {
      const { id, userId } = req.params as { id: string; userId: string };
      await assertVideoOwner(id, req.user!);
      await removeVideoAudienceMember(id, userId);
      invalidateMediaAccess(id);
      return reply.send({ ok: true });
    },
  );

  // Verarbeitungsstand (Status + Runner-Fortschritt) fürs Studio-Polling
  app.get('/videos/:id/transcode-progress', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { getOwnVideoProcessing } = await import('../services/videos.js');
    return reply.send(await getOwnVideoProcessing(req.user!, id));
  });

  // Video zuschneiden (Runner schneidet Original + transkodiert neu)
  app.post('/videos/:id/trim', { preHandler: app.requireAuth, ...rl(10) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const range = trimVideoSchema.parse(req.body);
    const { startTrim } = await import('../services/videos.js');
    await startTrim(req.user!, id, range);
    return reply.code(202).send({ ok: true });
  });

  // Aus einem Bereich ein neues Short erstellen (9:16-Ausschnitt)
  app.post('/videos/:id/clip', { preHandler: app.requireAuth, ...rl(10) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const input = clipVideoSchema.parse(req.body);
    const { createShortClip, toPublicVideo } = await import('../services/videos.js');
    const clip = await createShortClip(req.user!, id, input);
    return reply.code(201).send(await toPublicVideo(clip));
  });

  app.delete('/videos/:id', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await deleteVideo(req.user!, id);
    return reply.send({ ok: true });
  });

  app.post('/videos/:id/thumbnail', { preHandler: app.requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!Buffer.isBuffer(req.body)) {
      throw new ApiError(400, 'INVALID_IMAGE', 'Bilddaten als image/* Body senden.');
    }
    const relPath = await setVideoThumbnail(req.user!, id, req.body);
    return reply.send({ url: await videoMediaUrl(relPath, id) });
  });
};

export default videoRoutes;
