import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { ApiError } from '../lib/errors.js';
import { baseUrl } from '../services/activitypub.js';
import { runWithoutViewer } from '../lib/requestContext.js';
import { getSettings } from '../services/settings.js';
import { getVideoForViewer } from '../services/videos.js';

// oEmbed-Provider (https://oembed.com): Konsumenten wie Mastodon, WordPress oder
// Discourse holen sich hierüber das <iframe> zum Einbetten eines Videos. Öffentlich;
// getVideoForViewer(…, null) erzwingt sichtbar (public/unlisted) + ready.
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
    const match = path.match(/^\/watch\/([^/]+)$/);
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

    // 16:9, maxwidth/maxheight respektieren
    let width = Math.min(q.maxwidth ?? 640, 1920);
    let height = Math.round((width * 9) / 16);
    if (q.maxheight && height > q.maxheight) {
      height = q.maxheight;
      width = Math.round((height * 16) / 9);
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
      thumbnail_width: thumb ? 1280 : undefined,
      thumbnail_height: thumb ? 720 : undefined,
    });
  });
};

export default oembedRoutes;
