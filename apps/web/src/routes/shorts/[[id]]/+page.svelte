<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { apiFetch, downloadUrl, resolveUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { categoryName } from '#lib/categories.ts';
  import { onMount, tick, untrack } from 'svelte';
  import type { FeedEngagementEvent, PublicVideo } from '@meshtube/shared';
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { afterNavigate, goto, refreshAll, replaceState } from '$app/navigation';
  import AnimatedCount from '#lib/components/AnimatedCount.svelte';
  import CommentSection from '#lib/components/CommentSection.svelte';
  import RemoteCommentSection from '#lib/components/RemoteCommentSection.svelte';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import ReportDialog from '#lib/components/ReportDialog.svelte';
  import SaveToPlaylistDialog from '#lib/components/SaveToPlaylistDialog.svelte';
  import ShortPlayer from '#lib/components/ShortPlayer.svelte';
  import VideoProcessingState from '#lib/components/VideoProcessingState.svelte';
  import SensitiveGate from '#lib/components/SensitiveGate.svelte';
  import { needsConfirmation } from '#lib/sensitive.svelte.ts';
  import { descriptionText } from '#lib/emoji.ts';
  import { SvelteSet } from 'svelte/reactivity';
  import SubscribeButton from '#lib/components/SubscribeButton.svelte';
  import { formatRelativeTime, formatViews } from '#lib/format.ts';
  import { shareLink } from '#lib/share.ts';
  import { rememberShorts, seenShortIds } from '#lib/shortsSeen.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import { blockChannel, blockRemoteActor } from '#lib/blocks.ts';
  import { canEditChannel } from '#lib/myChannels.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import { cast, castLoad, castShowing, openCastPicker } from '#lib/cast/sender.svelte.ts';
  import { consumeCastAutoplayId } from '#lib/cast/receiver.svelte.ts';
  import CastIcon from '#lib/components/CastIcon.svelte';
  import { miniClose } from '#lib/miniplayer.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { jsonLd, metaDescription, videoObject } from '#lib/meta.ts';
  import { reportRemoteMediaFailure } from '#lib/subscriptions.ts';
  import { playContextQuery, stripPlayContext } from '#lib/playContext.ts';
  import {
    exitFullscreen,
    fullscreenElement,
    onFullscreenChange,
    requestFullscreen,
  } from '#lib/fullscreen.ts';

  let { data } = $props();

  // Ein Swipe-Feed hat kein Ende: Sind alle Shorts durch, rotiert der Server die
  // Sitzung und liefert sie erneut (am längsten nicht Gesehenes zuerst). Diese
  // Wiederholungen dürfen NICHT weggefiltert werden — genau das ließ den Feed
  // stehenbleiben: Die Antwort bestand nur aus schon bekannten IDs, `items`
  // wuchs nicht mehr, der Nachlade-Effekt lief sofort wieder los und der Nutzer
  // klebte am letzten Short. Deshalb bekommt jeder Listeneintrag einen eigenen
  // Schlüssel statt der Video-ID, und dieselbe ID darf mehrfach vorkommen.
  type FeedItem = PublicVideo & { feedKey: string };
  let keySeq = 0;
  const keyed = (list: PublicVideo[]): FeedItem[] =>
    list.map((v) => ({ ...v, feedKey: `${v.id}#${keySeq++}` }));

  // Rich-Preview des geteilten Shorts: derselbe einbettbare Player wie in der
  // watch-Route. Ohne diese Angaben zeigen Gegenstellen (Slack, X, Mastodon,
  // 3DNS Meet) nur eine Bildkarte, obwohl /embed/<id> den Short abspielen kann.
  const shortEmbedUrl = $derived(
    data.startVideo ? `${data.origin}/embed/${data.startVideo.id}` : null,
  );
  const shortCanEmbed = $derived(
    !!data.startVideo && data.startVideo.status === 'ready' && !!data.startVideo.hlsUrl,
  );
  // Suchmaschinen: VideoObject des Start-Shorts (nur öffentliche, sonst noindex)
  const shortLd = $derived(
    data.startVideo
      ? jsonLd(
          videoObject({
            origin: data.origin,
            path: `/shorts/${data.startVideo.id}`,
            title: data.startVideo.title,
            description: metaDescription(data.startVideo.description, data.startVideo.title),
            thumbnailUrl: data.startVideo.thumbnailUrl,
            publishedAt: data.startVideo.publishedAt,
            durationSeconds: data.startVideo.durationSeconds,
            views: data.startVideo.views,
            embedUrl: shortCanEmbed ? shortEmbedUrl : null,
            channel: data.startVideo.channel,
          }),
        )
      : '',
  );

  // Der Feed übernimmt die Loader-Daten EINMAL (Stand beim Öffnen) und wächst
  // danach selbst — ein Neuladen der Route käme hier nie an. Deshalb ein
  // Schnappschuss statt reaktiver Bezüge auf `data`.
  const initial = untrack(() => data);
  const initialItems = keyed(initial.items);
  let items = $state<FeedItem[]>(initialItems);
  let nextCursor = $state(initial.nextCursor);
  // Feed-Sitzung + Seitenzähler: Der Server paginiert mengenbasiert (er merkt
  // sich, was er in dieser Sitzung schon geliefert hat) statt per Offset über
  // eine zufällige Sortierung — nur so kann keine Seite Duplikate der vorigen
  // enthalten. Er darf die Sitzung rotieren (Feed erschöpft) und schickt sie
  // dann in der Antwort zurück.
  let session = $state<string | null>(initial.session ?? null);
  // Einstieg aus einer Liste: Der normale Feed beginnt erst hinter ihr, seine
  // erste Seite holt das Nachladen (Zählung ab 0, siehe Loader)
  let feedPage = $state(initial.feedPageStart);
  // Nachladen fehlgeschlagen: nicht in einer Endlosschleife hämmern, aber auch
  // nicht endgültig aufgeben — ein einziger Netz-Aussetzer hat den Feed vorher
  // dauerhaft beendet (die Sperre wurde nie zurückgenommen). Jetzt: begrenzte
  // Wiederholungen mit wachsendem Abstand, und jeder Wisch gibt wieder frei.
  let loadFailed = $state(false);
  let loadAttempt = $state(0);
  // Kanal-Einstieg (?channel=): Der Server spielt ALLE Shorts dieses Kanals in
  // der Reihenfolge der Kanalseite durch und schickt mit jeder Antwort die
  // Position im Lauf zurück. `channelCursor === null` heißt „Kanal ist durch" —
  // erst dann übernehmen die normalen Empfehlungen.
  //
  // Der Lauf hängt bewusst NICHT daran, ob das gerade sichtbare Short vom Kanal
  // ist: Auf der Übergangsseite stehen hinter den letzten Kanal-Shorts schon
  // Empfehlungen, und ein einziger fremder Treffer hat den Kanal-Kontext früher
  // endgültig abgeräumt — mitten in einem Kanal mit 200 Shorts.
  let channelCursor = $state<number | null>(initial.channel ? initial.channelCursor : null);
  // Nur für die URL: Sobald der Feed den Kanal verlassen hat, ist der Kontext
  // im Link verbraucht (Teilen soll keinen fremden Kanal-Lauf starten).
  let channelScope = $state<string | null>(initial.channel);
  // Einstieg aus einer Liste (Playlist/Tag/Suche): Die ersten `runLength`
  // Einträge SIND die Liste. Wie beim Kanal: Ist der Feed an ihr vorbei, fällt
  // ?list=/?tag=/?search= aus der URL — ein geteilter Link soll keinen Lauf
  // durch eine Liste starten, mit der das gezeigte Short nichts zu tun hat.
  // Gemerkt wird per feedKey, nicht per Index: vorn eingefügte Karten
  // (Deep-Link bei offenem Feed) verschieben die Indizes.
  const runKeys = new Set(initialItems.slice(0, initial.runLength).map((v) => v.feedKey));
  let listScope = $state(runKeys.size > 0);
  // Deep-Link (?start=): Ziel-Index SOFORT aktiv setzen — dann mountet dessen Player
  // von Anfang an aktiv und startet über den onMount-Autoplay (der zuverlässig
  // funktioniert). Sonst bliebe Index 1 ein Sonderfall (gemountet-aber-inaktiv), dessen
  // verzögerter play() nach dem Observer von der Autoplay-Sperre blockiert werden kann.
  const startIndex = initial.startId
    ? initial.items.findIndex((v) => v.id === initial.startId)
    : -1;
  let activeIndex = $state(startIndex >= 0 ? startIndex : 0);

  // Deep-Link auf einen eigenen Short, der noch verarbeitet wird (Studio →
  // Öffnen): Er steht als erste Karte im Feed und zeigt dort statt des Players
  // den Fortschritt. Meldet der Server einen neuen Stand, wird die Karte
  // ersetzt — ist er fertig, spielt er an Ort und Stelle los. Vorher gab es eine
  // 404-Fehlerseite, die sich nie mehr änderte.
  const isPending = (video: PublicVideo) => video.status !== 'ready';
  function updatePending(feedKey: string, fresh: PublicVideo | null) {
    const idx = items.findIndex((v) => v.feedKey === feedKey);
    if (idx < 0) return;
    // Inzwischen gelöscht: Der Loader zeigt dann die „Kein Zugriff"-Seite
    if (!fresh) return refreshAll();
    // Die Dauer-Heuristik des Runners kann doch ein normales Video daraus machen
    if (!fresh.isShort) return goto(`/watch/${fresh.id}`, { replace: true });
    items[idx] = { ...fresh, feedKey };
  }

  // Sensible Shorts: Wiedergabe erst nach Bestätigung des Warnschirms (pro Video)
  const sensitiveConfirmed = new SvelteSet<string>();
  function isGated(video: { id: string; sensitiveType?: 'other' | 'violent' | 'sexual' | null }) {
    return (
      video.sensitiveType != null &&
      needsConfirmation(video.sensitiveType) &&
      !sensitiveConfirmed.has(video.id)
    );
  }
  // Mute-Status + Lautstärke überleben Seitenwechsel (localStorage; SSR-Guard nötig)
  let feedMuted = $state(
    typeof window === 'undefined' ? true : localStorage.getItem('mt_shorts_muted') !== '0',
  );
  // Per Handy auf den Fernseher geschickt: mit Ton. Wer am Handy „Auf
  // Fernseher abspielen" tippt, will es hören — der Feed startet sonst stumm,
  // solange niemand ihn einmal bewusst laut gestellt hat.
  if (tv.active && consumeCastAutoplayId(initial.startId)) feedMuted = false;
  let feedVolume = $state(
    typeof window === 'undefined'
      ? 1
      : Math.min(1, Math.max(0, Number(localStorage.getItem('mt_shorts_volume') ?? 1) || 1)),
  );

  // Nur bewusste Änderungen speichern: Der Autoplay-Fallback (Browser blockt
  // Ton ohne Interaktion) mutet den State — das darf den gespeicherten
  // Wunsch nicht überschreiben. Plain let → wird im $effect nicht getrackt.
  let feedInteracted = false;
  // Wollte der Nutzer beim letzten Besuch Ton? Dann heben wir die vom
  // Browser erzwungene Stummschaltung bei der ERSTEN Geste wieder auf —
  // außer die Geste ist selbst der Mute-Button/Volume-Slider (die regeln es).
  const wantsSound =
    typeof window !== 'undefined' && localStorage.getItem('mt_shorts_muted') === '0';
  function markInteracted(event?: Event) {
    if (!feedInteracted && wantsSound && feedMuted) {
      const target = event?.target as Element | null;
      if (!target?.closest?.('[data-vol-control]')) feedMuted = false;
    }
    feedInteracted = true;
  }

  $effect(() => {
    const value = feedMuted ? '1' : '0';
    if (feedInteracted) localStorage.setItem('mt_shorts_muted', value);
  });
  $effect(() => {
    const value = String(feedVolume);
    if (feedInteracted) localStorage.setItem('mt_shorts_volume', value);
  });
  let loadingMore = $state(false);
  let containerEl: HTMLDivElement | undefined = $state();
  // Vollbild für den GESAMTEN Feed-Container → Video + Overlays (Like/Kommentar/
  // Teilen/Info) bleiben sichtbar und Wischen zwischen Shorts funktioniert weiter.
  let feedFullscreen = $state(false);
  // Bump nach Vollbild-Wechsel → aktives Short wieder anstoßen (mobile Browser pausieren es dabei)
  let resumeSignal = $state(0);
  // Während des Vollbild-Wechsels den Observer einfrieren: der Höhenwechsel des
  // Containers würde sonst activeIndex verschieben → das aktive Short unmountet
  // (Math.abs>1) und friert als Thumbnail ein.
  let fsTransitioning = false;
  function toggleFeedFullscreen() {
    if (fullscreenElement()) {
      fsTransitioning = true;
      exitFullscreen();
      return;
    }
    if (!containerEl) return;
    fsTransitioning = true;
    // Safari: < 16.4 nur webkit-präfixiert, iPhone GAR kein Element-Vollbild —
    // dort natives Video-Vollbild des aktiven Shorts (Overlays entfallen dann).
    const video = sectionEls[activeIndex]?.querySelector('video') ?? null;
    const mode = requestFullscreen(containerEl, video);
    if (mode !== 'element') {
      // Kein fullscreenchange zu erwarten → Observer nicht eingefroren lassen.
      fsTransitioning = false;
      // Beim Verlassen des nativen Players pausiert WebKit das Video → wieder anstoßen.
      if (mode === 'video') {
        video?.addEventListener('webkitendfullscreen', () => resumeSignal++, { once: true });
      }
    }
  }
  let sectionEls: HTMLElement[] = [];
  let playerEls: Array<
    { seek: (seconds: number) => void; togglePlayback: () => void } | undefined
  > = [];

  // Zeitmarke in der Beschreibung angeklickt: im Player des offenen Shorts
  // springen und die Beschreibung schließen — sie verdeckt das Video.
  function seekDescription(seconds: number) {
    const idx = items.findIndex((v) => v.id === descriptionOpenId);
    playerEls[idx >= 0 ? idx : activeIndex]?.seek(seconds);
    descriptionOpenId = null;
  }

  // Einstiegs-Snap läuft noch: Bis der Feed am Deep-Link-Ziel eingerastet ist,
  // steht der Container bei scrollTop 0 — der IntersectionObserver würde sonst
  // "Section 0 sichtbar" melden, activeIndex überschreiben und der Snap ginge
  // zum falschen Short (die URL-Spiegelung schriebe sogar die Adresse um).
  let entrySnapping = $state(true);

  // Panels & Overlays
  let commentsOpen = $state(false);
  let menuOpenId = $state<string | null>(null);
  let descriptionOpenId = $state<string | null>(null);
  let saveVideoId = $state<string | null>(null);
  let saveOpen = $state(false);
  let reportVideoId = $state<string | null>(null);
  let reportOpen = $state(false);

  // Zurück-Geste schließt zuerst offene Sheets/Menüs, statt wegzunavigieren
  $effect(() => {
    if (commentsOpen) return registerDismiss(() => (commentsOpen = false));
  });
  $effect(() => {
    if (descriptionOpenId !== null) return registerDismiss(() => (descriptionOpenId = null));
  });
  $effect(() => {
    if (menuOpenId !== null) return registerDismiss(() => (menuOpenId = null));
  });

  // Desktop (lg+): Kommentar-Panel neben dem Short, sonst Bottom-Sheet
  let viewportWidth = $state(0);
  const isDesktop = $derived(viewportWidth >= 1024);
  const activeVideo = $derived(items[activeIndex] ?? null);

  // ── Auf dem Fernseher abspielen ──────────────────────────────────────
  // Am Handy startet das ⋮-Menü den aktiven Short am Fernseher; solange er
  // DORT läuft, schweigt er hier (sonst Doppelton im Raum). Wischen spielt das
  // nächste Short wieder lokal — der Feed bleibt ein Feed.
  function castRefOf(video: { id: string; remote?: boolean }) {
    return { kind: video.remote ? ('remote' as const) : ('video' as const), id: video.id };
  }
  const canCast = $derived(!tv.active && (cast.session !== null || cast.screens.length > 0));
  const tvShowsActive = $derived(activeVideo ? castShowing(castRefOf(activeVideo)) : false);
  function castShort(video: { id: string; remote?: boolean }) {
    menuOpenId = null;
    const ref = castRefOf(video);
    // Steht der Short im Lauf einer Liste, spielt der Fernseher die Liste weiter
    const active = items[activeIndex];
    const list =
      listScope && active?.id === video.id && runKeys.has(active.feedKey)
        ? playContextQuery(data.playContext)
        : null;
    if (cast.session) castLoad(ref, undefined, list);
    else openCastPicker(ref, undefined, list);
  }
  // Für das Beschreibungs-Bottom-Sheet (descriptionOpenId wird beim Short-Wechsel genullt)
  const descriptionVideo = $derived(
    descriptionOpenId !== null ? (items.find((v) => v.id === descriptionOpenId) ?? null) : null,
  );

  // Deep-Link aus einer Kommentar-Benachrichtigung (?comment=<id>): auf dem
  // Einstiegs-Short einmalig das Kommentar-Panel öffnen; CommentSection klappt den
  // Kommentar auf und hebt ihn hervor.
  // Kommentar-Ziel aus der Benachrichtigung; wird in afterNavigate aus data.commentId
  // gesetzt (auch bei einer zweiten Benachrichtigung bei schon offenem Feed).
  let pendingCommentId = $state<string | null>(null);
  let highlightCommentId = $state<string | null>(null);

  // Beim Short-Wechsel offene Panels/Menüs schließen (hängt NUR an activeIndex)
  $effect(() => {
    void activeIndex;
    commentsOpen = false;
    menuOpenId = null;
    descriptionOpenId = null;
    highlightCommentId = null;
  });

  // Deep-Link-Kommentar (aus einer Benachrichtigung) auf dem aktiven Short
  // konsumieren: Panel öffnen + Kommentar hervorheben. Eigener Effekt, sonst würde
  // das Nullen von pendingCommentId den Schließ-Effekt erneut auslösen und das
  // Panel sofort wieder zumachen. Läuft NACH dem Schließ-Effekt (Deklarations-
  // reihenfolge) → das Öffnen gewinnt; das Nullen ist danach nur ein No-op-Lauf.
  $effect(() => {
    const target = pendingCommentId;
    if (!target) return;
    const v = items[activeIndex];
    if (!v || v.remote) return;
    commentsOpen = true;
    highlightCommentId = target;
    pendingCommentId = null;
  });

  // Neue Deep-Link-Navigation, während der Feed schon offen ist (z. B. ein
  // weiterer Short aus den Benachrichtigungen, oder Zurück-Button): zum Ziel-Short
  // springen. afterNavigate feuert nur bei ECHTEN Navigationen — die shallow
  // URL-Spiegelung beim Wischen (replaceState) löst es NICHT aus, fightet also
  // nicht mit dem Wischen.
  afterNavigate(() => {
    // Router ist jetzt initialisiert → URL-Spiegelung (replaceState) freigeben.
    // Vorher würde SvelteKits replaceState eine Uncaught-Rejection werfen.
    routerReady = true;
    // Echte Navigation: Ab jetzt gilt wieder die Adresse des Browsers
    mirroredUrl = null;
    // Kommentar-Ziel dieser Navigation übernehmen (der Panel-Effekt konsumiert es
    // auf dem dann aktiven Short).
    if (data.commentId) pendingCommentId = data.commentId;
    const targetId = data.startId;
    if (!targetId) return;
    if (items[activeIndex]?.id === targetId) return; // schon dort
    const idx = items.findIndex((v) => v.id === targetId);
    if (idx >= 0) {
      // schon in der Liste → hinspringen (Feed steht sonst beim alten Short
      // und der Observer setzt activeIndex sofort wieder zurück)
      activeIndex = idx;
      sectionEls[idx]?.scrollIntoView({ behavior: 'instant' });
    } else {
      // frisch geladener Short → vorn einfügen und dorthin springen
      const fresh = data.items.find((v) => v.id === targetId);
      if (fresh) {
        items = [...keyed([fresh]), ...items.filter((v) => v.id !== fresh.id)];
        activeIndex = 0;
        void tick().then(() => sectionEls[0]?.scrollIntoView({ behavior: 'instant' }));
      }
    }
  });

  // Aktiven Short in der URL spiegeln (/shorts/<id>) — für Teilen/Deeplink.
  // Shallow via replaceState: kein Reload, kein History-Eintrag pro Short.
  let routerReady = $state(false);
  // Zuletzt gespiegelte Adresse. replaceState ist seit SvelteKit 3 asynchron,
  // `location` zieht erst danach nach — der Effekt läuft aber sofort erneut,
  // weil er listScope/channelScope selbst zurücksetzt, und baute dann auf der
  // ALTEN Adresse auf: ?list= stand wieder drin.
  let mirroredUrl: string | null = null;
  $effect(() => {
    if (!routerReady || entrySnapping) return;
    const video = items[activeIndex];
    if (!video) return;
    const target = `/shorts/${video.id}`;
    // Sobald der Feed den Kanal verlassen hat, ist der Kanal-Kontext verbraucht —
    // sonst hinge er an einem geteilten Link, der mit dem Kanal nichts mehr zu tun
    // hat, UND das Nachladen würde weiter Shorts dieses Kanals vorziehen.
    const dropScope = channelScope !== null && video.channel.handle !== channelScope;
    if (dropScope) channelScope = null;
    const dropList = listScope && !runKeys.has(video.feedKey);
    if (dropList) listScope = false;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokale Wegwerf-URL für replaceState
    const url = new URL(mirroredUrl ?? location.href);
    if (url.pathname === target && !dropScope && !dropList) return;
    url.pathname = target;
    url.searchParams.delete('start'); // alten Query-Deeplink aus der URL entfernen
    url.searchParams.delete('comment'); // Kommentar-Ziel ist konsumiert
    if (dropScope) {
      url.searchParams.delete('channel');
      url.searchParams.delete('sort');
    }
    if (dropList) stripPlayContext(url);
    mirroredUrl = url.href;
    replaceState(url, {});
  });

  // View-Zählung pro Short (einmalig): zählt nach 25 % der Story-Laufzeit, aber
  // höchstens 10 s — so zählen kurze Stories nach einem knappen Durchlauf statt
  // erst nach mehreren Loops. Unbekannte Dauer ⇒ Fallback 10 s.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- reine Buchhaltung, kein UI-State
  const viewSent = new Set<string>();
  let viewTimer: ReturnType<typeof setTimeout> | null = null;

  function armViewTimer(video: PublicVideo) {
    if (viewTimer) clearTimeout(viewTimer);
    if (viewSent.has(video.id)) return;
    // Remote-Shorts föderieren den View an die Origin-Instanz
    const url = video.remote
      ? `/api/v1/subscriptions/remote-videos/${video.id}/view`
      : `/api/v1/videos/${video.id}/view`;
    const seconds = video.durationSeconds ?? 0;
    const delayMs = seconds > 0 ? Math.min(10_000, Math.round(seconds * 250)) : 10_000;
    viewTimer = setTimeout(() => {
      viewSent.add(video.id);
      void apiFetch(url, { method: 'POST' }).catch(() => {});
    }, delayMs);
  }

  // ── Rückmeldung an die Empfehlungen ────────────────────────────────
  // Bisher hinterließ ein Weiterwischen VOR dem View-Ping keinerlei Spur — der
  // Server hielt das Short weiter für ungesehen und zeigte es sofort wieder.
  // Jetzt meldet der Feed für jedes verlassene Short Verweildauer, tatsächlich
  // abgespielte Zeit und Schleifen. Daraus leitet der Server ab, ob es
  // Desinteresse (sofort weggewischt) oder Interesse (durchgelaufen) war.
  type PlaybackInfo = { currentTime: number; duration: number; loops: number };
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- reine Buchhaltung, kein UI-State
  const playback = new Map<string, PlaybackInfo>();
  let engagementQueue: FeedEngagementEvent[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  function flushEngagement(): void {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (engagementQueue.length === 0 || !data.loggedIn) {
      engagementQueue = [];
      return;
    }
    const events = engagementQueue.slice(0, 50);
    engagementQueue = [];
    void apiFetch('/api/v1/feed/engagement', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ events }),
    }).catch(() => {});
  }

  function queueEngagement(video: PublicVideo, dwellMs: number): void {
    if (!data.loggedIn || dwellMs <= 0) return;
    const info = playback.get(video.id);
    const durationSeconds = video.durationSeconds ?? info?.duration ?? null;
    const loops = info?.loops ?? 0;
    // Abgespielte Zeit = volle Durchläufe + aktuelle Position. 0 bedeutet
    // „nie gestartet" (blockiertes Autoplay, Warnschirm) — der Server wertet
    // das dann NICHT als Ablehnung, sondern nur als Impression.
    const playedMs = Math.round((loops * (info?.duration ?? 0) + (info?.currentTime ?? 0)) * 1000);
    engagementQueue.push({
      videoId: video.id,
      remote: video.remote === true,
      dwellMs: Math.min(dwellMs, 600_000),
      playedMs: Math.min(playedMs, 600_000),
      loops: Math.min(loops, 50),
      durationSeconds,
    });
    playback.delete(video.id);
    if (engagementQueue.length >= 8) flushEngagement();
    else if (!flushTimer) flushTimer = setTimeout(flushEngagement, 5000);
  }

  // Hängt an activeVideo ($derived), nicht an `items`: Jedes Nachladen weist die
  // Liste neu zu — der Effekt liefe sonst für DENSELBEN Short neu, meldete eine
  // Verweildauer von Millisekunden und zog den Aufruf-Timer wieder auf.
  $effect(() => {
    const video = activeVideo;
    // Karte in Verarbeitung: kein Player, also weder Aufruf noch Verweildauer
    if (!video || isPending(video)) return;
    armViewTimer(video);
    const shownAt = performance.now();
    return () => {
      if (viewTimer) clearTimeout(viewTimer);
      queueEngagement(video, Math.round(performance.now() - shownAt));
    };
  });

  // Offene Rückmeldungen nicht verlieren, wenn die Seite in den Hintergrund geht
  $effect(() => {
    const flush = () => flushEngagement();
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', flush);
      flushEngagement();
    };
  });

  // Nachladen fehlgeschlagen: kurz sperren und es von selbst noch einmal
  // versuchen (Netz-Aussetzer, Serverneustart). Nach drei Anläufen bleibt es
  // gesperrt, bis der Nutzer wieder wischt — hämmern hilft dann nicht mehr.
  function failLoad(): void {
    loadFailed = true;
    loadAttempt += 1;
    if (loadAttempt > 3) return;
    setTimeout(() => (loadFailed = false), loadAttempt * 2000);
  }
  // Jeder Wisch gibt das Nachladen wieder frei — ein alter Fehlschlag darf den
  // Feed nicht für den Rest der Sitzung beenden.
  $effect(() => {
    void activeIndex;
    if (loadFailed && loadAttempt > 3) {
      loadAttempt = 0;
      loadFailed = false;
    }
  });

  // Nachladen, wenn das Ende naht
  $effect(() => {
    if (activeIndex < items.length - 3 || !nextCursor || loadingMore || loadFailed) return;
    loadingMore = true;
    // Seitennummer erst NACH einer erfolgreichen Antwort erhöhen — ein Retry
    // fragt dieselbe Seite erneut an und bekommt sie identisch zurück.
    const requested = feedPage + 1;
    void (async () => {
      try {
        const params = [`type=short&limit=24&browse=1&page=${requested}`];
        if (session) params.push(`session=${encodeURIComponent(session)}`);
        // Kanal-Lauf fortsetzen, bis der Server ihn für beendet erklärt. Der
        // Anker bleibt der Short, mit dem der Lauf begonnen hat — daran hängt
        // die Position in der Kanalliste.
        if (data.channel && channelCursor !== null) {
          params.push(`channel=${encodeURIComponent(data.channel)}`);
          params.push(`channelSort=${data.channelSort}`);
          if (data.startId) params.push(`channelAnchor=${encodeURIComponent(data.startId)}`);
          params.push(`channelCursor=${channelCursor}`);
        }
        // Gäste: eigenes Gedächtnis mitschicken (der Server hat für sie keins)
        if (!data.loggedIn) {
          const exclude = [...new Set([...seenShortIds(), ...items.map((v) => v.id)])].slice(-250);
          if (exclude.length > 0) params.push(`exclude=${encodeURIComponent(exclude.join(','))}`);
        }
        const res = await apiFetch(`/api/v1/videos/feed?${params.join('&')}`);
        if (!res.ok) {
          failLoad();
          return;
        }
        const body = (await res.json()) as {
          items: PublicVideo[];
          nextCursor: number | null;
          session?: string;
          channelCursor?: number | null;
        };
        if (data.channel) channelCursor = body.channelCursor ?? null;
        // Wiederholungen sind ab hier erlaubt (der Feed endet nie) — nur direkt
        // hintereinander soll dasselbe Short nicht zweimal stehen. Deshalb wird
        // nur gegen das Ende der bisherigen Liste geprüft, nicht gegen alles.
        const recent = new Set(items.slice(-24).map((v) => v.id));
        const fresh = body.items.filter((v) => !recent.has(v.id));
        items = [...items, ...keyed(fresh.length > 0 ? fresh : body.items)];
        // Sicherheitsnetz gegen eine Endlosschleife: Eine leere Antwort beendet
        // das Nachladen, statt den Effekt sofort wieder feuern zu lassen.
        nextCursor = body.items.length > 0 ? body.nextCursor : null;
        session = body.session ?? session;
        feedPage = requested;
        loadAttempt = 0;
        if (!data.loggedIn) rememberShorts(body.items.map((v) => v.id));
      } catch {
        failLoad();
      } finally {
        loadingMore = false;
      }
    })();
  });

  // Eigene Scroll-Animation: erzwingt den weichen Übergang auch bei aktiver
  // „Bewegung reduzieren"-Einstellung (Browser ignoriert dort behavior:'smooth').
  // scroll-snap-mandatory muss während der Animation aus sein, sonst rastet der
  // Browser sofort zum Ziel-Snap-Punkt ein (= Sprung).
  let scrollAnim: number | null = null;
  function scrollToIndex(index: number) {
    const clamped = Math.min(items.length - 1, Math.max(0, index));
    const target = sectionEls[clamped];
    const c = containerEl;
    if (!target || !c) return;
    if (scrollAnim !== null) cancelAnimationFrame(scrollAnim);
    const startTop = c.scrollTop;
    const distance = target.getBoundingClientRect().top - c.getBoundingClientRect().top;
    if (Math.abs(distance) < 2) return;
    // Snap + scroll-behavior:smooth während der eigenen Animation ausschalten,
    // sonst rastet der Browser sofort zum Ziel bzw. animiert jedes scrollTop-Set nach.
    c.style.scrollSnapType = 'none';
    c.style.scrollBehavior = 'auto';
    const duration = 320;
    let startTime: number | null = null;
    const step = (now: number) => {
      if (startTime === null) startTime = now;
      const t = Math.min(1, (now - startTime) / duration);
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      c.scrollTop = startTop + distance * eased;
      if (t < 1) {
        scrollAnim = requestAnimationFrame(step);
      } else {
        scrollAnim = null;
        c.style.scrollSnapType = ''; // Snap wieder der CSS-Klasse überlassen
        c.style.scrollBehavior = '';
      }
    };
    scrollAnim = requestAnimationFrame(step);
  }

  // ── Like + Teilen ──────────────────────────────────────────────────
  // eigene Reaktion pro Short (lazy geladen, sobald das Short aktiv wird)
  let myReactions = $state<Record<string, 'like' | 'dislike' | null>>({});

  $effect(() => {
    const video = items[activeIndex];
    if (!video || !data.loggedIn || video.id in myReactions) return;
    const id = video.id;
    const reactionUrl = video.remote
      ? `/api/v1/subscriptions/remote-videos/${id}/reaction`
      : `/api/v1/videos/${id}/reaction`;
    void apiFetch(reactionUrl)
      .then((res) =>
        res.ok ? (res.json() as Promise<{ myReaction: 'like' | 'dislike' | null }>) : null,
      )
      .then((body) => {
        if (body) myReactions[id] = body.myReaction;
      })
      .catch(() => {});
  });

  async function toggleLike(index: number) {
    if (!data.loggedIn) {
      await goto(loginHref());
      return;
    }
    const video = items[index];
    if (!video) return;
    // Remote-Shorts: Reaktion wird an die Origin-Instanz föderiert
    const reactionUrl = video.remote
      ? `/api/v1/subscriptions/remote-videos/${video.id}/reaction`
      : `/api/v1/videos/${video.id}/reaction`;
    statsBusyId = video.id;
    try {
      const res = await apiFetch(reactionUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'like' }),
      });
      if (res.ok) {
        const raw = (await res.json()) as {
          likes?: number;
          likesCount?: number;
          myReaction: 'like' | null;
        };
        const body = {
          likes: raw.likes ?? raw.likesCount ?? video.likes,
          myReaction: raw.myReaction,
        };
        // Nur die Zahl gezielt mutieren statt das Objekt zu ersetzen — sonst würde
        // die ganze {#each}-Zeile neu bewertet und der SubscribeButton (liest
        // video.channel.id) neu geladen → sichtbares Flackern beim Like-Toggle.
        video.likes = body.likes;
        myReactions[video.id] = body.myReaction;
      }
    } catch {
      /* Netzfehler: Stand bleibt, das Polling gleicht wieder ab */
    } finally {
      // Sonst übernähme das Polling die Likes dieses Shorts nie wieder
      statsBusyId = null;
    }
  }

  // Live-Zähler des AKTIVEN Shorts: alle 8 s Aufrufe/Likes holen (animiert hoch).
  // statsBusyId überspringt das Like-Update, solange gerade selbst geliked wird.
  let statsBusyId: string | null = null;
  $effect(() => {
    // activeVideo statt items[activeIndex]: Nachladen soll das Polling nicht neu starten
    const video = activeVideo;
    if (!video || video.remote) return; // Remote-Zähler ändern sich nur per Föderation
    const id = video.id;
    return pollWhileVisible(async () => {
      try {
        const res = await apiFetch(`/api/v1/videos/${id}/stats`);
        if (!res.ok) return;
        const s = (await res.json()) as { views: number; likes: number };
        const v = items.find((x) => x.id === id);
        if (!v) return;
        v.views = s.views;
        if (statsBusyId !== id) v.likes = s.likes;
      } catch {
        /* kurz nicht erreichbar */
      }
    }, 8000);
  });

  // Doppel-Tap aufs Video: liked IMMER (nie unliken) + Herz-Animation zeigt der
  // ShortPlayer selbst. Schon geliked → nur die Animation, kein API-Call.
  async function likeFromDoubleTap(index: number) {
    if (!data.loggedIn) {
      await goto(loginHref());
      return;
    }
    const video = items[index];
    if (!video || myReactions[video.id] === 'like') return;
    await toggleLike(index);
  }

  async function share(video: PublicVideo) {
    await shareLink({ title: video.title, path: `/shorts/${video.id}` });
  }

  // „Zu Playlist hinzufügen" aus dem 3-Punkte-Menü
  async function openSave(video: PublicVideo) {
    menuOpenId = null;
    if (!data.loggedIn) {
      await goto(loginHref());
      return;
    }
    saveVideoId = video.id;
    saveOpen = true;
  }

  async function openReport(video: PublicVideo) {
    menuOpenId = null;
    if (!data.loggedIn) {
      await goto(loginHref());
      return;
    }
    reportVideoId = video.id;
    reportOpen = true;
  }

  // Kanal blockieren (lokal oder föderiert) — verschwindet aus Feeds/Suche.
  async function blockChannelOf(video: PublicVideo) {
    menuOpenId = null;
    if (video.remote) await blockRemoteActor(video.channel.id, video.channel.name);
    else await blockChannel(video.channel.id, video.channel.name);
  }

  // Kategorie/Tag ausblenden: künftig nicht mehr im „Für dich"-/Shorts-Zufallsfeed.
  async function hideCategory(video: PublicVideo) {
    menuOpenId = null;
    if (!data.user || !video.category) return;
    const cat = video.category;
    const res = await apiFetch('/api/v1/users/me/hidden-feed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'category', value: cat.id }),
    }).catch(() => null);
    if (res?.ok) {
      dropUpcoming((v) => v.category?.id === cat.id);
      toast(t('shorts.hiddenCategoryToast', { name: categoryName(cat) }), 'success');
    }
  }
  async function hideTag(tag: string) {
    menuOpenId = null;
    if (!data.user) return;
    const res = await apiFetch('/api/v1/users/me/hidden-feed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'tag', value: tag }),
    }).catch(() => null);
    if (res?.ok) {
      dropUpcoming((v) => v.tags.includes(tag));
      toast(t('shorts.hiddenTagToast', { tag }), 'success');
    }
  }
  // Nur die NOCH kommenden passenden Shorts aus der geladenen Liste werfen — das
  // aktive bleibt sichtbar (kein Sprung), Folgeseiten filtert der Server ohnehin.
  function dropUpcoming(pred: (v: PublicVideo) => boolean) {
    items = items.filter((v, i) => i <= activeIndex || !pred(v));
  }

  // Außenklick schließt das 3-Punkte-Menü (svelte:document-Muster wie Topbar)
  function onDocumentClick(event: MouseEvent) {
    if (menuOpenId === null) return;
    const target = event.target as Element | null;
    if (!target?.closest('[data-short-menu]')) menuOpenId = null;
  }

  // Beschreibungs-Bottom-Sheet (mobil) per Wisch nach unten schließen — schließt
  // bei genug Weg (> 60 px) ODER schnellem Flick nach unten (Velocity).
  let descSheetDragging = $state(false);
  let descSheetDeltaY = $state(0);
  let descSheetStartY = 0;
  let descSheetLastY = 0;
  let descSheetLastT = 0;
  let descSheetVel = 0;

  function onDescSheetPointerDown(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (event.button !== 0) return;
    descSheetDragging = true;
    descSheetStartY = event.clientY;
    descSheetLastY = event.clientY;
    descSheetLastT = event.timeStamp;
    descSheetVel = 0;
    descSheetDeltaY = 0;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onDescSheetPointerMove(event: PointerEvent) {
    if (!descSheetDragging) return;
    const dt = event.timeStamp - descSheetLastT;
    if (dt > 0) descSheetVel = (event.clientY - descSheetLastY) / dt; // px/ms
    descSheetLastY = event.clientY;
    descSheetLastT = event.timeStamp;
    descSheetDeltaY = Math.max(0, event.clientY - descSheetStartY);
  }
  function onDescSheetPointerEnd() {
    if (!descSheetDragging) return;
    descSheetDragging = false;
    // Position beim Schließen halten (Out-Transition startet dort); beim Öffnen resettet
    if (descSheetDeltaY > 60 || (descSheetVel > 0.5 && descSheetDeltaY > 12)) {
      descriptionOpenId = null;
    } else {
      descSheetDeltaY = 0;
    }
  }

  // Kommentar-Bottom-Sheet (mobil) per Wisch nach unten schließen — gleiches Muster.
  let commentsSheetDragging = $state(false);
  let commentsSheetDeltaY = $state(0);
  let commentsSheetStartY = 0;
  let commentsSheetLastY = 0;
  let commentsSheetLastT = 0;
  let commentsSheetVel = 0;
  // Beim Öffnen die Drag-Verschiebung zurücksetzen (sonst startet das Sheet versetzt).
  $effect(() => {
    if (commentsOpen) commentsSheetDeltaY = 0;
  });

  function onCommentsSheetPointerDown(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (event.button !== 0) return;
    commentsSheetDragging = true;
    commentsSheetStartY = event.clientY;
    commentsSheetLastY = event.clientY;
    commentsSheetLastT = event.timeStamp;
    commentsSheetVel = 0;
    commentsSheetDeltaY = 0;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function onCommentsSheetPointerMove(event: PointerEvent) {
    if (!commentsSheetDragging) return;
    const dt = event.timeStamp - commentsSheetLastT;
    if (dt > 0) commentsSheetVel = (event.clientY - commentsSheetLastY) / dt; // px/ms
    commentsSheetLastY = event.clientY;
    commentsSheetLastT = event.timeStamp;
    commentsSheetDeltaY = Math.max(0, event.clientY - commentsSheetStartY);
  }
  function onCommentsSheetPointerEnd() {
    if (!commentsSheetDragging) return;
    commentsSheetDragging = false;
    if (commentsSheetDeltaY > 60 || (commentsSheetVel > 0.5 && commentsSheetDeltaY > 12)) {
      commentsOpen = false;
    } else {
      commentsSheetDeltaY = 0;
    }
  }

  // Pfeiltasten (und Bild auf/ab) wechseln zwischen Shorts
  function onKeydown(event: KeyboardEvent) {
    // kein Ton-Restore per Tastatur — 'm' toggelt bereits im Player selbst
    feedInteracted = true;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
    ) {
      return;
    }
    if (event.key === 'Escape') {
      commentsOpen = false;
      menuOpenId = null;
      descriptionOpenId = null;
      return;
    }
    if (tv.active && onRemoteKey(event, target)) return;
    if (event.key === 'ArrowDown' || event.key === 'PageDown') {
      event.preventDefault();
      scrollToIndex(activeIndex + 1);
    } else if (event.key === 'ArrowUp' || event.key === 'PageUp') {
      event.preventDefault();
      scrollToIndex(activeIndex - 1);
    }
  }

  // Fernbedienung (Fernseher): ↑/↓ blättern nur, solange das Video selbst
  // markiert ist — in Aktionsleiste, Menü und Kommentaren gehören die Pfeile
  // der Fokus-Navigation. Nach dem Blättern wandert der Fokus aufs neue Short,
  // sonst schaltete OK das weggescrollte. true = erledigt.
  function onRemoteKey(event: KeyboardEvent, target: HTMLElement | null): boolean {
    // „Auf dem Video" heißt: das Video SELBST ist markiert. Die Knöpfe IM Video
    // (Pause, Ton, ⋮) zählen NICHT dazu — dort gehören ↑/↓ der Fokus-Navigation,
    // sonst blätterte die Fernbedienung weiter und man käme aus der Knopfreihe
    // nie wieder heraus.
    const onVideo = !target || target === document.body || target.matches('[data-short-player]');
    const step =
      event.key === 'ArrowDown' || event.key === 'PageDown' || event.key === 'MediaTrackNext'
        ? 1
        : event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'MediaTrackPrevious'
          ? -1
          : 0;
    if (step !== 0) {
      if (!onVideo && !event.key.startsWith('Media')) return true;
      event.preventDefault();
      const next = Math.min(items.length - 1, Math.max(0, activeIndex + step));
      scrollToIndex(next);
      requestAnimationFrame(() =>
        sectionEls[next]
          ?.querySelector<HTMLElement>('[data-short-player]')
          ?.focus({ preventScroll: true }),
      );
      return true;
    }
    if (event.key === 'MediaPlayPause') {
      event.preventDefault();
      playerEls[activeIndex]?.togglePlayback();
      return true;
    }
    return false;
  }

  onMount(() => {
    // Bild-in-Bild beenden: Wird beim Öffnen des Shorts-Feeds ein Watch-Video
    // noch im schwebenden Miniplayer (oder Browser-PiP) gehalten, muss es
    // stoppen — sonst laufen zwei Videos/Tonspuren gleichzeitig. Die Watch-Seite
    // macht dasselbe beim Mounten via miniAdopt().
    miniClose();
    if (typeof document !== 'undefined' && document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    }

    // Beim Einstieg an die aktive Position einrasten — verzögert, weil der
    // immersive Mobil-Umbau (Topbar weg, Padding-Wechsel, natives safe-top)
    // das Layout nach dem ersten Render verschiebt und Chromes
    // Scroll-Anchoring den Feed sonst zwischen zwei Shorts stehen lässt.
    // Sobald der Nutzer selbst scrollt, wird nicht mehr eingegriffen.
    let entrySnapDone = false;
    const entrySnap = () => {
      if (!entrySnapDone) sectionEls[activeIndex]?.scrollIntoView({ behavior: 'instant' });
    };
    const markScrolled = () => {
      entrySnapDone = true;
      entrySnapping = false; // Nutzer übernimmt — Observer sofort scharf
    };
    containerEl?.addEventListener('touchstart', markScrolled, { once: true, passive: true });
    containerEl?.addEventListener('wheel', markScrolled, { once: true, passive: true });
    requestAnimationFrame(() => requestAnimationFrame(entrySnap));
    setTimeout(() => {
      entrySnap();
      entrySnapping = false;
    }, 300);

    // Sichtbares Short bestimmen (Snap-Scrolling)
    const observer = new IntersectionObserver(
      (entries) => {
        // Vollbild-Wechsel: activeIndex einfrieren, sonst springt er wegen der
        // Höhenänderung und das aktive Short unmountet/friert ein.
        if (fsTransitioning || entrySnapping) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const index = sectionEls.indexOf(entry.target as HTMLElement);
            if (index >= 0) activeIndex = index;
          }
        }
      },
      { root: containerEl, threshold: 0.6 },
    );
    for (const el of sectionEls) if (el) observer.observe(el);
    // Neu hinzugeladene Sections nachträglich beobachten
    const mutation = new MutationObserver(() => {
      for (const el of sectionEls) if (el) observer.observe(el);
    });
    if (containerEl) mutation.observe(containerEl, { childList: true });

    const onFs = () => {
      // Observer einfrieren (auch bei Escape/Browser-Exit, nicht nur über den Button).
      fsTransitioning = true;
      const idx = activeIndex;
      feedFullscreen = fullscreenElement() === containerEl;
      // Nach dem Layout-Wechsel aufs aktive Short zurückscrollen + Wiedergabe erzwingen;
      // erst dann den Observer wieder freigeben (Höhe hat sich gesetzt).
      const restore = () => {
        sectionEls[idx]?.scrollIntoView({ behavior: 'instant' });
        resumeSignal++;
      };
      requestAnimationFrame(restore);
      setTimeout(() => {
        restore();
        fsTransitioning = false;
      }, 300);
    };
    // Beide Schreibweisen (Safari feuert je nach Version webkitfullscreenchange);
    // onFs ist idempotent — doppeltes Feuern in modernem Safari ist unschädlich.
    const offFullscreen = onFullscreenChange(document, onFs);

    return () => {
      observer.disconnect();
      mutation.disconnect();
      offFullscreen();
    };
  });
