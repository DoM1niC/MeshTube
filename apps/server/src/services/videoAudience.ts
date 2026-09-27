import { and, eq, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { filterEq } from '../lib/sqlFilter.js';
import { channelEditors, users, videoAudienceMembers, videos } from '../db/schema.js';
import { mediaUrl } from './media.js';
import type { AudienceMemberDto, Viewer } from './channelAccess.js';

// Zugriffskontrolle für die VIDEO-Sichtbarkeit (videos.visibility) — Pendant zu
// channelAccess.ts, nur eine Ebene tiefer. Die Kanal-Sichtbarkeit wird zusätzlich
// geprüft (canViewChannel); beide müssen erlauben.
//  public   → alle
//  unlisted → alle mit dem Direktlink
//  private  → nur Inhaber/Bearbeiter/Admin
//  circle   → zusätzlich Nutzer in video_audience_members

interface AudienceVideo {
  id: string;
  visibility: string;
}

interface AudienceChannel {
  id: string;
  userId: string;
}

async function isChannelEditor(channelId: string, userId: string): Promise<boolean> {
  const row = await db
    .select({ userId: channelEditors.userId })
    .from(channelEditors)
    .where(and(eq(channelEditors.channelId, channelId), eq(channelEditors.userId, userId)))
    .get();
  return row !== undefined;
}

export async function isVideoAudienceMember(videoId: string, userId: string): Promise<boolean> {
  const row = await db
    .select({ userId: videoAudienceMembers.userId })
    .from(videoAudienceMembers)
    .where(and(eq(videoAudienceMembers.videoId, videoId), eq(videoAudienceMembers.userId, userId)))
    .get();
  return row !== undefined;
}

/**
 * Erlaubt die Sichtbarkeit DES VIDEOS diesen Betrachter? Prüft NICHT den
 * Veröffentlichungszeitpunkt, den Status oder die Kanal-Sichtbarkeit — das
 * bleibt Sache der Aufrufer (getVideoForViewer bündelt alles).
 */
export async function canViewVideoByAudience(
  video: AudienceVideo,
  channel: AudienceChannel,
  viewer: Viewer,
): Promise<boolean> {
  if (video.visibility === 'public' || video.visibility === 'unlisted') return true;
  if (!viewer) return false;
  if (viewer.role === 'admin' || channel.userId === viewer.id) return true;
  if (await isChannelEditor(channel.id, viewer.id)) return true;
  if (video.visibility === 'circle') return isVideoAudienceMember(video.id, viewer.id);
  return false; // private ohne Inhaber/Bearbeiter/Admin
}

/**
 * SQL-Filter für Listen, die neben öffentlichen Videos auch freigegebene
 * Kreis-Videos zeigen sollen (Kanalseite). Feeds/Suche nutzen ihn bewusst NICHT
 * — dort bleibt es bei visibility='public', wie bei 'unlisted' auch.
 */
export function videoAudienceListSql(viewer: Viewer): SQL {
  // Nur Kanal-Listen nutzen das — Einstieg ist der Kanal, die Sichtbarkeit
  // deshalb als reiner Filter (sonst griff der Planer zum breiten Feed-Index
  // und las alle öffentlichen Videos, lib/sqlFilter.ts)
  if (!viewer) return filterEq(videos.visibility, 'public');
  return sql`(
    ${videos.visibility} = 'public'
    OR (${videos.visibility} = 'circle' AND EXISTS (
      SELECT 1 FROM video_audience_members vam
      WHERE vam.video_id = ${videos.id} AND vam.user_id = ${viewer.id}
    ))
  )`;
}

// --- Kreis-Mitglieder verwalten (nur über die owner-geschützten Routen) ---

export async function listVideoAudienceMembers(videoId: string): Promise<AudienceMemberDto[]> {
  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      avatarPath: users.avatarPath,
    })
    .from(videoAudienceMembers)
    .innerJoin(users, eq(videoAudienceMembers.userId, users.id))
    .where(eq(videoAudienceMembers.videoId, videoId))
    .orderBy(users.displayName)
    .all();
  return rows.map((r) => ({
    id: r.id,
    displayName: r.displayName,
    email: r.email,
    avatarUrl: mediaUrl(r.avatarPath),
  }));
}

export async function addVideoAudienceMember(videoId: string, userId: string): Promise<void> {
  await db
    .insert(videoAudienceMembers)
    .values({ videoId, userId, createdAt: Date.now() })
    .onConflictDoNothing();
}

export async function removeVideoAudienceMember(videoId: string, userId: string): Promise<void> {
  await db
    .delete(videoAudienceMembers)
    .where(and(eq(videoAudienceMembers.videoId, videoId), eq(videoAudienceMembers.userId, userId)));
}
