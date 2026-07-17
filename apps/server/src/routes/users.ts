import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { ApiError } from '../lib/errors.js';
import { deleteMediaFile, mediaUrl, processImage, saveMediaFile } from '../services/media.js';

const userRoutes: FastifyPluginAsync = async (app) => {
  // Eigenes Avatar hochladen (zugeschnitten im Browser, Server re-encodiert)
  app.post('/users/me/avatar', { preHandler: app.requireAuth }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) {
      throw new ApiError(400, 'INVALID_IMAGE', 'Bilddaten als image/* Body senden.');
    }
    const user = req.user!;
    const processed = await processImage(req.body, { width: 256, height: 256 });
    const relPath = await saveMediaFile('avatars', `${user.id}-${Date.now()}.webp`, processed);
    await deleteMediaFile(user.avatarPath);
    await db.update(users).set({ avatarPath: relPath }).where(eq(users.id, user.id));
    return reply.send({ url: mediaUrl(relPath) });
  });
};

export default userRoutes;
