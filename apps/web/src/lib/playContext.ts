// Abspielen aus einer Liste heraus: Playlist (auch „Später ansehen"), Tag-Seite
// oder Suchergebnis. Doku: docs/listen-wiedergabe.md
//
// Wer in einer Liste ein Video antippt, will die LISTE sehen — in ihrer
// Reihenfolge. Ohne diesen Kontext ging es nach dem ersten Video mit dem
// nächsten Kanal-Video und den Empfehlungen weiter, im Shorts-Feed mit dem
// personalisierten Zufallsfeed. Die Liste reist deshalb als URL-Parameter mit:
//
//   ?list=<playlistId>   Playlist (`watch-later` = „Später ansehen")
//   ?tag=<name>          Tag-Seite
//   ?search=<query>      Suche — der Query-String der Suchseite (q, type, Filter)
//
// Die Zielseite lädt die Liste selbst (Neuladen und geteilte Links behalten
// sie) und nimmt den Parameter bei „Weiter"/„Zurück" mit. Normale Videos laufen
// auf der Watch-/Remote-Seite, Shorts im Swipe-Feed — jede Seite spielt nur die
// Einträge ihrer Art (`PlayKind`).
//
// Kein Server-Zustand: Die Listen kommen über die Endpunkte, die auch die
// Listen-Seiten benutzen — mit den Rechten des Betrachters. Zwischengespeichert
// wird NUR im Browser: Auf dem Server (SSR) teilen sich alle Anfragen ein Modul,
// ein Cache dort gäbe die private Playlist des einen an den nächsten weiter.
import { browser } from '$app/env';
import { page } from '$app/state';
import type { PublicVideo } from '@meshtube/shared';
import { apiFetch } from '#lib/api.ts';
import { t } from '#lib/i18n/index.svelte.ts';
import type { PlaylistEntry, PublicPlaylist } from '#lib/playlists.ts';
import { remoteVideoToItem, type RemoteVideo } from '#lib/subscriptions.ts';

export type PlayContext =
  | { kind: 'playlist'; id: string }
  | { kind: 'tag'; name: string }
  | { kind: 'search'; query: string };

/** Welche Einträge eine Seite spielt: normale Videos (Watch/Remote) oder Shorts. */
export type PlayKind = 'video' | 'short';

/** Die „Später ansehen"-Liste hat keine eigene Playlist-Seite, aber einen eigenen Endpunkt. */
export const WATCH_LATER_LIST = 'watch-later';

const CONTEXT_PARAMS = ['list', 'tag', 'search'] as const;

/** Kontext aus der Adresse lesen (null = keiner). */
export function readPlayContext(params: URLSearchParams): PlayContext | null {
  const list = params.get('list')?.trim();
  if (list) return { kind: 'playlist', id: list };
  const tag = params.get('tag')?.trim();
  if (tag) return { kind: 'tag', name: tag };
  const search = params.get('search')?.trim();
  if (search && new URLSearchParams(search).get('q')?.trim()) {
    return { kind: 'search', query: search };
  }
  return null;
}

function contextParam(ctx: PlayContext): [key: string, value: string] {
  switch (ctx.kind) {
    case 'playlist':
      return ['list', ctx.id];
    case 'tag':
      return ['tag', ctx.name];
    case 'search':
      return ['search', ctx.query];
  }
}

/** Pfad (mit oder ohne Query) um den Kontext ergänzen. */
export function withPlayContext(path: string, ctx: PlayContext | null | undefined): string {
  if (!ctx) return path;
  const [key, value] = contextParam(ctx);
  return `${path}${path.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(value)}`;
}

/**
 * Kontext einer Suche — mit GENAU den Parametern, mit denen die Suchseite
 * gesucht hat (Reihenfolge wie im Loader), damit die Liste dieselbe ist.
 */
export function searchPlayContext(search: {
  q: string;
  type?: string;
  duration?: string;
  date?: string;
  category?: string;
  sort?: string;
}): PlayContext | null {
  if (!search.q) return null;
  const params = new URLSearchParams({ q: search.q });
  for (const key of ['type', 'duration', 'date', 'category', 'sort'] as const) {
    const value = search[key];
    if (value) params.set(key, value);
  }
  return { kind: 'search', query: params.toString() };
}

/** Kontext als Query-String („list=<id>") — so reist er z. B. zum Fernseher. */
export function playContextQuery(ctx: PlayContext | null | undefined): string | null {
  if (!ctx) return null;
  const [key, value] = contextParam(ctx);
  return `${key}=${encodeURIComponent(value)}`;
}