</script>

<svelte:head>
  {#if data.startVideo}
    <title>{data.startVideo.title} — Shorts — {instanceName()}</title>
    <meta property="og:title" content={data.startVideo.title} />
    <meta
      property="og:description"
      content={metaDescription(
        data.startVideo.description,
        t('shorts.shortBy', { handle: data.startVideo.channel.handle }),
      )}
    />
    <meta property="og:type" content="video.other" />
    <meta property="og:site_name" content={instanceName()} />
    <meta property="og:url" content={`${data.origin}/shorts/${data.startVideo.id}`} />
    {#if data.ogImage}
      <meta property="og:image" content={data.ogImage} />
      <!-- Maße mitgeben: sonst rät die Gegenstelle 16:9 und rahmt das hochkante
           Short-Vorschaubild in eine breite Karte -->
      <meta property="og:image:width" content="720" />
      <meta property="og:image:height" content="1280" />
      <meta name="twitter:image" content={data.ogImage} />
    {/if}
    {#if shortCanEmbed && shortEmbedUrl}
      <!-- Einbettbarer Player für Rich-Previews (X/Slack „player"-Card, og:video).
           Hochkant 9:16 — mit 16:9-Werten quetschen Gegenstellen das Video in
           eine breite Karte, übrig bleibt ein Streifen in der Mitte. -->
      <meta property="og:video" content={shortEmbedUrl} />
      <meta property="og:video:url" content={shortEmbedUrl} />
      <meta property="og:video:secure_url" content={shortEmbedUrl} />
      <meta property="og:video:type" content="text/html" />
      <meta property="og:video:width" content="405" />
      <meta property="og:video:height" content="720" />
      {#if data.startVideo.durationSeconds}
        <meta property="og:video:duration" content={String(data.startVideo.durationSeconds)} />
      {/if}
      <meta name="twitter:card" content="player" />
      <meta name="twitter:player" content={shortEmbedUrl} />
      <meta name="twitter:player:width" content="405" />
      <meta name="twitter:player:height" content="720" />
    {:else}
      <meta name="twitter:card" content="summary_large_image" />
    {/if}
    <meta name="twitter:title" content={data.startVideo.title} />
    <meta
      name="twitter:description"
      content={metaDescription(
        data.startVideo.description,
        t('shorts.shortBy', { handle: data.startVideo.channel.handle }),
      )}
    />
    <!-- oEmbed-Discovery: Konsumenten holen sich <iframe> über /api/v1/oembed -->
    <link
      rel="alternate"
      type="application/json+oembed"
      href={`${data.origin}/api/v1/oembed?format=json&url=${encodeURIComponent(
        `${data.origin}/shorts/${data.startVideo.id}`,
      )}`}
      title={data.startVideo.title}
    />
    {#if data.startVideo.visibility === 'public'}
      <!-- Video-Ergebnis in Suchmaschinen (wie auf der Watch-Seite) -->
      <svelte:element this={"script"} type="application/ld+json">{shortLd}</svelte:element>
    {:else}
      <meta name="robots" content="noindex" />
    {/if}
  {:else}
    <title>Shorts — {instanceName()}</title>
  {/if}
</svelte:head>

<svelte:window onpointerdown={markInteracted} bind:innerWidth={viewportWidth} />
<!-- Tasten am document, nicht am window: Die Fokus-Navigation der Fernbedienung
     (tvRemote.ts) hängt am window und lässt vorbehandelte Tasten in Ruhe — ein
     window-Handler liefe je nach Registrierung vor oder nach ihr. -->
<svelte:document onkeydown={onKeydown} onclick={onDocumentClick} />

{#snippet actionRail(video: PublicVideo, index: number, overlay: boolean)}
  <!-- Like -->
  <div class="flex flex-col items-center gap-1">
    <button
      onclick={() => toggleLike(index)}
      class="flex items-center justify-center rounded-full transition-colors {overlay
        ? 'h-10 w-10'
        : 'h-11 w-11'} {myReactions[video.id] === 'like'
        ? 'bg-accent text-white'
        : overlay
          ? 'bg-black/50 text-white backdrop-blur-sm hover:bg-black/70'
          : 'bg-surface-3 hover:bg-line'}"
      aria-label={t('shorts.like')}
    >
      <svg
        class="h-5 w-5"
        viewBox="0 0 24 24"
        fill={myReactions[video.id] === 'like' ? 'currentColor' : 'none'}
        stroke="currentColor"
        stroke-width="1.8"
      >
        <path
          stroke-linejoin="round"
          d="M7 11v9H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3zm0 0 4-7a2.4 2.4 0 0 1 2.5 2.4V10h5.2a2 2 0 0 1 2 2.4l-1.2 6a2 2 0 0 1-2 1.6H7"
        />
      </svg>
    </button>
    <span class="text-xs font-medium {overlay ? 'text-white drop-shadow' : ''}">
      {#if video.likes > 0}<AnimatedCount value={video.likes} />{:else}{t('shorts.like')}{/if}
    </span>
  </div>

  <!-- Kommentare -->
  <div class="flex flex-col items-center gap-1">
    <button
      type="button"
      onclick={() => (commentsOpen = !commentsOpen)}
      class="flex items-center justify-center rounded-full transition-colors {overlay
        ? 'h-10 w-10'
        : 'h-11 w-11'} {commentsOpen && index === activeIndex
        ? 'bg-accent text-white'
        : overlay
          ? 'bg-black/50 text-white backdrop-blur-sm hover:bg-black/70'
          : 'bg-surface-3 hover:bg-line'}"
      aria-label={t('shorts.comments')}
      aria-expanded={commentsOpen && index === activeIndex}
    >
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path stroke-linejoin="round" d="M21 12a8 8 0 0 1-8 8H4l2.5-2.9A8 8 0 1 1 21 12z" />
      </svg>
    </button>
    <span class="text-xs font-medium {overlay ? 'text-white drop-shadow' : ''}">
      {video.commentsCount > 0 ? formatViews(video.commentsCount) : t('shorts.comments')}
    </span>
  </div>

  <!-- Teilen -->
  <div class="flex flex-col items-center gap-1">
    <button
      onclick={() => share(video)}
      class="flex items-center justify-center rounded-full transition-colors {overlay
        ? 'h-10 w-10 bg-black/50 text-white backdrop-blur-sm hover:bg-black/70'
        : 'bg-surface-3 hover:bg-line h-11 w-11'}"
      aria-label={t('shorts.share')}
    >
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
        <path
          d="M13.5 9.2V5.4a.7.7 0 0 1 1.2-.5l6.6 6.3a.7.7 0 0 1 0 1l-6.6 6.4a.7.7 0 0 1-1.2-.5v-3.9c-4.5 0-7.6 1.4-10 4.5.8-4.8 3.9-9.1 10-9.5z"
        />
      </svg>
    </button>
    <span class="text-xs font-medium {overlay ? 'text-white drop-shadow' : ''}">
      {t('shorts.share')}
    </span>
  </div>

  <!-- Vollbild — nur in der Desktop-Rail; auf Mobile steckt es im 3-Punkte-Menü -->
  {#if !overlay}
    <div class="flex flex-col items-center gap-1">
      <button
        type="button"
        onclick={toggleFeedFullscreen}
        class="flex items-center justify-center rounded-full transition-colors {overlay
          ? 'h-10 w-10 bg-black/50 text-white backdrop-blur-sm hover:bg-black/70'
          : 'bg-surface-3 hover:bg-line h-11 w-11'}"
        aria-label={feedFullscreen ? t('shorts.exitFullscreen') : t('shorts.fullscreen')}
      >
        <svg
          class="h-5 w-5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          {#if feedFullscreen}
            <path
              d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3m13-5h-3a2 2 0 0 0-2 2v3"
            />
          {:else}
            <path
              d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"
            />
          {/if}
        </svg>
      </button>
      <span class="text-xs font-medium {overlay ? 'text-white drop-shadow' : ''}">
        {t('shorts.fullscreen')}
      </span>
    </div>
  {/if}
{/snippet}

{#if items.length === 0}
  <div class="py-24 text-center text-zinc-400">
    <p class="mb-2 flex items-center justify-center gap-2 font-medium">
      <svg class="text-accent-text h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
        <path d="M13 2 4.5 13.5H11L9.5 22 18 10.5h-6.5z" />
      </svg>
      {t('shorts.emptyTitle')}
    </p>
    <p class="text-sm">
      {t('shorts.emptyHint')}
      <a href="/upload" class="text-accent-text underline">{t('shorts.emptyUploadNow')}</a>.
    </p>
  </div>
{:else}
  <div
    bind:this={containerEl}
    class="bg-surface snap-y snap-mandatory overflow-y-auto scroll-smooth [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden {feedFullscreen
      ? 'm-0 h-full'
      : '-m-4 h-[calc(100dvh-4rem-var(--mt-safe-top)-var(--mt-safe-bottom))] sm:-m-6 sm:h-[calc(100dvh-4.5rem-var(--mt-safe-top))]'}"
  >
    <!-- Hoch/Runter-Navigation (Desktop): INNERHALB des Containers, damit sie auch im
         Vollbild erscheint (fixed richtet sich dort am Vollbild-Element aus). -->
    {#if !commentsOpen}
      <div class="fixed top-1/2 right-6 z-30 hidden -translate-y-1/2 flex-col gap-3 lg:flex">
        <button
          type="button"
          onclick={() => scrollToIndex(activeIndex - 1)}
          disabled={activeIndex === 0}
          aria-label={t('shorts.previous')}
          class="bg-surface-3 hover:bg-line flex h-11 w-11 items-center justify-center rounded-full transition-colors disabled:opacity-30"
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"><path d="m6 15 6-6 6 6" /></svg
          >
        </button>
        <button
          type="button"
          onclick={() => scrollToIndex(activeIndex + 1)}
          disabled={activeIndex >= items.length - 1}
          aria-label={t('shorts.next')}
          class="bg-surface-3 hover:bg-line flex h-11 w-11 items-center justify-center rounded-full transition-colors disabled:opacity-30"
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.2"
            stroke-linecap="round"
            stroke-linejoin="round"><path d="m6 9 6 6 6-6" /></svg
          >
        </button>
      </div>
    {/if}
    {#each items as video, index (video.feedKey)}
      <!-- Fernseher: Nur das aktive Short ist per Fernbedienung erreichbar
           (data-tv-skip) — sonst wanderte der Fokus in die Nachbar-Shorts. -->
      <section
        bind:this={sectionEls[index]}
        data-active-short={index === activeIndex ? '' : undefined}
        data-tv-skip={index === activeIndex ? undefined : ''}
        class="relative flex h-full snap-start snap-always items-center justify-center py-3 max-sm:py-0"
      >
        <div
          class="relative h-full max-w-full {feedFullscreen
            ? 'max-h-none'
            : commentsOpen && index === activeIndex && isDesktop
              ? 'aspect-[9/16] max-h-[min(860px,calc((100vw_-_46rem)*16/9))]'
              : 'aspect-[9/16] max-h-[860px]'}"
        >
          {#if isPending(video)}
            <div
              class="bg-surface-3 mx-auto flex aspect-[9/16] h-full max-w-full items-center justify-center rounded-2xl px-6 text-center max-sm:rounded-none"
            >
              <VideoProcessingState
                {video}
                onUpdate={(fresh) => updatePending(video.feedKey, fresh)}
              />
            </div>
          {:else if Math.abs(index - activeIndex) <= 1}
            <!-- → vom Video springt in die Aktionsleiste (sie liegt ÜBER dem
                 Video, räumlich also nicht „rechts" davon), ← in die Knöpfe IM
                 Video (Pause/Ton) — beide liegen INNERHALB des Video-Rechtecks
                 und sind damit für die Geometrie unerreichbar. -->
            <div
              class="contents"
              data-tv-right="section[data-active-short] [data-short-rail] button"
              data-tv-left="section[data-active-short] [data-short-controls] button"
            >
              <ShortPlayer
                bind:this={playerEls[index]}
                tvAutofocus={index === activeIndex}
                src={resolveUrl(video.hlsUrl!)}
                fallbackSrc={resolveUrl(video.hlsFallbackUrl ?? null)}
                onSourceFailed={() => video.remote && reportRemoteMediaFailure(video.id)}
                poster={resolveUrl(video.thumbnailUrl)}
                active={index === activeIndex &&
                  !saveOpen &&
                  !reportOpen &&
                  !isGated(video) &&
                  !tvShowsActive}
                castItem={index === activeIndex ? castRefOf(video) : null}
                castBlocked={isGated(video)}
                onCastNext={index < items.length - 1 ? () => scrollToIndex(index + 1) : undefined}
                onCastPrevious={index > 0 ? () => scrollToIndex(index - 1) : undefined}
                {resumeSignal}
                fillHeight
                onDoubleTap={() => likeFromDoubleTap(index)}
                onPlayback={(info) => playback.set(video.id, info)}
                bind:muted={feedMuted}
                bind:volume={feedVolume}
              />
            </div>
            {#if isGated(video) && video.sensitiveType}
              <SensitiveGate
                type={video.sensitiveType}
                onConfirm={() => sensitiveConfirmed.add(video.id)}
              />
            {/if}
          {:else}
            <div
              class="bg-surface-3 mx-auto aspect-[9/16] h-full max-w-full rounded-2xl max-sm:rounded-none"
            >
              {#if video.thumbnailUrl}
                <img
                  src={resolveUrl(video.thumbnailUrl)}
                  alt={video.title}
                  class="h-full w-full rounded-2xl object-cover max-sm:rounded-none"
                />
              {/if}
            </div>
          {/if}

          <!-- Mobil ersetzt der Feed die Topbar (Layout blendet sie aus) —
               Zurück-Pfeil im Video-Container (gleiches Bezugssystem wie
               Play/Mute und ⋯: schrumpft das Video, wandern alle gemeinsam) -->
          {#if index === activeIndex}
            <button
              type="button"
              onclick={() => (history.length > 1 ? history.back() : void goto('/'))}
              aria-label={t('shorts.back')}
              class="absolute top-3 left-3 z-20 flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm sm:hidden"
            >
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"><path d="M19 12H5m0 0 7 7m-7-7 7-7" /></svg
              >
            </button>
          {/if}
          <!-- 3-Punkte-Menü oben rechts. Kein safe-top-Zuschlag mehr: der Feed
               beginnt seit dem Statusleisten-Balken ohnehin erst darunter —
               der Zuschlag hing die Icons auf randlosen Geräten doppelt tief. -->
          <div
            class="absolute top-3 right-3 z-20"
            data-short-menu
            data-tv-left="section[data-active-short] [data-short-controls] button"
            data-tv-right="section[data-active-short] [data-short-rail] button"
          >
            <button
              type="button"
              onclick={() => (menuOpenId = menuOpenId === video.id ? null : video.id)}
              class="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm transition-colors hover:bg-black/70"
              aria-label={t('shorts.moreOptions')}
              aria-expanded={menuOpenId === video.id}
            >
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="12" cy="5.5" r="1.7" />
                <circle cx="12" cy="12" r="1.7" />
                <circle cx="12" cy="18.5" r="1.7" />
              </svg>
            </button>
            {#if menuOpenId === video.id}
              <div
                data-tv-trap
                transition:fly={{ y: -6, duration: 150, easing: quintOut }}
                class="border-line bg-surface-2/95 absolute right-0 mt-2 w-60 rounded-xl border p-1.5 shadow-xl backdrop-blur"
              >
                <!-- Eigener Short: direkt in den Studio-Editor -->
                {#if !video.remote && canEditChannel(video.channel.id)}
                  <a
                    href="/studio/videos/{video.id}"
                    onclick={() => (menuOpenId = null)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                  >
                    <svg
                      class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3z" />
                      <path d="M14.5 7.5 16.5 9.5" />
                    </svg>
                    {t('card.edit')}
                  </a>
                {/if}
                <!-- Auf dem Fernseher abspielen (nur wenn es einen gibt) -->
                {#if canCast}
                  <button
                    type="button"
                    onclick={() => castShort(video)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                  >
                    <CastIcon
                      connected={cast.session !== null}
                      class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                    />
                    {cast.session
                      ? t('cast.playOnTv', { name: cast.session.name })
                      : t('cast.button')}
                  </button>
                {/if}
                <!-- Vollbild nur im Menü auf Mobile (Desktop hat den Rail-Button) -->
                <button
                  type="button"
                  onclick={() => {
                    menuOpenId = null;
                    toggleFeedFullscreen();
                  }}
                  class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm lg:hidden"
                >
                  <svg
                    class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path
                      d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"
                    />
                  </svg>
                  {feedFullscreen ? t('shorts.exitFullscreen') : t('shorts.fullscreen')}
                </button>
                <button
                  type="button"
                  onclick={() => {
                    menuOpenId = null;
                    descSheetDeltaY = 0;
                    descriptionOpenId = video.id;
                  }}
                  class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                >
                  <svg
                    class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="12" cy="12" r="9" />
                    <path stroke-linecap="round" d="M12 11v5m0-8h.01" />
                  </svg>
                  {t('shorts.description')}
                </button>
                {#if !video.remote}
                  <button
                    type="button"
                    onclick={() => openSave(video)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                  >
                    <svg
                      class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                    >
                      <path
                        stroke-linejoin="round"
                        d="M7 3.5h10a1 1 0 0 1 1 1V21l-6-3.8L6 21V4.5a1 1 0 0 1 1-1z"
                      />
                    </svg>
                    {t('shorts.saveToPlaylist')}
                  </button>
                {/if}
                {#if video.downloadable}
                  <a
                    href={downloadUrl(video.id)}
                    download
                    onclick={() => (menuOpenId = null)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                  >
                    <svg
                      class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"
                      />
                    </svg>
                    {t('shorts.download')}
                  </a>
                {/if}
                {#if !video.remote}
                  <button
                    type="button"
                    onclick={() => openReport(video)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                  >
                    <svg
                      class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                    >
                      <path
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        d="M5 21V4m0 0h11l-1.5 3.5L16 11H5"
                      />
                    </svg>
                    {t('shorts.report')}
                  </button>
                {/if}
                {#if data.user}
                  <button
                    type="button"
                    onclick={() => void blockChannelOf(video)}
                    class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-red-400"
                  >
                    <svg
                      class="h-4.5 w-4.5 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <path stroke-linecap="round" d="M5.6 5.6l12.8 12.8" />
                    </svg>
                    {t('channel.block')}
                  </button>
                {/if}
                {#if data.user && !video.remote && (video.category || video.tags.length > 0)}
                  <div class="border-line my-1 border-t"></div>
                  {#if video.category}
                    <button
                      type="button"
                      onclick={() => hideCategory(video)}
                      class="hover:bg-surface-3 flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm"
                    >
                      <svg
                        class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      >
                        <path
                          d="M9.9 4.24A9.1 9.1 0 0 1 12 4c7 0 10 8 10 8a18 18 0 0 1-2.16 3.19M6.6 6.6A18 18 0 0 0 2 12s3 8 10 8a9 9 0 0 0 5.4-1.6M1 1l22 22M9.9 9.9a3 3 0 0 0 4.2 4.2"
                        />
                      </svg>
                      <span class="min-w-0 truncate"
                        >{t('shorts.hideCategory', { name: categoryName(video.category) })}</span
                      >
                    </button>
                  {/if}
                  {#if video.tags.length > 0}
                    <div class="px-3 pt-1.5 pb-1 text-xs text-zinc-500">
                      {t('shorts.hideTagLabel')}
                    </div>
                    <div class="flex flex-wrap gap-1 px-2 pb-1">
                      {#each video.tags as tag (tag)}
                        <button
                          type="button"
                          onclick={() => hideTag(tag)}
                          class="bg-surface-3 hover:bg-line rounded-full px-2 py-0.5 text-xs text-zinc-300 transition-colors"
                        >
                          #{tag}
                        </button>
                      {/each}
                    </div>
                  {/if}
                {/if}
              </div>
            {/if}
          </div>

          <!-- Beschreibung: am Desktop In-Card-Overlay (Rail liegt außen, kein
               Überlappen); mobil übernimmt das Bottom-Sheet unten -->
          {#if descriptionOpenId === video.id}
            <div
              transition:fly={{ y: 24, duration: 200, easing: quintOut }}
              class="border-line bg-surface-2/95 absolute inset-x-2 bottom-2 z-10 hidden max-h-[70%] flex-col overflow-hidden rounded-xl border shadow-xl backdrop-blur lg:flex"
            >
              <div class="border-line flex items-start justify-between gap-3 border-b px-4 py-3">
                <h3 class="min-w-0 text-sm font-bold break-words">{video.title}</h3>
                <button
                  type="button"
                  onclick={() => (descriptionOpenId = null)}
                  class="hover:bg-surface-3 -m-1 shrink-0 rounded-full p-1 text-zinc-400 transition-colors hover:text-zinc-100"
                  aria-label={t('shorts.closeDescription')}
                >
                  <svg
                    class="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              </div>
              <div class="overflow-y-auto px-4 py-3">
                {#if video.description}
                  <p
                    class="text-sm break-words whitespace-pre-wrap text-zinc-300"
                    use:descriptionText={{
                      text: video.description,
                      duration: video.durationSeconds,
                      onSeek: seekDescription,
                    }}
                  ></p>
                {:else}
                  <p class="text-sm text-zinc-500">{t('shorts.noDescription')}</p>
                {/if}
              </div>
            </div>
          {/if}

          <!-- Kontrast-Scrim unten: sichert lesbaren weißen Text (Info + mobile
               Aktionsleiste) auch über hellen Videos, unabhängig von der
               Video-Farbe. -->
          <div
            class="pointer-events-none absolute inset-x-0 bottom-0 h-36 rounded-b-2xl bg-gradient-to-t from-black/70 via-black/25 to-transparent max-sm:rounded-none"
          ></div>

          <!-- Info-Overlay unten links (Kanal + Abonnieren + Titel, YT-Stil) -->
          <div
            data-short-info
            class="pointer-events-none absolute right-16 bottom-5 left-3 lg:right-3 lg:bottom-6"
          >
            <div class="pointer-events-auto max-w-full lg:max-w-[80%]">
              <div class="mb-1.5 flex items-center gap-2">
                {#if video.remote}
                  <!-- Föderierter Short: Handle ist name@domain → remote-Kanalseite -->
                  <a
                    href="/remote-channel/{video.channel.id}"
                    class="flex min-w-0 items-center gap-2"
                  >
                    <LiveAvatar
                      avatarUrl={video.channel.avatarUrl}
                      name={video.channel.name}
                      live={false}
                      size="h-8 w-8"
                      pill={false}
                    />
                    <span class="truncate text-sm font-semibold text-white drop-shadow">
                      {video.channel.handle}
                    </span>
                  </a>
                {:else}
                  <a
                    href="/channel/@{video.channel.handle}"
                    class="flex min-w-0 items-center gap-2"
                  >
                    <LiveAvatar
                      avatarUrl={video.channel.avatarUrl}
                      name={video.channel.name}
                      live={video.channel.live}
                      size="h-8 w-8"
                      pill={false}
                    />
                    <span class="truncate text-sm font-semibold text-white drop-shadow">
                      @{video.channel.handle}
                    </span>
                  </a>
                  {#if Math.abs(index - activeIndex) <= 1}
                    <SubscribeButton
                      channelId={video.channel.id}
                      loggedIn={data.loggedIn}
                      small
                      iconOnly
                    />
                  {/if}
                {/if}
              </div>
              <p class="line-clamp-2 text-sm text-white drop-shadow">{video.title}</p>
              <p class="mt-0.5 text-xs text-white/70 drop-shadow">
                <AnimatedCount value={video.views} />
                {t('card.viewsLabel')} · {formatRelativeTime(video.publishedAt ?? video.createdAt)}
              </p>
            </div>
          </div>

          <!-- Aktionsleiste als Overlay im Video (mobil/tablet, YT-App-Stil).
               Am Fernseher wird stattdessen die äußere Leiste eingeblendet
               (app.css, html.tv): Dort ist rechts und links reichlich Platz,
               und das Overlay verdeckte nur das Bild. -->
          <div
            class="absolute right-2 bottom-8 z-10 flex flex-col items-center gap-3 lg:hidden"
            data-short-rail="overlay"
            data-tv-left="section[data-active-short] [data-short-player]"
          >
            {@render actionRail(video, index, true)}
          </div>

          <!-- Aktionsleiste rechts NEBEN dem Video (Desktop, YT-Web-Stil).
               Absolut am Video-Container verankert (left-full/bottom-0), damit
               sie IMMER an der Video-Unterkante sitzt — auch wenn die Breite
               (statt max-h) die Videogröße begrenzt. -->
          <div
            class="absolute bottom-0 left-full ml-3 hidden flex-col items-center gap-4 lg:flex"
            data-short-rail="outside"
            data-tv-left="section[data-active-short] [data-short-player]"
          >
            {@render actionRail(video, index, false)}
          </div>
        </div>

        <!-- Kommentar-Panel neben dem aktiven Short (Desktop) -->
        {#if commentsOpen && index === activeIndex && isDesktop}
          <div
            transition:fly={{ x: 32, duration: 200, easing: quintOut }}
            class="border-line bg-surface-2 ml-24 hidden h-full max-h-[860px] w-[400px] shrink-0 flex-col overflow-hidden rounded-2xl border lg:flex"
          >
            <div class="border-line flex items-center justify-between border-b px-4 py-3">
              <h2 class="text-base font-bold">{t('shorts.comments')}</h2>
              <button
                type="button"
                onclick={() => (commentsOpen = false)}
                class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
                aria-label={t('shorts.closeComments')}
              >
                <svg
                  class="h-4 w-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
            <div class="min-w-0 flex-1 overflow-y-auto px-4 pb-4 [&>section]:mt-2">
              {#if video.remote}
                <RemoteCommentSection
                  remoteVideoId={video.id}
                  user={data.user}
                  initialTotal={video.commentsCount}
                  domain={video.channel.handle.split('@').pop() ?? ''}
                />
              {:else}
                <CommentSection
                  videoId={video.id}
                  user={data.user}
                  initialTotal={video.commentsCount}
                  highlightCommentId={video.id === activeVideo?.id ? highlightCommentId : null}
                />
              {/if}
            </div>
          </div>
        {/if}
      </section>
    {/each}
  </div>

  <!-- Kommentare als Bottom-Sheet (mobil) -->
  {#if commentsOpen && !isDesktop && activeVideo}
    <button
      type="button"
      transition:fade={{ duration: 150 }}
      onclick={() => (commentsOpen = false)}
      class="fixed inset-0 z-[45] cursor-default bg-black/60 lg:hidden"
      aria-label={t('shorts.closeComments')}
      tabindex="-1"
    ></button>
    <div
      data-tv-trap
      transition:fly={{ y: '100%', duration: 200, easing: quintOut }}
      class="border-line bg-surface-2 fixed inset-x-0 bottom-0 z-50 flex h-[65dvh] flex-col rounded-t-2xl border-t shadow-2xl lg:hidden {commentsSheetDragging
        ? ''
        : 'transition-transform duration-200'}"
      style={commentsSheetDeltaY ? `transform: translateY(${commentsSheetDeltaY}px)` : ''}
    >
      <!-- Griff-Zone zum Wischen nach unten (schließt) -->
      <div
        class="shrink-0 touch-none cursor-grab pt-3 pb-1 active:cursor-grabbing"
        aria-hidden="true"
        onpointerdown={onCommentsSheetPointerDown}
        onpointermove={onCommentsSheetPointerMove}
        onpointerup={onCommentsSheetPointerEnd}
        onpointercancel={onCommentsSheetPointerEnd}
      >
        <div class="bg-line mx-auto h-1.5 w-12 rounded-full"></div>
      </div>
      <div class="border-line flex items-center justify-between border-b px-4 pt-1 pb-3">
        <h2 class="text-base font-bold">{t('shorts.comments')}</h2>
        <button
          type="button"
          onclick={() => (commentsOpen = false)}
          class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
          aria-label={t('shorts.closeComments')}
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div class="min-w-0 flex-1 overflow-y-auto px-4 pb-4 [&>section]:mt-2">
        {#if activeVideo.remote}
          <RemoteCommentSection
            remoteVideoId={activeVideo.id}
            user={data.user}
            initialTotal={activeVideo.commentsCount}
            domain={activeVideo.channel.handle.split('@').pop() ?? ''}
          />
        {:else}
          <CommentSection
            videoId={activeVideo.id}
            user={data.user}
            initialTotal={activeVideo.commentsCount}
            {highlightCommentId}
          />
        {/if}
      </div>
    </div>
  {/if}
{/if}

<!-- Beschreibung als Bottom-Sheet (nur mobil; Desktop nutzt das In-Card-Overlay).
     Schließen per Wisch nach unten, Backdrop-Klick, X-Button oder Escape. -->
{#if descriptionVideo}
  <div class="lg:hidden">
    <button
      type="button"
      transition:fade={{ duration: 150 }}
      onclick={() => (descriptionOpenId = null)}
      class="fixed inset-0 z-[45] cursor-default bg-black/60"
      aria-label={t('shorts.closeDescription')}
      tabindex="-1"
    ></button>
    <div
      transition:fly={{ y: '100%', duration: 200, easing: quintOut }}
      role="dialog"
      aria-modal="true"
      aria-label={t('shorts.description')}
      class="border-line bg-surface-2 fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] flex-col rounded-t-2xl border-t pb-[env(safe-area-inset-bottom)] shadow-2xl {descSheetDragging
        ? ''
        : 'transition-transform duration-200'}"
      style="transform: translateY({descSheetDeltaY}px)"
    >
      <!-- Griff-Zone zum Wischen (nur Handle, aria-hidden); Tastatur: Escape/Backdrop -->
      <div
        class="shrink-0 touch-none cursor-grab pt-3 pb-2 active:cursor-grabbing"
        aria-hidden="true"
        onpointerdown={onDescSheetPointerDown}
        onpointermove={onDescSheetPointerMove}
        onpointerup={onDescSheetPointerEnd}
        onpointercancel={onDescSheetPointerEnd}
      >
        <div class="bg-line mx-auto h-1.5 w-12 rounded-full"></div>
      </div>
      <div class="border-line shrink-0 border-b px-4 pb-3">
        <h2 class="text-base font-bold break-words">{descriptionVideo.title}</h2>
        <p class="mt-1 text-xs text-zinc-400">
          <AnimatedCount value={descriptionVideo.views} />
          {t('card.viewsLabel')} · {formatRelativeTime(
            descriptionVideo.publishedAt ?? descriptionVideo.createdAt,
          )}
        </p>
      </div>
      <div class="overflow-y-auto px-4 py-4">
        {#if descriptionVideo.description}
          <p
            class="text-sm break-words whitespace-pre-wrap text-zinc-300"
            use:descriptionText={{
              text: descriptionVideo.description,
              duration: descriptionVideo.durationSeconds,
              onSeek: seekDescription,
            }}
          ></p>
        {:else}
          <p class="text-sm text-zinc-500">{t('shorts.noDescription')}</p>
        {/if}
      </div>
    </div>
  </div>
{/if}

{#if reportVideoId !== null}
  <ReportDialog videoId={reportVideoId} bind:open={reportOpen} label="Short" />
{/if}
{#if saveVideoId !== null}
  <SaveToPlaylistDialog videoId={saveVideoId} bind:open={saveOpen} />
{/if}
