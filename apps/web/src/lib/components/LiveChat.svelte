<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { tick } from 'svelte';
  import { resolveUrl, wsUrl } from '#lib/api.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { chatText, emojiUrl } from '#lib/emoji.ts';
  import { loadEmotes, type Emote } from '#lib/emotes.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { formatClockTime, formatDayLabel, formatExactDateTime, startOfDay } from '#lib/format.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import CommentActionMenu from '#lib/components/CommentActionMenu.svelte';
  import EmojiPicker from '#lib/components/EmojiPicker.svelte';
  import MentionTextarea, { type MentionCandidate } from '#lib/components/MentionTextarea.svelte';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import { pressMenu, type PressMenuEvent } from '#lib/pressMenu.ts';
  import type { ChatMember, ChatMessage, ChatRole, ChatWhisper } from '@meshtube/shared';
  import { chatReactionEmojis } from '@meshtube/shared/constants';
  import { toast } from '#lib/ui.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  let {
    streamId,
    loggedIn,
    class: className = 'border-line bg-surface-2/40 h-[60vh] rounded-2xl border lg:h-full',
    visible = true,
    channelHandle,
    popout = false,
    onPopout,
    ticket = null,
  }: {
    streamId: string;
    loggedIn: boolean;
    /** Rahmen/Höhe von außen — im Vollbild sitzt das Panel randlos an der Kante. */
    class?: string;
    /**
     * false = nur ausgeblendet (display:none), NICHT ausgehängt: der WebSocket
     * bleibt offen. Beim Wiedereinblenden muss aber ans Ende gescrollt werden —
     * ein unsichtbarer Container hat scrollHeight 0 und verliert die Position.
     */
    visible?: boolean;
    /** Für „Chat in neuem Fenster": Ziel der Popup-URL (/live/@handle/chat). */
    channelHandle?: string;
    /** true = wir SIND das Popup-Fenster → kein weiterer Popout-Eintrag. */
    popout?: boolean;
    /** Meldung ans Elternteil, dass der Chat ausgelagert wurde. */
    onPopout?: () => void;
    /**
     * Wiedergabe-Ticket eines passwortgeschützten Streams: Gäste weisen damit
     * nach, dass sie den Stream sehen dürfen (sonst kein Gäste-Chat).
     */
    ticket?: string | null;
  } = $props();

  type Item =
    | { type: 'msg'; m: ChatMessage }
    | { type: 'sys'; id: string; text: string }
    | { type: 'whisper'; w: ChatWhisper };

  let items = $state<Item[]>([]);
  let connected = $state(false);
  let canModerate = $state(false);
  let slowMode = $state(0);
  let draft = $state('');
  let listEl = $state<HTMLDivElement>();
  let atBottom = $state(true);
  let newCount = $state(0);
  let showModTools = $state(false);
  let pinned = $state<ChatMessage | null>(null);
  let inputEl = $state<HTMLTextAreaElement>();
  let myUserId = $state<string | null>(null);

  // ── Gäste-Chat (im Live-Dashboard eingeschaltet) ───────────────────
  // Ohne Konto mit selbst gewähltem Namen. Der Server stellt beim ersten Mal
  // einen Token aus; gemerkt wird er pro Browser (wie die Anzeige-Einstellungen),
  // damit ein Neuladen denselben Gast fortsetzt — und eine Sperre auch.
  const GUEST_KEY = 'mt_chat_guest';
  function storedGuest(): { token: string; name: string } | null {
    try {
      const parsed = JSON.parse(localStorage.getItem(GUEST_KEY) ?? 'null') as {
        token?: unknown;
        name?: unknown;
      } | null;
      if (typeof parsed?.token === 'string' && typeof parsed.name === 'string') {
        return { token: parsed.token, name: parsed.name };
      }
    } catch {
      /* SSR oder localStorage gesperrt */
    }
    return null;
  }
  function storeGuest(value: { token: string; name: string }) {
    try {
      localStorage.setItem(GUEST_KEY, JSON.stringify(value));
    } catch {
      /* localStorage nicht verfügbar — dann gilt der Name nur bis zum Neuladen */
    }
  }
  let anonymousChat = $state(false);
  /** gesetzt = als Gast angemeldet (der Server hat den Namen angenommen) */
  let guestName = $state<string | null>(null);
  let guestDraft = $state(storedGuest()?.name ?? '');
  let editingGuest = $state(false);
  const canWrite = $derived(loggedIn || guestName !== null);

  function joinAsGuest(name: string) {
    wsSend({ type: 'guest', name, token: storedGuest()?.token ?? null, ticket });
  }

  function submitGuest(event: SubmitEvent) {
    event.preventDefault();
    const name = guestDraft.trim();
    if (name.length >= 2) joinAsGuest(name);
  }

  // ── Anzeige-Einstellungen (wie bei YouTube: pro Browser, nicht pro Konto) ──
  const PREF_KEY = 'mt_chat_prefs';
  function loadPrefs(): { timestamps: boolean; reactions: boolean } {
    try {
      const raw = localStorage.getItem(PREF_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<{ timestamps: boolean; reactions: boolean }>;
        return { timestamps: parsed.timestamps === true, reactions: parsed.reactions !== false };
      }
    } catch {
      /* SSR oder localStorage gesperrt */
    }
    // Zeitstempel sind standardmäßig aus — wer sie will, schaltet sie im ⋮-Menü ein.
    return { timestamps: false, reactions: true };
  }
  const prefs = loadPrefs();
  let showTimestamps = $state(prefs.timestamps);
  let showReactions = $state(prefs.reactions);
  let settingsOpen = $state(false);
  function savePrefs() {
    try {
      localStorage.setItem(
        PREF_KEY,
        JSON.stringify({ timestamps: showTimestamps, reactions: showReactions }),
      );
    } catch {
      /* localStorage nicht verfügbar */
    }
  }

  // ── Memberliste (Twitch-Stil) ──────────────────────────────────────
  let showMembers = $state(false);
  let members = $state<ChatMember[]>([]);
  let memberTotal = $state(0);
  let membersTruncated = $state(false);

  const memberGroups = $derived.by(() => {
    const groups: { key: MessageKey; role: ChatRole; list: ChatMember[] }[] = [
      { key: 'chat.roleStreamer', role: 'streamer', list: [] },
      { key: 'topbar.roleAdmin', role: 'admin', list: [] },
      { key: 'chat.groupModerators', role: 'moderator', list: [] },
      { key: 'chat.groupViewers', role: 'user', list: [] },
    ];
    for (const member of members) {
      groups.find((g) => g.role === member.role)?.list.push(member);
    }
    return groups.filter((g) => g.list.length > 0);
  });

  // Memberliste im Takt auffrischen, solange das Panel offen ist. Kein Push vom
  // Server: bei tausenden Zuschauern wäre ein Broadcast pro Beitritt/Abgang der
  // teuerste Teil des Chats — ein Poll alle 15 s reicht für eine Anwesenheitsliste.
  $effect(() => {
    if (!showMembers) return;
    wsSend({ type: 'members' });
    return pollWhileVisible(() => wsSend({ type: 'members' }), 15000);
  });

  // ── Flüstern ───────────────────────────────────────────────────────
  // Ziel gesetzt ⇒ die Eingabe schickt privat statt in den Chat.
  let whisperTarget = $state<{ userId: string; displayName: string } | null>(null);

  function startWhisper(member: { userId: string; displayName: string }) {
    whisperTarget = { userId: member.userId, displayName: member.displayName };
    showMembers = false;
    inputEl?.focus();
  }

  // ── Reaktionen ─────────────────────────────────────────────────────
  let reactionPickerFor = $state<string | null>(null);

  function react(messageId: string, emoji: string) {
    reactionPickerFor = null;
    // Getrennt (Reconnect läuft): nichts markieren, was nie beim Server ankam
    if (!wsSend({ type: 'react', messageId, emoji })) return;
    // Eigene Markierung sofort umschalten (der Server schickt nur die ZAHLEN
    // zurück, nicht „wer" — ohne das bliebe der eigene Klick unsichtbar).
    items = items.map((i) => {
      if (i.type !== 'msg' || i.m.id !== messageId) return i;
      const mine = i.m.myReaction === emoji ? null : emoji;
      return { type: 'msg', m: { ...i.m, myReaction: mine } };
    });
  }

  /** Stabiler {#each}-Schlüssel. Flüstern und Nachrichten leben in getrennten
   *  Tabellen — ihre IDs könnten sich sonst theoretisch überschneiden. */
  function itemKey(item: Item): string {
    if (item.type === 'msg') return `m${item.m.id}`;
    if (item.type === 'whisper') return `w${item.w.id}`;
    return `s${item.id}`;
  }

  /** Zeitstempel eines Eintrags — für das Einsortieren der Flüster-Historie. */
  function itemTime(item: Item): number {
    if (item.type === 'msg') return item.m.createdAt;
    if (item.type === 'whisper') return item.w.createdAt;
    return Number.MAX_SAFE_INTEGER; // Systemzeilen bleiben, wo sie sind
  }

  /**
   * Tages-Trenner (wie im Messenger): Schlüssel des ersten Eintrags eines Tages →
   * Beschriftung. Die Zeitstempel je Zeile sind standardmäßig aus — ohne den
   * Trenner sähe ein Verlauf, der über Mitternacht oder aus dem letzten Stream
   * herüberreicht, wie ein einziges Gespräch aus. Vor dem allerersten Eintrag
   * nur, wenn er NICHT von heute ist: Ein Chat, der heute begann, braucht keine
   * Überschrift. Systemzeilen tragen keine Zeit und lösen nie einen Trenner aus.
   */
  const daySeparators = $derived.by<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    const now = Date.now();
    let day = startOfDay(now);
    for (const item of items) {
      if (item.type === 'sys') continue;
      const itemDay = startOfDay(itemTime(item));
      if (itemDay !== day) {
        day = itemDay;
        out[itemKey(item)] = formatDayLabel(itemDay, now);
      }
    }
    return out;
  });

  /** Reaktionen einer Nachricht als stabil sortierte Paare (häufigste zuerst). */
  function reactionEntries(m: ChatMessage): [string, number][] {
    return Object.entries(m.reactions ?? {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  // ── Chat in eigenem Fenster ────────────────────────────────────────
  function openPopout() {
    if (!channelHandle) return;
    const url = `/live/@${channelHandle}/chat`;
    window.open(url, `mt-chat-${streamId}`, 'width=420,height=720,menubar=no,toolbar=no');
    settingsOpen = false;
    onPopout?.();
  }

  // Instanz-Emotes laden (Registry für chatText) + Picker
  let emotes = $state<Emote[]>([]);
  let emoteVersion = $state(0);
  let emotePickerOpen = $state(false);
  void loadEmotes().then((list) => {
    emotes = list;
    // erzwingt Neu-Render der bereits angezeigten History mit Emotes — ohne
    // Emotes auf der Instanz gibt es nichts nachzuzeichnen
    if (list.length > 0) emoteVersion++;
  });

  function insertEmote(code: string) {
    draft = draft ? `${draft.replace(/\s*$/, ' ')}:${code}: ` : `:${code}: `;
    emotePickerOpen = false;
    inputEl?.focus();
  }

  // @-Erwähnungs-Vorschläge: bisherige Chatter (Name + Farbe)
  const mentionCandidates = $derived.by<MentionCandidate[]>(() => {
    const seen: Record<string, boolean> = {};
    const out: MentionCandidate[] = [];
    for (const item of items) {
      if (item.type === 'msg' && !seen[item.m.displayName]) {
        seen[item.m.displayName] = true;
        out.push({ name: item.m.displayName, color: item.m.color });
      }
    }
    return out;
  });

  function sendDraft() {
    const text = draft.trim();
    if (!text) return;
    const payload = whisperTarget
      ? { type: 'whisper', toUserId: whisperTarget.userId, text }
      : { type: 'send', text };
    if (wsSend(payload)) draft = '';
  }

  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempts = 0;
  let generation = 0;
  let sysCounter = 0;
  // Was über die laufende Verbindung VOR dem Verlauf ankommt: Der Server meldet
  // den Zuschauer im Hub an und lädt erst danach den Verlauf. Der Verlauf
  // ersetzt die Liste — ohne diese Merkliste ginge eine Nachricht aus genau
  // diesem Fenster verloren. Nur die Schlüssel: Übernommen wird die AKTUELLE
  // Fassung aus `items` (inzwischen gelöscht → fehlt, Reaktionen → neu).
  let beforeHistory: Record<string, true> | null = null;

  const TIMEOUTS: { labelKey: MessageKey; seconds: number }[] = [
    { labelKey: 'chat.timeout1m', seconds: 60 },
    { labelKey: 'chat.timeout10m', seconds: 600 },
    { labelKey: 'chat.timeout1h', seconds: 3600 },
    { labelKey: 'chat.timeout24h', seconds: 86400 },
  ];

  function scrollToBottom() {
    if (listEl) listEl.scrollTop = listEl.scrollHeight;
  }

  /**
   * Neue Nachricht: weich nachrücken wie bei Twitch/Kick statt zu springen.
   * Hart bleibt es, wenn der Nutzer Bewegung reduziert haben will oder der
   * Rückstand größer als eine Chathöhe ist (Tab war im Hintergrund, Schwall an
   * Nachrichten) — dem hinterherzugleiten hieße, sekundenlang nicht am Ende zu sein.
   */
  function followNewItem() {
    if (!listEl) return;
    const behind = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
    if (
      behind <= 0 ||
      behind > listEl.clientHeight ||
      document.hidden ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      scrollToBottom();
      return;
    }
    listEl.scrollTo({ top: listEl.scrollHeight, behavior: 'smooth' });
  }

  // Während des weichen Nachrückens liegt die Liste kurz NICHT am Ende. Ob jemand
  // hochgescrollt hat, entscheidet deshalb nur eine echte Eingabe (Rad, Finger,
  // Scrollbalken, Tasten) — sonst hielte der Chat nach jeder hohen Nachricht an,
  // weil das eigene Gleiten wie Wegscrollen aussähe.
  let userScrollAt = 0;
  let pointerHeld = false;
  $effect(() => {
    const el = listEl;
    if (!el) return;
    const touched = () => (userScrollAt = Date.now());
    const down = () => {
      pointerHeld = true;
      touched();
    };
    const up = () => {
      pointerHeld = false;
      touched(); // der Schwung nach dem Loslassen gehört noch zur Geste
    };
    const passive = { passive: true };
    el.addEventListener('wheel', touched, passive);
    el.addEventListener('touchmove', touched, passive);
    el.addEventListener('keydown', touched);
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('wheel', touched);
      el.removeEventListener('touchmove', touched);
      el.removeEventListener('keydown', touched);
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  });

  // Wieder eingeblendet → ans Ende springen (siehe `visible`-Prop). `atBottom`
  // wird bewusst erst im tick-Callback gelesen, damit der Effekt nicht bei jeder
  // Scroll-Bewegung neu läuft und den Nutzer nach unten reißt.
  $effect(() => {
    if (!visible) return;
    void tick().then(() => {
      if (atBottom) scrollToBottom();
    });
  });

  // Bildschirmtastatur oder Emoji-Auswahl gehen auf: Die Liste wird niedriger,
  // das Ende rutschte sonst unter den Rand.
  $effect(() => {
    const el = listEl;
    if (!el) return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight < height && atBottom) scrollToBottom();
      height = el.clientHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  function pushItem(item: Item) {
    if (beforeHistory) beforeHistory[itemKey(item)] = true;
    items.push(item);
    if (items.length > 250) items.splice(0, items.length - 250);
    // Eigene Nachricht (Text, Emoji, Flüstern): immer hin, auch wenn man gerade
    // weiter oben las — sonst verschwindet das Gesendete unter dem Rand.
    const own =
      myUserId !== null &&
      ((item.type === 'msg' && item.m.userId === myUserId) ||
        (item.type === 'whisper' && item.w.fromUserId === myUserId));
    if (own) {
      atBottom = true;
      newCount = 0;
      userScrollAt = 0; // das Scrollen von eben darf das Nachrücken nicht wieder anhalten
    }
    if (atBottom) void tick().then(followNewItem);
    else newCount++;
  }

  function handleEvent(ev: Record<string, unknown>) {
    switch (ev.type) {
      case 'history': {
        const history = (ev.messages as ChatMessage[]).map((m): Item => ({ type: 'msg', m }));
        const known = new Set(history.map(itemKey));
        const early = beforeHistory;
        const live = early ? items.filter((i) => early[itemKey(i)] && !known.has(itemKey(i))) : [];
        items = [...history, ...live];
        beforeHistory = null;
        // Nach einem Reconnect bleibt, wer gerade weiter oben liest, dort
        if (atBottom) void tick().then(scrollToBottom);
        break;
      }
      case 'welcome': {
        canModerate = ev.canModerate === true;
        slowMode = typeof ev.slowMode === 'number' ? ev.slowMode : 0;
        myUserId = typeof ev.userId === 'string' ? ev.userId : null;
        anonymousChat = ev.anonymousChat === true;
        // Der Server hat angenommen — der nächste Abbruch beginnt wieder kurz
        reconnectAttempts = 0;
        // Offene Memberliste nach einem Reconnect sofort auffrischen
        if (showMembers) wsSend({ type: 'members' });
        // Jede Verbindung beginnt ohne Gast — ein gemerkter Name setzt still
        // fort (auch nach einem Reconnect).
        guestName = null;
        const stored = !loggedIn && anonymousChat ? storedGuest() : null;
        if (stored) joinAsGuest(stored.name);
        break;
      }
      case 'guest': {
        guestName = String(ev.name ?? '');
        myUserId = typeof ev.userId === 'string' ? ev.userId : null;
        editingGuest = false;
        // Den Token gibt es nur bei der Neuausstellung; sonst gilt der gemerkte
        const token = typeof ev.token === 'string' ? ev.token : storedGuest()?.token;
        if (token) storeGuest({ token, name: guestName });
        break;
      }
      case 'settings':
        // Gäste-Chat im Dashboard umgeschaltet — gilt sofort, ohne Neuladen
        anonymousChat = ev.anonymousChat === true;
        if (!anonymousChat) {
          guestName = null;
          editingGuest = false;
        } else if (!loggedIn && guestName === null) {
          const stored = storedGuest();
          if (stored) joinAsGuest(stored.name);
        }
        break;
      case 'message':
        pushItem({ type: 'msg', m: ev.message as ChatMessage });
        break;
      case 'message_deleted':
        items = items.filter((i) => !(i.type === 'msg' && i.m.id === ev.id));
        break;
      case 'purge':
        items = items.filter((i) => !(i.type === 'msg' && i.m.userId === ev.userId));
        break;
      case 'cleared':
        // Flüster-Nachrichten sind privat und gehören keinem Chatverlauf an —
        // ein „Chat leeren" (Mod-Aktion wie Streamende) darf sie nicht mitnehmen.
        items = items.filter((i) => i.type === 'whisper');
        break;
      case 'role':
        // Ernennung/Absetzung wirkt sofort — ohne das erschienen (bzw.
        // verschwänden) die Mod-Werkzeuge erst nach einem Neuladen.
        if (ev.streamId === streamId) {
          canModerate = ev.canModerate === true;
          if (!canModerate) showModTools = false;
          if (showMembers) wsSend({ type: 'members' });
        }
        break;
      case 'members':
        members = (ev.members as ChatMember[]) ?? [];
        memberTotal = typeof ev.total === 'number' ? ev.total : members.length;
        membersTruncated = ev.truncated === true;
        break;
      case 'member_count':
        // Beim Beitritt nur die Zahl fürs Abzeichen — die Liste selbst kommt
        // erst, wenn das Panel aufgeht
        if (typeof ev.total === 'number') memberTotal = ev.total;
        break;
      case 'whisper':
        pushItem({ type: 'whisper', w: ev.message as ChatWhisper });
        break;
      case 'whispers': {
        // Beim Verbinden: bisherige private Unterhaltungen wieder einreihen —
        // chronologisch VOR den Live-Nachrichten, danach nach Zeit sortiert.
        // Ein Flüstern, das während des Ladens schon live kam, steckt auch in
        // dieser Liste: doppelt hieße doppelter {#each}-Schlüssel.
        const known = new Set(items.map(itemKey));
        const restored = ((ev.messages as ChatWhisper[]) ?? [])
          .map((w): Item => ({ type: 'whisper', w }))
          .filter((i) => !known.has(itemKey(i)));
        items = [...restored, ...items].sort((a, b) => itemTime(a) - itemTime(b));
        if (atBottom) void tick().then(scrollToBottom);
        break;
      }
      case 'reactions': {
        // Der Server schickt den fertigen Zählstand — nie selbst hochrechnen,
        // sonst laufen gleichzeitige Klicks auseinander.
        const id = String(ev.messageId ?? '');
        const counts = (ev.reactions as Record<string, number>) ?? {};
        items = items.map((i) =>
          i.type === 'msg' && i.m.id === id ? { type: 'msg', m: { ...i.m, reactions: counts } } : i,
        );
        break;
      }
      case 'system':
        pushItem({ type: 'sys', id: `s${++sysCounter}`, text: systemText(ev) });
        break;
      case 'slowmode':
        slowMode = typeof ev.seconds === 'number' ? ev.seconds : 0;
        break;
      case 'pinned':
        pinned = (ev.message as ChatMessage | null) ?? null;
        break;
      case 'error':
        toast(String(ev.message ?? t('chat.error')), 'error');
        break;
    }
  }

  // /me-Aktionsnachrichten (Twitch-Stil): „/me tanzt" → kursiv ohne „name:"-Präfix
  function actionText(text: string): string | null {
    return text.startsWith('/me ') ? text.slice(4) : null;
  }

  // Systemmeldung in der eigenen Sprache: Der Server schickt `kind` + Namen
  // (Zuschauer eines Chats sprechen verschiedene Sprachen), `text` nur noch
  // als deutsche Fassung für ältere Server.
  function systemText(ev: Record<string, unknown>): string {
    const names = { target: String(ev.target ?? ''), actor: String(ev.actor ?? '') };
    if (ev.kind === 'banned') return t('chat.sysBanned', names);
    if (ev.kind === 'unbanned') return t('chat.sysUnbanned', names);
    if (ev.kind === 'timeout') {
      return t('chat.sysTimeout', { ...names, minutes: Number(ev.minutes ?? 0) });
    }
    return String(ev.text ?? '');
  }

  const messageTime = formatClockTime;
  /** Tooltip beim Hovern: genaues Datum samt Sekunden */
  const exactTime = (ts: number) => formatExactDateTime(ts, { seconds: true });

  // Auf einen Nutzer antworten: @Name in die Eingabe setzen + fokussieren
  function reply(displayName: string) {
    const mention = `@${displayName} `;
    draft = draft ? `${draft.replace(/\s*$/, ' ')}${mention}` : mention;
    inputEl?.focus();
  }

  function connect() {
    const myGen = ++generation;
    reconnectTimer = null;
    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl(`/api/v1/chat/${connectionStreamId}`));
    } catch {
      return;
    }
    ws = socket;
    beforeHistory = {};
    // Jeder Handler prüft, ob SEINE Verbindung noch die aktuelle ist: Ein
    // abgelöster Socket feuert beim Schließen noch error/close (und ggf. letzte
    // Nachrichten). Vorher schloss sein `error` über die gemeinsame Variable
    // den NEUEN Socket, und sein `close` meldete den Chat als getrennt.
    socket.onopen = () => {
      if (myGen === generation) connected = true;
    };
    socket.onmessage = (e) => {
      if (myGen !== generation) return;
      try {
        handleEvent(JSON.parse(e.data as string) as Record<string, unknown>);
      } catch {
        /* defektes Event ignorieren */
      }
    };
    socket.onclose = () => {
      if (myGen !== generation) return;
      connected = false;
      ws = null;
      // Wachsender Abstand (2 s … 30 s, gestreut): Nach einem Server-Neustart
      // kämen sonst alle Zuschauer im selben 2-s-Takt zurück, und einen Stream,
      // den es nicht mehr gibt, fragte jeder offene Tab endlos ab.
      const delay = Math.min(30_000, 2000 * 2 ** reconnectAttempts) * (0.75 + Math.random() * 0.5);
      reconnectAttempts++;
      reconnectTimer = setTimeout(connect, delay);
    };
    socket.onerror = () => socket.close();
  }

  // Die Verbindung hängt NUR am Wert der Stream-ID. Props kommen als Getter:
  // Reicht ein Elternteil `stream.id` durch und ersetzt `stream` regelmäßig
  // (das Live-Dashboard bei jedem Stats-Poll, alle 3 s), liefe der Effekt
  // sonst bei jedem Poll neu — Socket zu, neu verbinden, Verlauf neu laden:
  // Der Chat flackerte und sprang ans Ende. `$derived` meldet nur echte Wechsel.
  const connectionStreamId = $derived(streamId);
  $effect(() => {
    void connectionStreamId;
    reconnectAttempts = 0;
    connect();
    return () => {
      generation++;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      ws?.close();
      ws = null;
      connected = false;
    };
  });

  function wsSend(payload: unknown): boolean {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    sendDraft();
  }

  // ── Moderation ───────────────────────────────────────────────────────
  const modDelete = (id: string) => wsSend({ type: 'delete', id });
  const modTimeout = (userId: string, duration: number) =>
    wsSend({ type: 'timeout', userId, duration });
  const modBan = (userId: string) => wsSend({ type: 'ban', userId });
  const modPin = (id: string) => wsSend({ type: 'pin', id });
  const modUnpin = () => wsSend({ type: 'unpin' });
  const clearChat = () => wsSend({ type: 'clear' });
  const setSlow = (seconds: number) => wsSend({ type: 'slowmode', seconds });

  // ── Kontextmenü je Nachricht (Rechtsklick → Popover, Langdruck → Sheet) ──
  // EIGENE Menü-Instanz statt des globalen ActionMenu aus dem Layout: im
  // Vollbild liegt der Chat im Fullscreen-Element, und was außerhalb davon
  // hängt (also auch ein am <body> gehostetes Menü), zeichnet der Browser nicht.
  let menuOpen = $state(false);
  let menuVariant = $state<PressMenuEvent['variant']>('popover');
  let menuAlign = $state<'left' | 'right'>('left');
  let menuX = $state(0);
  let menuY = $state(0);
  let menuTitle = $state('');
  let menuKey = $state('');
  let menuItems = $state<CommentMenuItem[]>([]);
  let menuLayout = $state<'list' | 'row'>('list');

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('comments.copied'), 'success');
    } catch {
      toast(t('player.copyFailed'), 'error');
    }
  }

  function messageMenuItems(m: ChatMessage): CommentMenuItem[] {
    const items: CommentMenuItem[] = [];
    if (canWrite) {
      items.push({
        key: 'reply',
        icon: 'reply',
        label: t('comments.reply'),
        onSelect: () => reply(m.displayName),
      });
    }
    // Reagieren nur mit Konto (eine Reaktion je Nutzer und Nachricht)
    if (loggedIn) {
      // Auf Touch gibt es kein Hover — die Reaktionsleiste an der Nachricht ist
      // dort unerreichbar. Über dieses Menü (Langdruck) geht es trotzdem.
      if (showReactions) {
        items.push({
          key: 'react',
          icon: 'like',
          label: t('chat.react'),
          onSelect: () => openReactionMenu(m),
        });
      }
    }
    items.push({
      key: 'copy',
      icon: 'copy',
      label: t('comments.copyText'),
      onSelect: () => void copyText(m.text),
    });
    if (canModerate) {
      items.push({
        key: 'delete',
        icon: 'delete',
        danger: true,
        label: t('chat.deleteMessage'),
        onSelect: () => modDelete(m.id),
      });
      items.push(
        pinned?.id === m.id
          ? { key: 'unpin', icon: 'dismiss', label: t('chat.unpin'), onSelect: () => modUnpin() }
          : { key: 'pin', icon: 'pin', label: t('chat.pin'), onSelect: () => modPin(m.id) },
      );
      // Nie gegen sich selbst, und Streamer/Admins sind unantastbar — der
      // Server lehnt beides ab, also gar nicht erst anbieten.
      if (m.userId !== myUserId && m.role !== 'streamer' && m.role !== 'admin') {
        items.push({
          key: 'timeout',
          icon: 'clock',
          label: t('chat.timeout'),
          onSelect: () => openTimeoutMenu(m),
        });
        items.push({
          key: 'ban',
          icon: 'ban',
          danger: true,
          label: t('chat.ban'),
          onSelect: () => modBan(m.userId),
        });
      }
    }
    return items;
  }

  function openMessageMenu(
    event: PressMenuEvent,
    m: ChatMessage,
    align: 'left' | 'right' = 'left',
  ) {
    menuItems = messageMenuItems(m);
    menuLayout = 'list';
    menuTitle = m.displayName;
    menuVariant = event.variant;
    menuAlign = align;
    menuX = event.x;
    menuY = event.y;
    menuKey = m.id;
    menuOpen = true;
  }

  /** 3-Punkte-Button: zweiter Klick auf dieselbe Zeile schließt wieder. */
  function toggleMessageMenu(event: MouseEvent & { currentTarget: HTMLElement }, m: ChatMessage) {
    if (menuOpen && menuKey === m.id) {
      menuOpen = false;
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    openMessageMenu({ variant: 'popover', x: rect.right, y: rect.bottom + 4 }, m, 'right');
  }

  // „Timeout" füllt dieselbe Menü-Instanz mit den Dauer-Presets — Position und
  // Darstellung bleiben, das wirkt wie ein Untermenü. Das Menü schließt sich
  // beim Auswählen selbst; die Zuweisungen landen im selben Flush, es blitzt
  // also nichts auf.
  // Füllt dieselbe Menü-Instanz mit den Reaktions-Emojis (wie openTimeoutMenu
  // mit den Dauer-Presets) — Position und Darstellung bleiben, es wirkt wie ein
  // Untermenü.
  function openReactionMenu(m: ChatMessage) {
    menuItems = chatReactionEmojis.map((emoji) => ({
      key: `react-${emoji}`,
      emoji,
      label: emoji,
      active: m.myReaction === emoji,
      onSelect: () => react(m.id, emoji),
    }));
    menuTitle = t('chat.react');
    menuLayout = 'row';
    menuOpen = true;
  }

  function openTimeoutMenu(m: ChatMessage) {
    menuItems = TIMEOUTS.map((option) => ({
      key: `timeout-${option.seconds}`,
      icon: 'clock' as const,
      label: t(option.labelKey),
      onSelect: () => modTimeout(m.userId, option.seconds),
    }));
    menuTitle = `${t('chat.timeout')} — ${m.displayName}`;
    menuLayout = 'list';
    menuOpen = true;
  }

  function openPinnedMenu(event: PressMenuEvent, m: ChatMessage) {
    const items: CommentMenuItem[] = [
      {
        key: 'copy',
        icon: 'copy',
        label: t('comments.copyText'),
        onSelect: () => void copyText(m.text),
      },
    ];
    if (canModerate) {
      items.push({ key: 'unpin', icon: 'dismiss', label: t('chat.unpin'), onSelect: modUnpin });
    }
    menuItems = items;
    menuLayout = 'list';
    menuTitle = m.displayName;
    menuVariant = event.variant;
    menuAlign = 'left';
    menuX = event.x;
    menuY = event.y;
    menuKey = `pinned-${m.id}`;
    menuOpen = true;
  }

  function onScroll() {
    if (!listEl) return;
    if (listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 48) {
      atBottom = true;
      newCount = 0;
    } else if (pointerHeld || Date.now() - userScrollAt < 1500) {
      atBottom = false;
    }
  }

  function jumpToNew() {
    atBottom = true;
    newCount = 0;
    scrollToBottom();
  }

  // Zurück-Taste (Fernbedienung) schließt die kleinen Aufklapper des Chats,
  // statt die Live-Seite zu verlassen
  $effect(() => {
    if (settingsOpen) return registerDismiss(() => (settingsOpen = false));
  });
  $effect(() => {
    if (emotePickerOpen) return registerDismiss(() => (emotePickerOpen = false));
  });
  $effect(() => {
    if (reactionPickerFor !== null) return registerDismiss(() => (reactionPickerFor = null));
  });

  // Emote-Picker bei Klick außerhalb schließen (das Kontextmenü macht das selbst)
  function onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (emotePickerOpen && !target.closest('[data-emotepicker]')) emotePickerOpen = false;
    if (settingsOpen && !target.closest('[data-chatsettings]')) settingsOpen = false;
    if (reactionPickerFor && !target.closest('[data-reactionpicker]')) reactionPickerFor = null;
  }

  // Badge-Info je Rolle (Krone/Schwert/Schild)
  function badge(role: ChatRole): { titleKey: MessageKey; class: string; path: string } | null {
    if (role === 'streamer')
      return {
        titleKey: 'chat.roleStreamer',
        class: 'text-amber-400',
        path: 'M5 16 3 6l5.5 4L12 4l3.5 6L21 6l-2 10z',
      };
    if (role === 'admin')
      return {
        titleKey: 'topbar.roleAdmin',
        class: 'text-accent-text',
        path: 'M12 3l8 3v5.5c0 4.4-3.2 7.9-8 9.5-4.8-1.6-8-5.1-8-9.5V6z',
      };
    if (role === 'moderator')
      return {
        titleKey: 'topbar.roleModerator',
        class: 'text-emerald-400',
        path: 'M14.5 4.5 20 10l-3 3-1.5-1.5L7 20l-3-3 8.5-8.5L11 7z',
      };
    return null;
  }