/** Kontext-Parameter aus einer Adresse entfernen („Liste verlassen"). */
export function stripPlayContext(url: URL): void {
  for (const key of CONTEXT_PARAMS) url.searchParams.delete(key);
}

/** Wohin ein Eintrag führt: Shorts in den Swipe-Feed, föderierte nach /remote, sonst /watch. */
export function playItemPath(video: Pick<PublicVideo, 'id' | 'isShort' | 'remote'>): string {
  if (video.isShort) return `/shorts/${video.id}`;
  return video.remote ? `/remote/${video.id}` : `/watch/${video.id}`;
}

export function playItemHref(
  video: Pick<PublicVideo, 'id' | 'isShort' | 'remote'>,
  ctx: PlayContext | null | undefined,
): string {
  return withPlayContext(playItemPath(video), ctx);
}

/** Zurück zur Liste selbst (Playlist-, Tag- bzw. Suchseite). */
export function playContextPageHref(ctx: PlayContext): string {
  switch (ctx.kind) {
    case 'playlist':
      return ctx.id === WATCH_LATER_LIST ? '/watch-later' : `/playlist/${ctx.id}`;
    case 'tag':
      return `/tag/${encodeURIComponent(ctx.name)}`;
    case 'search':
      return `/search?${ctx.query}`;
  }
}

/**
 * Eintrag der Video-Liste (Watch-/Remote-Seite): nur, was Panel und „Weiter"
 * brauchen. Die Liste reist im Server-Bild (SSR) als JSON mit — volle
 * PublicVideos samt Beschreibung wären bei einer großen Tag-Liste Hunderte kB.
 */
export interface PlayItem {
  id: string;
  title: string;
  thumbnailUrl: string | null;
  durationSeconds: number | null;
  isShort: boolean;
  remote: boolean;
  channelName: string;
}

/** Die Video-Liste einer Watch-/Remote-Seite — nur normale Videos, in Listenreihenfolge. */
export interface PlayList {
  ctx: PlayContext;
  /** Titel der Playlist (Tag/Suche/„Später ansehen" setzt playListTitle) */
  name: string | null;
  /** Inhaber der Playlist */
  owner: string | null;
  items: PlayItem[];
  /** Cursor der nächsten Seite beim Server — nur Tag-Listen; null = vollständig */
  more: number | null;
  /** Erster Short der Liste — die laufen im Swipe-Feed, nicht auf der Watch-Seite */
  other: PlayItem | null;
  /** Wie viele Shorts (null = unbekannt, Tag-Listen laden sie nicht vollständig) */
  otherCount: number | null;
}

/** Anzeigename der Liste (zur Anzeige berechnet → folgt der Sprache). */
export function playListTitle(list: Pick<PlayList, 'ctx' | 'name'>): string {
  const ctx = list.ctx;
  switch (ctx.kind) {
    case 'playlist':
      return ctx.id === WATCH_LATER_LIST ? t('nav.watchLater') : (list.name ?? '');
    case 'tag':
      return `#${ctx.name}`;
    case 'search':
      return t('playList.searchTitle', { q: new URLSearchParams(ctx.query).get('q') ?? '' });
  }
}

// ── Laden ───────────────────────────────────────────────────────────────

/** Tag-Listen kommen seitenweise; so viele Einträge holt eine Liste höchstens. */
const TAG_PAGE_SIZE = 50;
const TAG_MAX_ITEMS = 400;
/** Im Browser so lange wiederverwenden — sonst lüde jedes Video der Liste sie neu. */
const CACHE_TTL_MS = 5 * 60_000;

const cache = new Map<string, { at: number; list: PlayList }>();
// Wem der Zwischenspeicher gehört: Die Listen kamen mit den Rechten EINES
// Kontos („Später ansehen", private Playlists). Nach Ab- oder Ummelden ohne
// Neuladen bekäme der Nächste sie sonst bis zu fünf Minuten lang zu sehen.
let cacheOwner: string | null = null;

/** Zwischenspeicher des angemeldeten Kontos — nur im Browser aufrufen. */
function userCache(): typeof cache {
  const data = page.data as { user?: { id: string } | null };
  // Ohne `user` sind die Layout-Daten noch nicht da (erster Load vor dem Start
  // der App) — dann nichts verwerfen
  if ('user' in data) {
    const owner = data.user?.id ?? null;
    if (owner !== cacheOwner) cache.clear();
    cacheOwner = owner;
  }
  return cache;
}

