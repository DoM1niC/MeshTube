// Mastodon-Profil-Import: liest über die öffentliche Mastodon-REST-API einen
// Account + dessen Video-Posts. Bewusst KEIN yt-dlp (unterstützt Mastodon nicht).
// Kompatibel auch mit Pleroma/Akkoma/GoToSocial (gleiche /api/v1-Endpunkte).

export interface MastodonAccount {
  host: string;
  id: string;
  username: string;
  displayName: string;
  /** Bio als Klartext */
  note: string;
  avatarUrl: string | null;
  headerUrl: string | null;
  statusesCount: number;
}

export interface MastodonVideo {
  url: string;
  title: string;
  description: string;
}

/** Profil-URL wie https://host/@user (auch /web/@user, /users/user) zerlegen. */
export function parseMastodonProfileUrl(input: string): { host: string; username: string } | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const m =
    u.pathname.match(/^\/(?:web\/)?@([^/@]+)\/?$/) || u.pathname.match(/^\/users\/([^/]+)\/?$/);
  if (!m) return null;
  const username = decodeURIComponent(m[1] ?? '');
  if (!username || username.length > 64) return null;
  return { host: u.host, username };
}

async function fetchJson(url: string, timeoutMs = 12_000): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Mastodon-Content (HTML) → Klartext: <p>/<br> als Zeilenumbruch, Tags weg, Entities dekodiert. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\/(p|div)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCodePoint(Number(code)))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Prüft eine Profil-URL und lädt die Account-Metadaten via Mastodon-Lookup-API.
 * Gibt null zurück, wenn es KEINE Mastodon-kompatible Instanz ist (z. B. YouTube,
 * das ebenfalls /@handle nutzt) — so wird nur echtes Mastodon abgezweigt.
 */
export async function resolveMastodonAccount(input: string): Promise<MastodonAccount | null> {
  const parsed = parseMastodonProfileUrl(input);
  if (!parsed) return null;
  try {
    const data = (await fetchJson(
      `https://${parsed.host}/api/v1/accounts/lookup?acct=${encodeURIComponent(parsed.username)}`,
    )) as Record<string, unknown>;
    if (!data || typeof data !== 'object' || typeof data.id !== 'string') return null;
    return {
      host: parsed.host,
      id: data.id,
      username: typeof data.username === 'string' ? data.username : parsed.username,
      displayName:
        (typeof data.display_name === 'string' && data.display_name.trim()) || parsed.username,
      note: typeof data.note === 'string' ? htmlToText(data.note).slice(0, 1000) : '',
      avatarUrl: typeof data.avatar_static === 'string' ? data.avatar_static : null,
      headerUrl:
        typeof data.header_static === 'string' && !/missing\.png$/.test(data.header_static)
          ? data.header_static
          : null,
      statusesCount: typeof data.statuses_count === 'number' ? data.statuses_count : 0,
    };
  } catch {
    return null;
  }
}

/** Ist die URL ein importierbares Mastodon-Profil? (leichtgewichtige Erkennung) */
export async function isMastodonProfileUrl(input: string): Promise<boolean> {
  return (await resolveMastodonAccount(input)) !== null;
}

function deriveTitleDescription(
  status: Record<string, unknown>,
  account: MastodonAccount,
): { title: string; description: string } {
  const text = htmlToText(typeof status.content === 'string' ? status.content : '');
  const description = text.slice(0, 5000);
  let title = (text.split('\n')[0] ?? '').trim();
  if (title.length > 120) title = `${title.slice(0, 119).trimEnd()}…`;
  if (!title) {
    const media = Array.isArray(status.media_attachments)
      ? (status.media_attachments as Record<string, unknown>[])
      : [];
    const alt = media
      .map((m) => (typeof m.description === 'string' ? m.description : ''))
      .find(Boolean);
    if (alt) {
      title = htmlToText(alt).slice(0, 120);
    } else {
      // Kein Post-Text → mit Datum, damit die Videos unterscheidbar sind
      const date = typeof status.created_at === 'string' ? status.created_at.slice(0, 10) : '';
      title = date ? `Video von @${account.username} (${date})` : `Video von @${account.username}`;
    }
  }
  return { title, description };
}

/**
 * Video-Posts eines Accounts (neueste zuerst), paginiert bis maxVideos.
 * Nur eigene Posts (keine Boosts/Reblogs), nur Video-/GIFV-Anhänge.
 */
export async function fetchMastodonVideos(
  account: MastodonAccount,
  maxVideos: number,
  opts: { includeReblogs?: boolean; since?: number } = {},
): Promise<MastodonVideo[]> {
  const out: MastodonVideo[] = [];
  const seen = new Set<string>();
  let maxId: string | undefined;
  // 0/negativ = unbegrenzt (die Seiten-Schleife begrenzt ohnehin auf ~1600).
  const cap = maxVideos > 0 ? maxVideos : Number.MAX_SAFE_INTEGER;
  let reachedSince = false;

  for (let page = 0; page < 40 && out.length < cap && !reachedSince; page++) {
    const params = new URLSearchParams({
      limit: '40',
      only_media: 'true',
      exclude_replies: 'true',
    });
    if (!opts.includeReblogs) params.set('exclude_reblogs', 'true');
    if (maxId) params.set('max_id', maxId);

    let statuses: Record<string, unknown>[];
    try {
      const data = await fetchJson(
        `https://${account.host}/api/v1/accounts/${account.id}/statuses?${params.toString()}`,
      );
      if (!Array.isArray(data) || data.length === 0) break;
      statuses = data as Record<string, unknown>[];
    } catch {
      break;
    }

    for (const status of statuses) {
      if (!opts.includeReblogs && status.reblog) continue;
      // Startdatum: Statuses kommen neueste-zuerst → beim ersten zu alten stoppen.
      if (opts.since != null) {
        const createdMs =
          typeof status.created_at === 'string' ? Date.parse(status.created_at) : NaN;
        if (!Number.isNaN(createdMs) && createdMs < opts.since) {
          reachedSince = true;
          break;
        }
      }
      const media = Array.isArray(status.media_attachments)
        ? (status.media_attachments as Record<string, unknown>[])
        : [];
      for (const m of media) {
        const type = m.type;
        const url = m.url;
        if ((type === 'video' || type === 'gifv') && typeof url === 'string' && !seen.has(url)) {
          seen.add(url);
          const { title, description } = deriveTitleDescription(status, account);
          out.push({ url, title, description });
          if (out.length >= cap) break;
        }
      }
      if (out.length >= cap) break;
    }

    const last = statuses[statuses.length - 1];
    const lastId = last && typeof last.id === 'string' ? last.id : undefined;
    if (!lastId || lastId === maxId) break;
    maxId = lastId;
  }

  return maxVideos > 0 ? out.slice(0, maxVideos) : out;
}