</script>

<svelte:document onclick={onDocumentClick} />

<!-- Gäste tragen einen frei gewählten Namen: das Abzeichen unterscheidet sie
     von Konten mit demselben Namen. -->
{#snippet guestBadge()}
  <span
    class="bg-surface-3 mr-1 inline-block rounded px-1 align-[1px] text-[10px] leading-4 font-medium text-zinc-400"
    >{t('chat.guestBadge')}</span
  >
{/snippet}

<div class="flex flex-col {className}">
  <!-- Kopf -->
  <div class="border-line flex items-center gap-2 border-b px-4 py-3">
    <h2 class="text-sm font-semibold">{t('chat.title')}</h2>
    <span
      class="h-2 w-2 rounded-full {connected ? 'bg-emerald-500' : 'bg-zinc-500'}"
      title={connected ? t('chat.connected') : t('chat.disconnected')}
    ></span>
    {#if slowMode > 0}
      <span class="ml-auto rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-400">
        {t('chat.slowModeBadge', { seconds: slowMode })}
      </span>
    {/if}
    <div class="ml-auto flex items-center gap-0.5">
      <!-- Teilnehmer -->
      <button
        onclick={() => (showMembers = !showMembers)}
        class="hover:bg-surface-3 flex items-center gap-1 rounded-md p-1.5 text-zinc-400 {showMembers
          ? 'text-accent-text'
          : ''}"
        aria-label={t('chat.members')}
        use:tooltip={t('chat.members')}
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M17 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M22 20v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"
          />
        </svg>
        {#if memberTotal > 0}
          <span class="text-[11px] tabular-nums">{memberTotal}</span>
        {/if}
      </button>

      {#if canModerate}
        <button
          onclick={() => (showModTools = !showModTools)}
          class="hover:bg-surface-3 rounded-md p-1.5 text-zinc-400"
          aria-label={t('chat.modTools')}
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="12" cy="12" r="3" />
            <path
              d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
            />
          </svg>
        </button>
      {/if}

      <!-- Einstellungen (Zeitstempel/Reaktionen/Popup) -->
      <div data-chatsettings class="relative">
        <button
          onclick={() => (settingsOpen = !settingsOpen)}
          class="hover:bg-surface-3 rounded-md p-1.5 text-zinc-400"
          aria-label={t('chat.settings')}
        >
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="12" cy="5" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="12" cy="19" r="1.6" />
          </svg>
        </button>
        {#if settingsOpen}
          <div
            class="border-line bg-surface-2 absolute top-full right-0 z-30 mt-1 w-60 overflow-hidden rounded-xl border py-1 shadow-xl"
          >
            <button
              onclick={() => {
                showTimestamps = !showTimestamps;
                savePrefs();
              }}
              class="hover:bg-surface-3 flex w-full items-center gap-3 px-3 py-2 text-left text-sm"
            >
              <svg
                class="h-4 w-4 shrink-0 text-zinc-400"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <circle cx="12" cy="12" r="9" />
                <path stroke-linecap="round" d="M12 7v5l3 2" />
              </svg>
              <span class="flex-1">{t('chat.showTimestamps')}</span>
              <span
                class="h-4 w-7 shrink-0 rounded-full transition-colors {showTimestamps
                  ? 'bg-accent'
                  : 'bg-surface-3'}"
              >
                <span
                  class="mt-0.5 block h-3 w-3 rounded-full bg-white transition-transform {showTimestamps
                    ? 'translate-x-3.5'
                    : 'translate-x-0.5'}"
                ></span>
              </span>
            </button>
            <button
              onclick={() => {
                showReactions = !showReactions;
                savePrefs();
              }}
              class="hover:bg-surface-3 flex w-full items-center gap-3 px-3 py-2 text-left text-sm"
            >
              <svg
                class="h-4 w-4 shrink-0 text-zinc-400"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M20.8 6.6a5 5 0 0 0-7.1 0L12 8.3l-1.7-1.7a5 5 0 1 0-7.1 7.1L12 22l8.8-8.3a5 5 0 0 0 0-7.1"
                />
              </svg>
              <span class="flex-1">{t('chat.showReactions')}</span>
              <span
                class="h-4 w-7 shrink-0 rounded-full transition-colors {showReactions
                  ? 'bg-accent'
                  : 'bg-surface-3'}"
              >
                <span
                  class="mt-0.5 block h-3 w-3 rounded-full bg-white transition-transform {showReactions
                    ? 'translate-x-3.5'
                    : 'translate-x-0.5'}"
                ></span>
              </span>
            </button>
            {#if !popout && channelHandle}
              <button
                onclick={openPopout}
                class="hover:bg-surface-3 flex w-full items-center gap-3 px-3 py-2 text-left text-sm"
              >
                <svg
                  class="h-4 w-4 shrink-0 text-zinc-400"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="M7 17 17 7M9 7h8v8" />
                </svg>
                <span class="flex-1">{t('chat.openInWindow')}</span>
              </button>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </div>

  <!-- Teilnehmerliste (Twitch-Stil): nach Rolle gruppiert; Klick erwähnt,
       das Sprechblasen-Symbol flüstert. -->
  {#if showMembers}
    <div class="border-line bg-surface-2/60 max-h-64 overflow-y-auto border-b">
      {#each memberGroups as group (group.role)}
        <div class="border-line/60 border-b last:border-b-0">
          <p
            class="bg-surface-3/40 px-3 py-1.5 text-[11px] font-semibold tracking-wide text-zinc-400 uppercase"
          >
            {t(group.key)} — {group.list.length}
          </p>
          {#each group.list as member (member.userId)}
            <div class="hover:bg-surface-3/40 group/member flex items-center gap-2 px-3 py-1.5">
              <button
                type="button"
                onclick={() => reply(member.displayName)}
                class="flex min-w-0 flex-1 items-center gap-2 text-left text-sm"
                title={t('chat.mentionMember')}
              >
                {#if member.avatarUrl}
                  <img
                    src={resolveUrl(member.avatarUrl)}
                    alt=""
                    class="h-6 w-6 shrink-0 rounded-full object-cover"
                  />
                {:else}
                  <span
                    class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
                    style="background: {member.color}"
                  >
                    {member.displayName.slice(0, 1).toUpperCase()}
                  </span>
                {/if}
                <span class="truncate font-medium" style="color: {member.color}">
                  {member.displayName}
                </span>
              </button>
              {#if loggedIn && member.userId !== myUserId}
                <button
                  type="button"
                  onclick={() => startWhisper(member)}
                  class="shrink-0 rounded p-1 text-zinc-500 opacity-0 group-hover/member:opacity-100 hover:text-zinc-100 focus:opacity-100"
                  aria-label={t('chat.whisperTo', { name: member.displayName })}
                  use:tooltip={t('chat.whisper')}
                >
                  <svg
                    class="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 21l1.9-4.1A8.4 8.4 0 0 1 3 11.5 8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5"
                    />
                  </svg>
                </button>
              {/if}
            </div>
          {/each}
        </div>
      {/each}
      {#if members.length === 0}
        <p class="px-3 py-4 text-center text-sm text-zinc-500">{t('chat.noMembers')}</p>
      {:else if membersTruncated}
        <p class="px-3 py-2 text-center text-[11px] text-zinc-500">
          {t('chat.membersTruncated', { count: memberTotal })}
        </p>
      {/if}
    </div>
  {/if}

  {#if canModerate && showModTools}
    <div class="border-line flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs">
      <span class="text-zinc-400">{t('chat.slowModeLabel')}</span>
      {#each [0, 3, 10, 30, 60, 120] as s (s)}
        <button
          onclick={() => setSlow(s)}
          class="rounded-full px-2 py-0.5 {slowMode === s
            ? 'bg-accent text-white'
            : 'bg-surface-3 hover:bg-surface-3/70'}"
        >
          {s === 0 ? t('chat.slowModeOff') : `${s}s`}
        </button>
      {/each}
      <button onclick={clearChat} class="ml-auto text-red-400 hover:underline">
        {t('chat.clear')}
      </button>
    </div>
  {/if}

  <!-- Angepinnte Nachricht -->
  {#if pinned}
    <div
      class="border-line bg-accent/10 flex items-start gap-2 border-b px-3 py-2 text-[15px] select-none [-webkit-touch-callout:none]"
      use:pressMenu={{ onOpen: (e) => pinned && openPinnedMenu(e, pinned) }}
    >
      <svg
        class="text-accent-text mt-0.5 h-4 w-4 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M9 4h6l-1 6 3 3v2H7v-2l3-3z M12 15v5"
        />
      </svg>
      <div class="min-w-0 flex-1 break-words" use:tooltip={exactTime(pinned.createdAt)}>
        {#if pinned.role === 'guest'}{@render guestBadge()}{/if}
        <span class="font-semibold" style="color: {pinned.color}">{pinned.displayName}</span>
        <span class="text-zinc-500">:</span>
        <span use:chatText={pinned.text}></span>
      </div>
      {#if canModerate}
        <button
          onclick={modUnpin}
          class="shrink-0 rounded p-0.5 text-zinc-400 hover:text-zinc-100"
          aria-label={t('chat.unpin')}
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
      {/if}
    </div>
  {/if}

  <!-- Nachrichten -->
  <div class="relative min-h-0 flex-1">
    <div bind:this={listEl} onscroll={onScroll} class="h-full space-y-2 overflow-y-auto px-3 py-3">
      <!-- key: sobald Emotes geladen sind, History mit Emotes neu rendern -->
      {#key emoteVersion}
        {#each items as item (itemKey(item))}
          {@const dayLabel = daySeparators[itemKey(item)]}
          {#if dayLabel}
            <div class="flex justify-center py-1.5" role="separator">
              <span class="bg-surface-3 rounded-full px-3 py-0.5 text-xs text-zinc-400">
                {dayLabel}
              </span>
            </div>
          {/if}
          {#if item.type === 'sys'}
            <p class="px-1 text-center text-xs text-zinc-500 italic">{item.text}</p>
          {:else if item.type === 'whisper'}
            <!-- Flüstern: nur für Absender und Empfänger sichtbar, deshalb bewusst
               abgesetzt — sonst hält man es für eine öffentliche Nachricht. -->
            <div
              class="rounded border-l-2 border-purple-400 bg-purple-500/10 px-2 py-1 text-[15px] leading-snug"
              use:tooltip={exactTime(item.w.createdAt)}
            >
              <span class="mr-1 text-[10px] font-semibold tracking-wide text-purple-300 uppercase">
                {item.w.fromUserId === myUserId
                  ? t('chat.whisperTo', { name: item.w.toDisplayName })
                  : t('chat.whisperFrom', { name: item.w.fromDisplayName })}
              </span>
              {#if showTimestamps}
                <span class="mr-1 text-xs tabular-nums text-zinc-500">
                  {messageTime(item.w.createdAt)}
                </span>
              {/if}
              <span class="break-words" use:chatText={item.w.text}></span>
              {#if loggedIn && item.w.fromUserId !== myUserId}
                <button
                  type="button"
                  onclick={() =>
                    startWhisper({
                      userId: item.w.fromUserId,
                      displayName: item.w.fromDisplayName,
                    })}
                  class="ml-1 text-[11px] text-purple-300 hover:underline"
                >
                  {t('chat.whisperReply')}
                </button>
              {/if}
            </div>
          {:else}
            {@const b = badge(item.m.role)}
            {@const action = actionText(item.m.text)}
            <!-- Rechtsklick (Desktop) bzw. Langdruck (Touch) öffnet das Menü.
               select-none + Callout aus: sonst markiert der Langdruck Text und
               iOS blendet sein eigenes Menü ein. Kopieren läuft übers Menü. -->
            <div
              class="group hover:bg-surface-3/40 relative rounded px-1.5 py-0.5 text-[15px] leading-snug select-none [-webkit-touch-callout:none]"
              use:pressMenu={{ onOpen: (e) => openMessageMenu(e, item.m) }}
            >
              <span class="break-words" use:tooltip={exactTime(item.m.createdAt)}>
                {#if showTimestamps}
                  <span class="mr-1 text-xs tabular-nums text-zinc-500">
                    {messageTime(item.m.createdAt)}
                  </span>
                {/if}
                {#if b}
                  <svg
                    class="mr-0.5 inline-block h-4 w-4 shrink-0 {b.class} align-[-2px]"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-label={t(b.titleKey)}
                  >
                    <path d={b.path} />
                  </svg>
                {:else if item.m.role === 'guest'}
                  {@render guestBadge()}
                {/if}
                {#if action}
                  <span class="italic" style="color: {item.m.color}">
                    <button
                      type="button"
                      onclick={() => reply(item.m.displayName)}
                      class="font-semibold hover:underline">{item.m.displayName}</button
                    >
                    <span use:chatText={action}></span>
                  </span>
                {:else}
                  <button
                    type="button"
                    onclick={() => reply(item.m.displayName)}
                    class="font-semibold hover:underline"
                    style="color: {item.m.color}">{item.m.displayName}</button
                  ><span class="text-zinc-500">:</span>
                  <span use:chatText={item.m.text}></span>
                {/if}
              </span>

              <!-- Gesetzte Reaktionen (immer sichtbar, solange eingeschaltet) -->
              {#if showReactions}
                {@const entries = reactionEntries(item.m)}
                {#if entries.length > 0}
                  <div class="mt-1 flex flex-wrap gap-1 pl-1">
                    {#each entries as [emoji, count] (emoji)}
                      <button
                        type="button"
                        disabled={!loggedIn}
                        onclick={() => react(item.m.id, emoji)}
                        class="flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] tabular-nums disabled:cursor-default {item
                          .m.myReaction === emoji
                          ? 'border-accent bg-accent/15 text-accent-text'
                          : 'border-line bg-surface-3/60 text-zinc-400 hover:text-zinc-200'}"
                      >
                        <img src={emojiUrl(emoji)} alt="" class="h-4 w-4" />
                        {count}
                      </button>
                    {/each}
                  </div>
                {/if}
              {/if}

              <!-- Maus-Weg zum selben Menü (erscheint beim Hovern). Rechtsbündig,
                 weil der Button am rechten Rand der Zeile sitzt. -->
              <!-- Beim Öffnen des Reaktions-Pickers muss die Leiste sichtbar
                   BLEIBEN: sie hängt sonst allein an group-hover, und der Weg
                   der Maus zum Popover verlässt kurz die Nachrichtenzeile —
                   Leiste samt Popover verschwänden genau dabei. -->
              <div
                class="absolute top-0.5 right-1 items-center gap-0.5 group-hover:flex {reactionPickerFor ===
                item.m.id
                  ? 'flex'
                  : 'hidden'}"
              >
                {#if showReactions && loggedIn}
                  <div data-reactionpicker class="relative">
                    <button
                      type="button"
                      onclick={() =>
                        (reactionPickerFor = reactionPickerFor === item.m.id ? null : item.m.id)}
                      class="bg-surface-3 rounded p-0.5 text-zinc-400 hover:text-zinc-100"
                      aria-label={t('chat.react')}
                    >
                      <svg
                        class="h-4 w-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="2"
                      >
                        <path
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          d="M20.8 6.6a5 5 0 0 0-7.1 0L12 8.3l-1.7-1.7a5 5 0 1 0-7.1 7.1L12 22l8.8-8.3a5 5 0 0 0 0-7.1"
                        />
                      </svg>
                    </button>
                    {#if reactionPickerFor === item.m.id}
                      <div
                        class="border-line bg-surface-2 absolute top-full right-0 z-30 mt-1 flex gap-0.5 rounded-full border px-1.5 py-1 shadow-xl"
                      >
                        {#each chatReactionEmojis as emoji (emoji)}
                          <button
                            type="button"
                            onclick={() => react(item.m.id, emoji)}
                            class="hover:bg-surface-3 flex h-8 w-8 items-center justify-center rounded-full"
                            title={emoji}
                            aria-label={emoji}
                          >
                            <!-- Feste Pixelgröße statt der em-abhängigen
                                 img.mt-emoji-Regel: hier erbt sonst die kleine
                                 Schriftgröße der Nachricht und die Grafiken
                                 schrumpfen zu Punkten. -->
                            <img src={emojiUrl(emoji)} alt="" class="h-6 w-6" />
                          </button>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}
                <button
                  type="button"
                  data-menu-toggle="button"
                  onclick={(event) => toggleMessageMenu(event, item.m)}
                  class="bg-surface-3 rounded p-0.5 text-zinc-400 hover:text-zinc-100"
                  aria-label={t('chat.messageActions')}
                >
                  <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="5" cy="12" r="1.5" />
                    <circle cx="12" cy="12" r="1.5" />
                    <circle cx="19" cy="12" r="1.5" />
                  </svg>
                </button>
              </div>
            </div>
          {/if}
        {/each}
        {#if items.length === 0}
          <p class="py-8 text-center text-sm text-zinc-500">{t('chat.noMessages')}</p>
        {/if}
      {/key}
    </div>

    {#if newCount > 0}
      <button
        onclick={jumpToNew}
        class="bg-accent hover:bg-accent-hover absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full px-3 py-1 text-xs font-medium text-white shadow-lg"
      >
        {newCount === 1 ? t('chat.newMessageOne') : t('chat.newMessageMany', { count: newCount })}
      </button>
    {/if}
  </div>

  <!-- Eingabe -->
  <div class="border-line border-t p-3">
    {#if loggedIn || (guestName !== null && !editingGuest)}
      {#if guestName !== null}
        <div class="mb-2 flex items-center gap-2 px-1 text-[11px] text-zinc-500">
          <span class="min-w-0 flex-1 truncate">
            {t('chat.guestWritingAs')}
            <span class="font-medium text-zinc-300">{guestName}</span>
          </span>
          <button
            type="button"
            onclick={() => {
              guestDraft = guestName ?? '';
              editingGuest = true;
            }}
            class="shrink-0 hover:text-zinc-200 hover:underline"
          >
            {t('chat.guestRename')}
          </button>
          <a href={loginHref()} class="shrink-0 hover:text-zinc-200 hover:underline">
            {t('chat.guestSignIn')}
          </a>
        </div>
      {/if}
      {#if whisperTarget}
        <!-- Flüster-Modus: unmissverständlich anzeigen, an WEN privat geht —
             sonst landet eine private Nachricht versehentlich im offenen Chat. -->
        <div
          class="mb-2 flex items-center gap-2 rounded-lg bg-purple-500/15 px-2 py-1 text-[11px] text-purple-200"
        >
          <svg
            class="h-3.5 w-3.5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 21l1.9-4.1A8.4 8.4 0 0 1 3 11.5 8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5"
            />
          </svg>
          <span class="min-w-0 flex-1 truncate">
            {t('chat.whisperTo', { name: whisperTarget.displayName })}
          </span>
          <button
            type="button"
            onclick={() => (whisperTarget = null)}
            class="shrink-0 rounded p-0.5 hover:text-white"
            aria-label={t('chat.whisperCancel')}
          >
            <svg
              class="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      {/if}
      <!-- Eingabe, Emote- und Emoji-Knopf teilen sich EINEN Rahmen; „Senden"
           sitzt als runder Knopf daneben. Sonst zerfällt die Zeile optisch in
           drei getrennte Kästen. -->
      <form onsubmit={submit} class="flex items-center gap-2">
        <!-- `block` am Textfeld ist PFLICHT: ein <textarea> ist inline-block und
             erzeugt in seinem Wrapper-<div> eine Zeilenbox mit Platz für
             Unterlängen (~4 px darunter). Der Wrapper wird dadurch höher als das
             Feld selbst — und weil die Reihe unten ausrichtet, säße der Text
             genau um diesen Betrag über den Icons daneben. -->
        <div
          class="border-line bg-surface focus-within:border-accent flex min-w-0 flex-1 items-end gap-1 rounded-full border px-1.5 py-1 transition-colors {whisperTarget
            ? 'border-purple-400/60'
            : ''}"
        >
          <MentionTextarea
            bind:value={draft}
            bind:element={inputEl}
            candidates={mentionCandidates}
            remoteSuggest={false}
            onEnter={sendDraft}
            maxlength={500}
            placeholder={whisperTarget
              ? t('chat.whisperPlaceholder', { name: whisperTarget.displayName })
              : t('chat.sendPlaceholder')}
            wrapperClass="min-w-0 flex-1"
            class="block max-h-24 w-full resize-none border-0 bg-transparent px-2 py-1.5 text-sm leading-5 outline-none"
          />
          {#if emotes.length > 0}
            <div data-emotepicker class="relative shrink-0">
              <button
                type="button"
                onclick={() => (emotePickerOpen = !emotePickerOpen)}
                class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400 hover:text-zinc-100"
                aria-label={t('chat.emotes')}
              >
                <svg
                  class="h-5 w-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                >
                  <rect x="3" y="3" width="18" height="18" rx="4" />
                  <path stroke-linecap="round" d="M8.5 14.5a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
                </svg>
              </button>
              {#if emotePickerOpen}
                <div
                  class="border-line bg-surface-2 absolute right-0 bottom-full z-20 mb-2 grid max-h-56 w-64 grid-cols-5 gap-1 overflow-y-auto rounded-xl border p-2 shadow-xl"
                >
                  {#each emotes as emote (emote.id)}
                    <button
                      type="button"
                      onclick={() => insertEmote(emote.code)}
                      class="hover:bg-surface-3 flex aspect-square items-center justify-center rounded p-1"
                      title=":{emote.code}:"
                    >
                      <img
                        src={resolveUrl(emote.url)}
                        alt={emote.code}
                        class="max-h-full max-w-full"
                      />
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
          <div class="shrink-0">
            <EmojiPicker onPick={(emoji) => (draft += emoji)} />
          </div>
        </div>
        <button
          type="submit"
          disabled={!draft.trim()}
          aria-label={t('chat.send')}
          use:tooltip={t('chat.send')}
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white transition-colors disabled:opacity-40 {whisperTarget
            ? 'bg-purple-500 hover:bg-purple-400'
            : 'bg-accent hover:bg-accent-hover'}"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M4 12h15m-6-6 6 6-6 6" />
          </svg>
        </button>
      </form>
    {:else if anonymousChat}
      <!-- Gäste-Chat: Name wählen (bzw. ändern) statt Anmeldung -->
      <form onsubmit={submitGuest} class="space-y-2">
        <p class="px-1 text-xs text-zinc-500">{t('chat.guestIntro')}</p>
        <div class="flex items-center gap-2">
          <input
            type="text"
            bind:value={guestDraft}
            maxlength="30"
            autocomplete="nickname"
            placeholder={t('chat.guestNamePlaceholder')}
            aria-label={t('chat.guestNamePlaceholder')}
            class="border-line bg-surface focus:border-accent min-w-0 flex-1 rounded-full border px-3 py-2 text-sm outline-none"
          />
          <button
            type="submit"
            disabled={guestDraft.trim().length < 2}
            class="bg-accent hover:bg-accent-hover shrink-0 rounded-full px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
          >
            {editingGuest ? t('chat.guestSave') : t('chat.guestJoin')}
          </button>
        </div>
        <div class="flex items-center justify-center gap-3 text-xs text-zinc-400">
          {#if editingGuest}
            <button type="button" onclick={() => (editingGuest = false)} class="hover:underline">
              {t('common.cancel')}
            </button>
          {/if}
          <a href={loginHref()} class="hover:underline">{t('chat.guestOrSignIn')}</a>
        </div>
      </form>
    {:else}
      <a
        href={loginHref()}
        class="border-line hover:bg-surface-3 block rounded-xl border px-3 py-2 text-center text-sm text-zinc-400"
      >
        {t('chat.signInToChat')}
      </a>
    {/if}
  </div>

  <!-- Kontextmenü/Bottom-Sheet: bewusst INNERHALB des Chat-Panels, damit es im
       Vollbild mit im Fullscreen-Element hängt (sonst unsichtbar). -->
  <CommentActionMenu
    bind:open={menuOpen}
    variant={menuVariant}
    align={menuAlign}
    x={menuX}
    y={menuY}
    title={menuTitle}
    items={menuItems}
    layout={menuLayout}
  />
</div>
