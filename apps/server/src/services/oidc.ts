import { eq } from 'drizzle-orm';
import * as oidcClient from 'openid-client';
import type { FastifyBaseLogger } from 'fastify';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';
import { env } from '../env.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { ApiError } from '../lib/errors.js';
import { storeAvatarFromUrl } from './avatar.js';
import { getSettings, onSettingsChanged } from './settings.js';
import { createOidcUser, findUserByOidcSubject, type DbUser } from './users.js';

let cached: { key: string; config: oidcClient.Configuration } | null = null;
onSettingsChanged(() => {
  cached = null;
});

export async function getOidcConfig(): Promise<oidcClient.Configuration> {
  const settings = await getSettings();
  if (!settings.authOidcEnabled) {
    throw new ApiError(403, 'AUTH_METHOD_DISABLED', 'Die OIDC-Anmeldung ist deaktiviert.');
  }
  const key = [settings.oidcIssuerUrl, settings.oidcClientId, settings.oidcClientSecret].join('|');
  if (cached?.key === key) return cached.config;

  // http-Issuer nur für lokale Entwicklung (z. B. Keycloak) — explizit erlauben
  const options = settings.oidcIssuerUrl.startsWith('http://')
    ? { execute: [oidcClient.allowInsecureRequests] }
    : undefined;
  const config = await oidcClient.discovery(
    new URL(settings.oidcIssuerUrl),
    settings.oidcClientId,
    settings.oidcClientSecret || undefined,
    undefined,
    options,
  );
  cached = { key, config };
  return config;
}

export async function getOidcScopes(config: oidcClient.Configuration): Promise<string[]> {
  const scopes = ['openid', 'profile', 'email'];
  const supported = config.serverMetadata().scopes_supported;
  // offline_access → Refresh-Token für den periodischen Profil-Sync
  if (supported?.includes('offline_access')) scopes.push('offline_access');
  return scopes;
}

export function redirectUri(): string {
  return new URL('/api/v1/auth/oidc/callback', env.PUBLIC_BASE_URL).href;
}

interface OidcProfile {
  sub: string;
  email?: string;
  displayName?: string;
  preferredUsername?: string;
  picture?: string;
}

function extractProfile(
  claims: oidcClient.IDToken | undefined,
  userinfo: oidcClient.UserInfoResponse,
): OidcProfile {
  const preferredUsername =
    (userinfo.preferred_username as string | undefined) ??
    (claims?.preferred_username as string | undefined);
  return {
    sub: userinfo.sub,
    email: userinfo.email ?? (claims?.email as string | undefined),
    displayName:
      userinfo.name ??
      preferredUsername ??
      (claims?.name as string | undefined),
    preferredUsername,
    picture: userinfo.picture ?? (claims?.picture as string | undefined),
  };
}

async function applyProfileSync(
  user: DbUser,
  profile: OidcProfile,
  refreshToken: string | undefined,
): Promise<void> {
  const patch: Partial<typeof users.$inferInsert> = {
    oidcLastSyncAt: Date.now(),
  };
  if (profile.displayName && profile.displayName !== user.displayName) {
    patch.displayName = profile.displayName;
  }
  if (refreshToken) {
    patch.oidcRefreshTokenEnc = encryptSecret(refreshToken);
  }
  if (profile.picture) {
    // bisherigen Avatar mitgeben → wird nach erfolgreichem Schreiben aufgeräumt
    const avatarPath = await storeAvatarFromUrl(user.id, profile.picture, user.avatarPath);
    if (avatarPath) patch.avatarPath = avatarPath;
  }
  await db.update(users).set(patch).where(eq(users.id, user.id));
}

// Behandelt den OIDC-Callback: bestehenden Nutzer einloggen oder neuen anlegen.
export async function loginOrCreateOidcUser(
  claims: oidcClient.IDToken | undefined,
  userinfo: oidcClient.UserInfoResponse,
  refreshToken: string | undefined,
): Promise<DbUser> {
  const profile = extractProfile(claims, userinfo);

  let user = await findUserByOidcSubject(profile.sub);
  if (user?.bannedAt) {
    throw new ApiError(403, 'BANNED', 'Dieses Konto ist gesperrt.');
  }
  if (!user) {
    if (!profile.email) {
      throw new ApiError(400, 'OIDC_NO_EMAIL', 'Der OIDC-Provider hat keine E-Mail geliefert.');
    }
    user = await createOidcUser({
      subject: profile.sub,
      email: profile.email,
      displayName: profile.displayName ?? profile.email.split('@')[0]!,
      preferredUsername: profile.preferredUsername,
    });
  }

  await applyProfileSync(user, profile, refreshToken);
  return (await findUserByOidcSubject(profile.sub))!;
}

// Periodischer Sync (BullMQ-Job): aktualisiert displayName + Avatar aller
// OIDC-Nutzer, für die ein Refresh-Token vorliegt.
export async function syncAllOidcUsers(log: FastifyBaseLogger): Promise<void> {
  const settings = await getSettings();
  if (!settings.authOidcEnabled) return;

  let config: oidcClient.Configuration;
  try {
    config = await getOidcConfig();
  } catch (err) {
    log.warn({ err }, 'OIDC-Sync: Discovery fehlgeschlagen');
    return;
  }

  const oidcUsers = await db.select().from(users).where(eq(users.authProvider, 'oidc')).all();
  let synced = 0;
  for (const user of oidcUsers) {
    if (!user.oidcRefreshTokenEnc || !user.oidcSubject) continue;
    try {
      const tokens = await oidcClient.refreshTokenGrant(
        config,
        decryptSecret(user.oidcRefreshTokenEnc),
      );
      const userinfo = await oidcClient.fetchUserInfo(
        config,
        tokens.access_token,
        user.oidcSubject,
      );
      await applyProfileSync(user, extractProfile(tokens.claims(), userinfo), tokens.refresh_token);
      synced++;
    } catch (err) {
      log.warn({ err, userId: user.id }, 'OIDC-Sync für Nutzer fehlgeschlagen');
    }
  }
  log.info({ synced, total: oidcUsers.length }, 'OIDC-Profil-Sync abgeschlossen');
}