function cacheKey(ctx: PlayContext): string {
  return contextParam(ctx).join('=');
}

function toPlayItem(video: PublicVideo): PlayItem {
  return {
    id: video.id,
    title: video.title,
    thumbnailUrl: video.thumbnailUrl,
    durationSeconds: video.durationSeconds,
    isShort: video.isShort,
    remote: video.remote === true,
    channelName: video.channel.name,
  };
}

function playable(video: PublicVideo): boolean {
  return video.status === 'ready' && !!video.hlsUrl;
}

/** Neue Einträge anhängen — jede ID nur einmal (Seitengrenzen können überlappen). */
function appendNew<T extends { id: string }>(list: T[], page: T[]): T[] {
  const known = new Set(list.map((v) => v.id));
  return [...list, ...page.filter((v) => !known.has(v.id))];
}

async function getJson<T>(path: string, fetchFn: typeof fetch): Promise<T | null> {
  try {
    const res = await apiFetch(path, undefined, fetchFn);
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** Was eine Quelle liefert: die Einträge EINER Art (voll), dazu Titel und die andere Art. */
interface Source {
  name: string | null;
  owner: string | null;
  items: PublicVideo[];
  more: number | null;
  other: PublicVideo | null;
  otherCount: number | null;
}

function splitByKind(all: PublicVideo[], kind: PlayKind) {
  const wanted = all.filter((v) => v.isShort === (kind === 'short'));
  const others = all.filter((v) => v.isShort !== (kind === 'short'));
  return { items: wanted, other: others[0] ?? null, otherCount: others.length };
}

function entryToVideo(entry: PlaylistEntry): PublicVideo | null {
  const video = entry.kind === 'remote' ? remoteVideoToItem(entry.video) : entry.video;
  return playable(video) ? video : null;
}

async function fetchPlaylist(
  ctx: Extract<PlayContext, { kind: 'playlist' }>,
  kind: PlayKind,
  fetchFn: typeof fetch,
): Promise<Source | null> {
  const watchLater = ctx.id === WATCH_LATER_LIST;
  const body = await getJson<{ playlist?: PublicPlaylist; items: PlaylistEntry[] }>(
    watchLater
      ? '/api/v1/playlists/watch-later'
      : `/api/v1/playlists/${encodeURIComponent(ctx.id)}`,
    fetchFn,
  );
  if (!body) return null;
  const all = body.items.map(entryToVideo).filter((v): v is PublicVideo => v !== null);
  return {
    name: body.playlist?.title ?? null,
    owner: body.playlist?.owner.displayName ?? null,
    more: null,
    ...splitByKind(all, kind),
  };
}

type TagPage = { items: PublicVideo[]; nextCursor: number | null };

async function fetchTagPage(
  name: string,
  kind: PlayKind,
  cursor: number | null,
  fetchFn: typeof fetch,
  limit = TAG_PAGE_SIZE,
): Promise<{ items: PublicVideo[]; more: number | null } | null> {
  const page = await getJson<TagPage>(
    `/api/v1/tags/${encodeURIComponent(name)}/videos?type=${kind}&limit=${limit}` +
      (cursor ? `&cursor=${cursor}` : ''),
    fetchFn,
  );
  if (!page) return null;
  // Eine leere Seite beendet die Liste — sonst hinge ein Aufrufer in einer
  // Schleife aus immer derselben leeren Antwort
  return {
    items: page.items.filter(playable),
    more: page.items.length > 0 ? page.nextCursor : null,
  };
}

async function fetchTag(
  ctx: Extract<PlayContext, { kind: 'tag' }>,
  kind: PlayKind,
  fetchFn: typeof fetch,
): Promise<Source | null> {
  // Für die Watch-Seite zusätzlich: Gibt es Shorts zu diesem Tag? (Sprung in
  // den Swipe-Feed; die Anzahl bleibt offen — ein Eintrag genügt)
  const [page, otherPage] = await Promise.all([
    fetchTagPage(ctx.name, kind, null, fetchFn),
    kind === 'video' ? fetchTagPage(ctx.name, 'short', null, fetchFn, 1) : Promise.resolve(null),
  ]);
  if (!page) return null;
  return {
    name: null,
    owner: null,
    items: page.items,
    more: page.more,
    other: otherPage?.items[0] ?? null,
    otherCount: null,
  };
}

async function fetchSearch(
  ctx: Extract<PlayContext, { kind: 'search' }>,
  kind: PlayKind,
  fetchFn: typeof fetch,
): Promise<Source | null> {
  // Dieselbe Anfrage wie die Suchseite — die Liste ist genau das, was dort stand
  const body = await getJson<{ items?: PublicVideo[]; remoteItems?: RemoteVideo[] }>(
    `/api/v1/search?${ctx.query}`,
    fetchFn,
  );
  if (!body) return null;
  // Reihenfolge der Seite: erst die lokalen Treffer, darunter die föderierten
  const all = [...(body.items ?? []), ...(body.remoteItems ?? []).map(remoteVideoToItem)].filter(
    playable,
  );
  return { name: null, owner: null, more: null, ...splitByKind(all, kind) };
}

function fetchSource(ctx: PlayContext, kind: PlayKind, fetchFn: typeof fetch) {
  switch (ctx.kind) {
    case 'playlist':
      return fetchPlaylist(ctx, kind, fetchFn);
    case 'tag':
      return fetchTag(ctx, kind, fetchFn);
    case 'search':
      return fetchSearch(ctx, kind, fetchFn);
  }
}

/**
 * Nächste Seite einer Tag-Liste anhängen. Gibt die Liste unverändert zurück,
 * wenn es nichts mehr zu holen gibt oder der Abruf scheitert.
 */
export async function extendPlayList(
  list: PlayList,
  fetchFn: typeof fetch = fetch,
): Promise<PlayList> {
  if (list.ctx.kind !== 'tag' || list.more === null || list.items.length >= TAG_MAX_ITEMS) {
    return list;
  }
  const page = await fetchTagPage(list.ctx.name, 'video', list.more, fetchFn);
  if (!page) return list;
  const next: PlayList = {
    ...list,
    items: appendNew(list.items, page.items.map(toPlayItem)),
    more: page.more,
  };
  if (browser) {
    const key = cacheKey(list.ctx);
    const store = userCache();
    store.set(key, { at: store.get(key)?.at ?? Date.now(), list: next });
  }
  return next;
}

/**
 * Die Video-Liste für die Watch-/Remote-Seite laden — im Browser aus dem
 * Zwischenspeicher, solange frisch. `around`: Diese ID muss samt Nachfolger
 * enthalten sein; Tag-Listen werden dafür seitenweise nachgeladen („Weiter"
 * muss den Nachfolger kennen).
 */
export async function loadPlayList(
  ctx: PlayContext,
  opts: { fetch?: typeof fetch; around?: string } = {},
): Promise<PlayList | null> {
  const fetchFn = opts.fetch ?? fetch;
  const key = cacheKey(ctx);
  const cached = browser ? userCache().get(key) : undefined;
  let list: PlayList;
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    list = cached.list;
  } else {
    const source = await fetchSource(ctx, 'video', fetchFn);
    if (!source) return null;
    list = {
      ctx,
      name: source.name,
      owner: source.owner,
      items: source.items.map(toPlayItem),
      more: source.more,
      other: source.other ? toPlayItem(source.other) : null,
      otherCount: source.otherCount,
    };
    if (browser) userCache().set(key, { at: Date.now(), list });
  }

  while (opts.around && list.more !== null) {
    const index = list.items.findIndex((v) => v.id === opts.around);
    if (index >= 0 && index < list.items.length - 1) break;
    const next = await extendPlayList(list, fetchFn);
    if (next === list) break;
    list = next;
  }
  return list;
}

/**
 * Alle Shorts einer Liste für den Lauf im Swipe-Feed — als volle PublicVideos
 * (der Feed zeigt Beschreibung, Zähler, Kanal …). Tag-Listen bis zur Obergrenze.
 */
export async function loadShortsRun(
  ctx: PlayContext,
  opts: { fetch?: typeof fetch } = {},
): Promise<PublicVideo[] | null> {
  const fetchFn = opts.fetch ?? fetch;
  const source = await fetchSource(ctx, 'short', fetchFn);
  if (!source) return null;
  let items = source.items;
  let more = source.more;
  while (ctx.kind === 'tag' && more !== null && items.length < TAG_MAX_ITEMS) {
    const page = await fetchTagPage(ctx.name, 'short', more, fetchFn);
    if (!page) break;
    items = appendNew(items, page.items);
    more = page.more;
  }
  return items;
}

/** Nach einer Änderung an der Liste (Playlist bearbeitet) nicht mehr den alten Stand zeigen. */
export function forgetPlayList(ctx: PlayContext): void {
  if (browser) userCache().delete(cacheKey(ctx));
}
