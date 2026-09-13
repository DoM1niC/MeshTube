import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { liveThumbnailPath } from '../lib/liveThumbnail.js';
import { baseUrl } from '../services/activitypub.js';
import { runWithoutViewer } from '../lib/requestContext.js';
import { isLiveEmbeddable } from '../services/liveAccess.js';
import { findStreamWithChannel } from '../services/liveStreams.js';
import { mediaUrl } from '../services/media.js';
import { getSettings } from '../services/settings.js';
import { getVideoForViewer } from '../services/videos.js';

// oEmbed-Provider (https://oembed.com): Konsumenten wie Mastodon, WordPress oder
// Discourse holen sich hierüber das <iframe> zum Einbetten eines Videos oder
// Livestreams. Öffentlich; getVideoForViewer(…, null) erzwingt sichtbar
// (public/unlisted) + ready.
const querySchema = z.object({
  url: z.url(),
  format: z.enum(['json', 'xml']).default('json'),
  maxwidth: z.coerce.number().int().positive().max(3840).optional(),
  maxheight: z.coerce.number().int().positive().max(2160).optional(),
});

const oembedRoutes: FastifyPluginAsync = async (app) => {
  app.get('/oembed', async (req, reply) => {
    const q = querySchema.parse(req.query);
    if (q.format !== 'json') {
      throw new ApiError(501, 'NOT_IMPLEMENTED', 'Nur format=json wird unterstützt.');
    }
    const base = baseUrl();
    let path: string;
    try {
      path = new URL(q.url).pathname;
    } catch {
      throw new ApiError(400, 'INVALID_URL', 'Ungültige url.');
    }
    // Livestream-Seite /live/@handle → Live-Embed. Eigener Zweig, weil ein
    // Stream kein Video ist: andere Freigaberegel, kein festes Vorschaubild.
    const liveMatch = path.match(/^\/live\/@?([^/]+)\/?$/);
    if (liveMatch) {
      const settings = await getSettings();
      if (!settings.livestreamingEnabled) {
        throw new ApiError(404, 'NOT_FOUND', 'Livestreaming ist deaktiviert.');
      }
      const found = await findStreamWithChannel(liveMatch[1]!);
      // Gleiche Regel wie die Embed-Seite (`embeddable`): nur offene Streams
      // öffentlicher, nicht gesperrter Kanäle.
      if (!found || !isLiveEmbeddable(found.stream, found.channel)) {
        throw new ApiError(404, 'NOT_FOUND', 'Livestream ist nicht einbettbar.');
      }
      const { stream, channel } = found;
      let width = Math.min(q.maxwidth ?? 640, 1920);
      let height = Math.round((width * 9) / 16);
      if (q.maxheight && height > q.maxheight) {
        height = q.maxheight;
        width = Math.round((height * 16) / 9);
      }
      const absolute = (url: string | null) =>
        url ? (url.startsWith('http') ? url : base + url) : undefined;
      // Das Standbild gibt es nur, solange gesendet wird — offline bleibt der
      // Kanal-Avatar (quadratisch, deshalb OHNE 16:9-Maße).
      const thumb =
        (stream.status === 'live'
          ? absolute(mediaUrl(liveThumbnailPath(channel.id)))
          : undefined) ?? absolute(mediaUrl(channel.avatarPath));
      const embed = `${base}/embed/live/@${channel.handle}`;
      return (
        reply
          // Kurz cachen: Titel und Standbild wechseln mit dem Sendestatus
          .header('cache-control', 'public, max-age=60')
          .send({
            version: '1.0',
            type: 'video',
            provider_name: settings.instanceName,
            provider_url: base,
            title: stream.title || channel.name,
            author_name: channel.name,
            author_url: `${base}/channel/@${channel.handle}`,
            html: `<iframe src="${embed}" width="${width}" height="${height}" frameborder="0" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`,
            width,
            height,
            thumbnail_url: thumb,
          })
      );
    }

    // Shorts liegen unter /shorts/<id> und sind dasselbe Video wie unter /watch/
    // — ein Konsument, der die Discovery der Shorts-Seite folgt, landet hier.
    const match = path.match(/^\/(?:watch|shorts)\/([^/]+)$/);
    if (!match) throw new ApiError(404, 'NOT_FOUND', 'Keine einbettbare MeshTube-URL.');

    const video = await runWithoutViewer(() => getVideoForViewer(match[1]!, null));
    // Einbetten nur für wirklich öffentliche Inhalte — gleiche Regel wie die
    // Embed-Seite. getVideoForViewer(…, null) lässt sonst auch „nicht gelistet"
    // durch; dann käme ein iframe zurück, das nur „nicht verfügbar" anzeigt.
    if (
      video.status !== 'ready' ||
      !video.hlsUrl ||
      video.visibility !== 'public' ||
      video.channel.audience !== 'public'
    ) {
      throw new ApiError(404, 'NOT_FOUND', 'Video ist nicht einbettbar.');
    }

    // Seitenverhältnis nach Video-Art: Shorts sind hochkant (9:16). Mit den
    // 16:9-Maßen quetscht Mastodon ein Hochformat-Video in eine breite Karte —
    // sichtbar bleibt dann nur ein briefmarkengroßer Streifen in der Mitte.
    const ratio = video.isShort ? 9 / 16 : 16 / 9;
    let width = Math.min(q.maxwidth ?? (video.isShort ? 405 : 640), 1920);
    let height = Math.round(width / ratio);
    if (q.maxheight && height > q.maxheight) {
      height = q.maxheight;
      width = Math.round(height * ratio);
    }

    const embed = `${base}/embed/${video.id}`;
    const thumb = video.thumbnailUrl
      ? video.thumbnailUrl.startsWith('http')
        ? video.thumbnailUrl
        : base + video.thumbnailUrl
      : undefined;

    return reply.header('cache-control', 'public, max-age=600').send({
      version: '1.0',
      type: 'video',
      // Instanzname aus den Admin-Einstellungen (so heißt der Anbieter auch
      // in der Vorschau bei Mastodon, WordPress & Co.)
      provider_name: (await getSettings()).instanceName,
      provider_url: base,
      title: video.title,
      author_name: video.channel.name,
      author_url: `${base}/channel/@${video.channel.handle}`,
      html: `<iframe src="${embed}" width="${width}" height="${height}" frameborder="0" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`,
      width,
      height,
      thumbnail_url: thumb,
      // Thumbnails von Shorts sind hochkant (720×1280, siehe Runner-Pipeline) —
      // mit 1280×720 baut die Gegenstelle eine breite Karte und zeigt darin ein
      // briefmarkengroßes Bild.
      thumbnail_width: thumb ? (video.isShort ? 720 : 1280) : undefined,
      thumbnail_height: thumb ? (video.isShort ? 1280 : 720) : undefined,
    });
  });
};

export default oembedRoutes;
