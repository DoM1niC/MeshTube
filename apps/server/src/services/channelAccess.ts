import { and, eq, like, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { channelAudienceMembers, channelEditors, channels, users } from '../db/schema.js';
import { mediaUrl } from './media.js';

// Zentrale Zugriffskontrolle für die Kanal-Sichtbarkeit (channels.audience).
// EIN Ort für die Regel, damit keine Query durchrutscht.
//  public     → alle
//  registered → nur eingeloggte Nutzer
//  private    → nur Inhaber/Bearbeiter/Admin
//  circle     → zusätzlich Nutzer in channel_audience_members
export type ChannelAudience = 'public' | 'registered' | 'private' | 'circle';

// Nur id + role werden gebraucht (DbUser erfüllt das). null = Gast.
export type Viewer = { id: string; role: string } | null;

interface AudienceChannel {
  id: string;
  userId: string;
  audience: string;
}

// Darf `user` (ggf. Gast=null) diesen Kanal + seine Inhalte sehen?
export async function canViewChannel(channel: AudienceChannel, user: Viewer): Promise<boolean> {
  if (channel.audience === 'public') return true;
  if (!user) return false; // alles außer public braucht Login
  if (user.role === 'admin' || channel.userId === user.id) return true;
  if (channel.audience === 'registered') return true;
  // Bearbeiter dürfen den Kanal immer sehen
  const editor = await db
    .select({ userId: channelEditors.userId })
    .from(channelEditors)
    .where(and(eq(channelEditors.channelId, channel.id), eq(channelEditors.userId, user.id)))
    .get();
  if (editor) return true;
  if (channel.audience === 'circle') {
    const member = await db
      .select({ userId: channelAudienceMembers.userId })
      .from(channelAudienceMembers)
      .where(
        and(
          eq(channelAudienceMembers.channelId, channel.id),
          eq(channelAudienceMembers.userId, user.id),
        ),
      )
      .get();
    return member !== undefined;
  }
  return false; // private ohne Owner/Editor/Admin
}

// SQL-Filter für Listen-Queries, die `channels` joinen (Feed, Suche, Kategorien,
// Tags …): nur Zeilen, deren Kanal für `user` sichtbar ist. Admin sieht alles.
export function channelViewableSql(user: Viewer): SQL {
  if (user?.role === 'admin') return sql`1 = 1`;
  if (!user) return sql`${channels.audience} = 'public'`;
  return sql`(
    ${channels.audience} = 'public'
    OR ${channels.audience} = 'registered'
    OR ${channels.userId} = ${user.id}
    OR EXISTS (SELECT 1 FROM channel_editors ce WHERE ce.channel_id = ${channels.id} AND ce.user_id = ${user.id})
    OR (${channels.audience} = 'circle' AND EXISTS (SELECT 1 FROM channel_audience_members cam WHERE cam.channel_id = ${channels.id} AND cam.user_id = ${user.id}))
  )`;
}

// --- Kreis-Mitglieder verwalten (nur Inhaber/Admin über die Route) ---

export interface AudienceMemberDto {
  id: string;
  displayName: string;
  email: string;
  avatarUrl: string | null;
}

export async function listAudienceMembers(channelId: string): Promise<AudienceMemberDto[]> {
  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      avatarPath: users.avatarPath,
    })
    .from(channelAudienceMembers)
    .innerJoin(users, eq(channelAudienceMembers.userId, users.id))
    .where(eq(channelAudienceMembers.channelId, channelId))
    .orderBy(users.displayName)
    .all();
  return rows.map((r) => ({
    id: r.id,
    displayName: r.displayName,
    email: r.email,
    avatarUrl: mediaUrl(r.avatarPath),
  }));
}

// Registrierte Nutzer für den Kreis-Picker suchen (Name/E-Mail). Nur über die
// owner/admin-geschützte Route erreichbar.
export async function searchUsersForAudience(
  query: string,
  limit = 10,
): Promise<AudienceMemberDto[]> {
  const q = query.trim();
  if (!q) return [];
  const pattern = `%${q.replace(/[%_]/g, '')}%`;
  const rows = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      avatarPath: users.avatarPath,
    })
    .from(users)
    .where(or(like(users.displayName, pattern), like(users.email, pattern)))
    .orderBy(users.displayName)
    .limit(Math.min(Math.max(limit, 1), 20))
    .all();
  return rows.map((r) => ({
    id: r.id,
    displayName: r.displayName,
    email: r.email,
    avatarUrl: mediaUrl(r.avatarPath),
  }));
}

// Der Medien-Wächter cached seine Entscheidung 60 s pro (Zuschauer, Video).
// Ohne dieses Verwerfen sähe ein gerade entferntes Kreis-Mitglied noch bis zu
// eine Minute weiter zu — bei HLS reicht das für dutzende Segmente. Bewusst
// hier im Service statt in den Routen, damit es kein Aufrufer vergessen kann.
async function dropMediaAccessCache(): Promise<void> {
  const { invalidateMediaAccess } = await import('./mediaAccess.js');
  invalidateMediaAccess();
}

export async function addAudienceMember(channelId: string, userId: string): Promise<void> {
  await db
    .insert(channelAudienceMembers)
    .values({ channelId, userId, createdAt: Date.now() })
    .onConflictDoNothing();
  await dropMediaAccessCache();
}

export async function removeAudienceMember(channelId: string, userId: string): Promise<void> {
  await db
    .delete(channelAudienceMembers)
    .where(
      and(
        eq(channelAudienceMembers.channelId, channelId),
        eq(channelAudienceMembers.userId, userId),
      ),
    );
  await dropMediaAccessCache();
  // Ein laufender Livestream des Kanals erreicht der Cache nicht — die
  // Wiedergabe-Sessions dort werden einzeln nachgeprüft.
  const { scheduleLiveRevocation } = await import('./liveRevocation.js');
  scheduleLiveRevocation(channelId);
}
