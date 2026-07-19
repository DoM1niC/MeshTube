<script lang="ts">
  import { tick } from 'svelte';
  import { resolveUrl, wsUrl } from '$lib/api';
  import { chatText } from '$lib/emoji';
  import { loadEmotes, type Emote } from '$lib/emotes';
  import { t, type MessageKey } from '$lib/i18n/index.svelte';
  import { tooltip } from '$lib/tooltip';
  import EmojiPicker from '$lib/components/EmojiPicker.svelte';
  import MentionTextarea, {
    type MentionCandidate,
  } from '$lib/components/MentionTextarea.svelte';
  import type { ChatMessage, ChatRole } from '@meshtube/shared';
  import { toast } from '$lib/ui.svelte';

  let {
    streamId,
    loggedIn,
  }: {
    streamId: string;
    loggedIn: boolean;
  } = $props();

  type Item = { type: 'msg'; m: ChatMessage } | { type: 'sys'; id: string; text: string };

  let items = $state<Item[]>([]);
  let connected = $state(false);
  let canModerate = $state(false);
  let slowMode = $state(0);
  let draft = $state('');
  let listEl = $state<HTMLDivElement>();
  let atBottom = $state(true);
  let newCount = $state(0);
  let menuFor = $state<string | null>(null);
  let showModTools = $state(false);
  let pinned = $state<ChatMessage | null>(null);
  let inputEl = $state<HTMLTextAreaElement>();

  // Instanz-Emotes laden (Registry für chatText) + Picker
  let emotes = $state<Emote[]>([]);
  let emoteVersion = $state(0);
  let emotePickerOpen = $state(false);
  void loadEmotes().then((list) => {
    emotes = list;
    emoteVersion++; // erzwingt Neu-Render der bereits angezeigten History mit Emotes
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
    if (text && wsSend({ type: 'send', text })) draft = '';
  }

  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let sysCounter = 0;

  const TIMEOUTS: { labelKey: MessageKey; seconds: number }[] = [
    { labelKey: 'chat.timeout1m', seconds: 60 },
    { labelKey: 'chat.timeout10m', seconds: 600 },
    { labelKey: 'chat.timeout1h', seconds: 3600 },
    { labelKey: 'chat.timeout24h', seconds: 86400 },
  ];

  function scrollToBottom() {
    if (listEl) listEl.scrollTop = listEl.scrollHeight;
  }

  function pushItem(item: Item) {
    items.push(item);
    if (items.length > 250) items.splice(0, items.length - 250);
    if (atBottom) void tick().then(scrollToBottom);
    else newCount++;
  }

  function handleEvent(ev: Record<string, unknown>) {
    switch (ev.type) {
      case 'history':
        items = (ev.messages as ChatMessage[]).map((m) => ({ type: 'msg', m }));
        void tick().then(scrollToBottom);
        break;
      case 'welcome':
        canModerate = ev.canModerate === true;
        slowMode = typeof ev.slowMode === 'number' ? ev.slowMode : 0;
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
        items = [];
        break;
      case 'system':
        pushItem({ type: 'sys', id: `s${++sysCounter}`, text: String(ev.text ?? '') });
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

  function messageTime(ts: number): string {
    return new Date(ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }

  // Auf einen Nutzer antworten: @Name in die Eingabe setzen + fokussieren
  function reply(displayName: string) {
    const mention = `@${displayName} `;
    draft = draft ? `${draft.replace(/\s*$/, ' ')}${mention}` : mention;
    inputEl?.focus();
  }

  function connect() {
    const myGen = ++generation;
    try {
      ws = new WebSocket(wsUrl(`/api/v1/chat/${streamId}`));
    } catch {
      return;
    }
    ws.onopen = () => {
      if (myGen === generation) connected = true;
    };
    ws.onmessage = (e) => {
      try {
        handleEvent(JSON.parse(e.data as string) as Record<string, unknown>);
      } catch {
        /* defektes Event ignorieren */
      }
    };
    ws.onclose = () => {
      connected = false;
      if (myGen === generation) reconnectTimer = setTimeout(connect, 2000);
    };
    ws.onerror = () => ws?.close();
  }

  // Verbindung an streamId koppeln (Reconnect bei Kanalwechsel + Aufräumen)
  $effect(() => {
    void streamId;
    connect();
    return () => {
      generation++;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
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
    const text = draft.trim();
    if (!text) return;
    if (wsSend({ type: 'send', text })) draft = '';
  }

  // ── Moderation ───────────────────────────────────────────────────────
  const modDelete = (id: string) => (wsSend({ type: 'delete', id }), (menuFor = null));
  const modTimeout = (userId: string, duration: number) => (
    wsSend({ type: 'timeout', userId, duration }), (menuFor = null)
  );
  const modBan = (userId: string) => (wsSend({ type: 'ban', userId }), (menuFor = null));
  const modPin = (id: string) => (wsSend({ type: 'pin', id }), (menuFor = null));
  const modUnpin = () => wsSend({ type: 'unpin' });
  const clearChat = () => wsSend({ type: 'clear' });
  const setSlow = (seconds: number) => wsSend({ type: 'slowmode', seconds });

  function onScroll() {
    if (!listEl) return;
    atBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 48;
    if (atBottom) newCount = 0;
  }

  function jumpToNew() {
    atBottom = true;
    newCount = 0;
    scrollToBottom();
  }

  // Menüs bei Klick außerhalb schließen (per data-Attribut ausgenommen)
  function onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (menuFor && !target.closest('[data-modmenu]')) menuFor = null;
    if (emotePickerOpen && !target.closest('[data-emotepicker]')) emotePickerOpen = false;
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
        class: 'text-accent',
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

<div class="border-line bg-surface-2/40 flex h-[60vh] flex-col rounded-2xl border lg:h-full">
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
    {#if canModerate}
      <button
        onclick={() => (showModTools = !showModTools)}
        class="hover:bg-surface-3 {slowMode > 0 ? '' : 'ml-auto'} rounded-md p-1.5 text-zinc-400"
        aria-label={t('chat.modTools')}
      >
        <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="12" cy="12" r="3" />
          <path
            d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
          />
        </svg>
      </button>
    {/if}
  </div>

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
    <div class="border-line bg-accent/10 flex items-start gap-2 border-b px-3 py-2 text-sm">
      <svg
        class="text-accent mt-0.5 h-4 w-4 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path stroke-linecap="round" stroke-linejoin="round" d="M9 4h6l-1 6 3 3v2H7v-2l3-3z M12 15v5" />
      </svg>
      <div class="min-w-0 flex-1 break-words">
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
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      {/if}
    </div>
  {/if}

  <!-- Nachrichten -->
  <div class="relative min-h-0 flex-1">
    <div bind:this={listEl} onscroll={onScroll} class="h-full space-y-1.5 overflow-y-auto px-3 py-3">
      <!-- key: sobald Emotes geladen sind, History mit Emotes neu rendern -->
      {#key emoteVersion}
      {#each items as item (item.type === 'msg' ? item.m.id : item.id)}
        {#if item.type === 'sys'}
          <p class="px-1 text-center text-[11px] text-zinc-500 italic">{item.text}</p>
        {:else}
          {@const b = badge(item.m.role)}
          {@const action = actionText(item.m.text)}
          <div class="group hover:bg-surface-3/40 relative rounded px-1.5 py-0.5 text-sm leading-snug">
            <span class="break-words" use:tooltip={messageTime(item.m.createdAt)}>
              {#if b}
                <svg
                  class="mr-0.5 inline-block h-3.5 w-3.5 shrink-0 {b.class} align-[-2px]"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-label={t(b.titleKey)}
                >
                  <path d={b.path} />
                </svg>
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

            {#if canModerate}
              <button
                data-modmenu
                onclick={() => (menuFor = menuFor === item.m.id ? null : item.m.id)}
                class="bg-surface-3 absolute top-0.5 right-1 hidden rounded p-0.5 text-zinc-400 group-hover:block hover:text-zinc-100"
                aria-label={t('chat.moderate')}
              >
                <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
                  <circle cx="5" cy="12" r="1.5" />
                  <circle cx="12" cy="12" r="1.5" />
                  <circle cx="19" cy="12" r="1.5" />
                </svg>
              </button>
              {#if menuFor === item.m.id}
                <div
                  data-modmenu
                  class="border-line bg-surface-2 absolute top-6 right-1 z-10 w-40 rounded-lg border py-1 text-xs shadow-xl"
                >
                  <button
                    onclick={() => modDelete(item.m.id)}
                    class="hover:bg-surface-3 block w-full px-3 py-1.5 text-left"
                  >
                    {t('chat.deleteMessage')}
                  </button>
                  <div class="border-line my-1 border-t"></div>
                  <p class="px-3 py-0.5 text-zinc-500">{t('chat.timeout')}</p>
                  {#each TIMEOUTS as option (option.seconds)}
                    <button
                      onclick={() => modTimeout(item.m.userId, option.seconds)}
                      class="hover:bg-surface-3 block w-full px-3 py-1 text-left"
                    >
                      {t(option.labelKey)}
                    </button>
                  {/each}
                  <div class="border-line my-1 border-t"></div>
                  <button
                    onclick={() => modBan(item.m.userId)}
                    class="hover:bg-surface-3 block w-full px-3 py-1.5 text-left text-red-400"
                  >
                    {t('chat.ban')}
                  </button>
                  <div class="border-line my-1 border-t"></div>
                  <button
                    onclick={() => modPin(item.m.id)}
                    class="hover:bg-surface-3 block w-full px-3 py-1.5 text-left"
                  >
                    {t('chat.pin')}
                  </button>
                </div>
              {/if}
            {/if}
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
    {#if loggedIn}
      <form onsubmit={submit} class="flex items-end gap-2">
        <MentionTextarea
          bind:value={draft}
          bind:element={inputEl}
          candidates={mentionCandidates}
          remoteSuggest={false}
          onEnter={sendDraft}
          maxlength={500}
          placeholder={t('chat.sendPlaceholder')}
          wrapperClass="min-w-0 flex-1"
          class="border-line bg-surface focus:border-accent max-h-24 w-full resize-none rounded-xl border px-3 py-2 text-sm outline-none"
        />
        {#if emotes.length > 0}
          <div data-emotepicker class="relative shrink-0 pb-0.5">
            <button
              type="button"
              onclick={() => (emotePickerOpen = !emotePickerOpen)}
              class="hover:bg-surface-3 rounded-full p-1.5 text-zinc-400 hover:text-zinc-100"
              aria-label={t('chat.emotes')}
            >
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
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
                    <img src={resolveUrl(emote.url)} alt={emote.code} class="max-h-full max-w-full" />
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}
        <div class="shrink-0 pb-0.5">
          <EmojiPicker onPick={(emoji) => (draft += emoji)} />
        </div>
        <button
          type="submit"
          disabled={!draft.trim()}
          class="bg-accent hover:bg-accent-hover shrink-0 rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
        >
          {t('chat.send')}
        </button>
      </form>
    {:else}
      <a
        href="/login"
        class="border-line hover:bg-surface-3 block rounded-xl border px-3 py-2 text-center text-sm text-zinc-400"
      >
        {t('chat.signInToChat')}
      </a>
    {/if}
  </div>
</div>
