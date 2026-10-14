<script lang="ts">
  // Chat-Replay für Live-VODs (Twitch-Stil): die aufgezeichneten Nachrichten
  // laufen synchron zur Wiedergabezeit mit. Einmalig geladen; die Anzeige
  // filtert nach currentTime (Seek zurück blendet spätere Nachrichten aus).
  import { onMount } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import { chatText } from '#lib/emoji.ts';
  import { formatExactDateTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import type { ChatMessage, ChatRole } from '@meshtube/shared';

  type ReplayMessage = ChatMessage & { offsetSeconds: number };

  let { videoId, currentTime }: { videoId: string; currentTime: number } = $props();

  // raw: wird nur als Ganzes ersetzt — bis zu 2000 Nachrichten tief zu
  // proxyen wäre verschenkt
  let all = $state.raw<ReplayMessage[]>([]);
  let loaded = $state(false);
  let collapsed = $state(false);
  let listEl: HTMLDivElement | undefined = $state();

  onMount(() => {
    void apiFetch(`/api/v1/videos/${videoId}/chat-replay`)
      .then((res) => (res.ok ? (res.json() as Promise<{ items: ReplayMessage[] }>) : { items: [] }))
      .then((body) => {
        all = body.items;
        loaded = true;
      })
      .catch(() => (loaded = true));
  });

  // Wie viele Nachrichten bis zur Wiedergabezeit dran sind — als ZAHL, damit
  // nur ein echter Zuwachs etwas auslöst: currentTime ändert sich bei jedem
  // timeupdate (~4×/s), und die Liste samt Scroll-Effekt hing vorher an jedem
  // dieser Ticks (die Liste sprang im selben Takt ans Ende, ältere Nachrichten
  // waren beim Abspielen nicht lesbar). Der Server liefert nach Zeit sortiert,
  // daher binäre Suche statt jedes Mal alles zu filtern.
  const shownCount = $derived.by(() => {
    let lo = 0;
    let hi = all.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (all[mid]!.offsetSeconds <= currentTime) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  });
  // Sichtbar: alles bis zur aktuellen Wiedergabezeit (letzte 200 fürs DOM)
  const visible = $derived(all.slice(Math.max(0, shownCount - 200), shownCount));

  // Bei neuen Nachrichten ans Ende scrollen (Replay „läuft mit") — nur wer
  // gerade unten ist; wer hochgescrollt hat, liest dort weiter
  let atBottom = true;
  function onScroll() {
    if (listEl) atBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 48;
  }
  $effect(() => {
    void visible;
    if (listEl && atBottom) listEl.scrollTop = listEl.scrollHeight;
  });

  function badgeClass(role: ChatRole): string {
    if (role === 'streamer') return 'text-amber-400';
    if (role === 'admin') return 'text-red-400';
    if (role === 'moderator') return 'text-emerald-400';
    return '';
  }

  function fmt(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
      : `${m}:${String(s).padStart(2, '0')}`;
  }
</script>

{#if loaded && all.length > 0}
  <section class="border-line bg-surface-2/50 rounded-2xl border">
    <button
      type="button"
      onclick={() => (collapsed = !collapsed)}
      class="flex w-full items-center justify-between px-4 py-3 text-left"
    >
      <span class="flex items-center gap-2 text-sm font-semibold">
        <svg
          class="text-accent-text h-4 w-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M8 10h8m-8 4h5m-9 6V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8z"
          />
        </svg>
        {t('watch.chatReplay')}
        <span class="text-xs font-normal text-zinc-500">({all.length})</span>
      </span>
      <svg
        class="h-4 w-4 text-zinc-400 transition-transform {collapsed ? '' : 'rotate-180'}"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <path stroke-linecap="round" d="m6 9 6 6 6-6" />
      </svg>
    </button>
    {#if !collapsed}
      <div
        bind:this={listEl}
        onscroll={onScroll}
        class="max-h-72 space-y-1.5 overflow-y-auto px-4 pb-3 text-sm"
      >
        {#if visible.length === 0}
          <p class="py-4 text-center text-xs text-zinc-500">{t('watch.chatReplayEmpty')}</p>
        {:else}
          {#each visible as msg (msg.id)}
            <p
              class="leading-snug break-words"
              use:tooltip={formatExactDateTime(msg.createdAt, { seconds: true })}
            >
              <span class="mr-1 text-[10px] text-zinc-500 tabular-nums"
                >{fmt(msg.offsetSeconds)}</span
              >
              {#if msg.role === 'guest'}
                <span
                  class="bg-surface-3 mr-0.5 rounded px-1 align-[1px] text-[10px] font-medium text-zinc-400"
                  >{t('chat.guestBadge')}</span
                >
              {/if}
              <span
                class="font-semibold {badgeClass(msg.role)}"
                style={msg.role === 'user' || msg.role === 'guest' ? `color:${msg.color}` : ''}
              >
                {msg.displayName}:
              </span>
              <span use:chatText={msg.text}></span>
            </p>
          {/each}
        {/if}
      </div>
    {/if}
  </section>
{/if}
