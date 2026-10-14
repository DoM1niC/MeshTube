<script lang="ts">
  // Watch-Party-Panel auf der Watch-Seite: wer dabei ist, Einladungslink,
  // Steuerrecht (Gastgeber), ein kleiner Chat und Verlassen/Beenden. Der
  // Zustand kommt aus #lib/party — das Panel selbst hält nur den Chat-Entwurf.
  import { tick } from 'svelte';
  import { pageUrl } from '#lib/api.ts';
  import { emojiText } from '#lib/emoji.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import {
    canControlParty,
    endPartyForAll,
    isPartyHost,
    leaveParty,
    party,
    partyUserId,
    rejoinPartySync,
    sendPartyChat,
    setPartyControlMode,
  } from '#lib/party/party.svelte.ts';
  import { shareLink } from '#lib/share.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import PartyIcon from '#lib/components/PartyIcon.svelte';
  import { PARTY_CHAT_MAX_LENGTH } from '@meshtube/shared/constants';

  let {
    videoTitle,
    videoPrivate = false,
  }: {
    videoTitle: string;
    /** Privates Video: Hinweis für den Gastgeber, dass die anderen es nicht sehen */
    videoPrivate?: boolean;
  } = $props();

  const current = $derived(party.current);
  const me = $derived(current ? partyUserId() : null);
  const host = $derived(current ? isPartyHost() : false);
  const control = $derived(current ? canControlParty() : false);
  const inviteUrl = $derived(current ? pageUrl(`/party/${current.code}`) : '');

  // Kurz aufleuchten, wenn die Party startet oder jemand auf den aktiven Knopf
  // „Watch Party" tippt — oben rechts wird das Panel sonst leicht übersehen.
  // Dabei scrollt PartyButton es in den Blick; scroll-mt/-mb am Panel halten es
  // unter der festen Kopfleiste bzw. über der Navigationsleiste (Handy) —
  // scrollIntoView kennt die beiden nicht und schob das Panel sonst darunter.
  // Nur frische Anstöße: ein alter Zeitstempel ließe es bei jedem Seitenwechsel blinken.
  let flashing = $state(false);
  $effect(() => {
    const at = party.flash;
    if (!at || Date.now() - at > 1000) return;
    flashing = true;
    const timer = setTimeout(() => (flashing = false), 1400);
    return () => clearTimeout(timer);
  });

  let draft = $state('');
  let listEl = $state<HTMLDivElement>();

  // Neue Nachricht: mitscrollen — aber nur, wenn man ohnehin unten war
  let stickToBottom = true;
  function onScroll() {
    const el = listEl;
    if (el) stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  }
  $effect(() => {
    void current?.messages.length;
    if (!stickToBottom) return;
    void tick().then(() => {
      if (listEl) listEl.scrollTop = listEl.scrollHeight;
    });
  });

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      toast(t('party.linkCopied'), 'success');
    } catch {
      toast(t('party.failed'), 'error');
    }
  }

  function invite() {
    if (!current) return;
    void shareLink({
      title: t('party.inviteText', { title: videoTitle }),
      path: `/party/${current.code}`,
    });
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (sendPartyChat(draft)) {
      draft = '';
      stickToBottom = true;
    }
  }

  async function endForAll() {
    const ok = await confirmDialog({
      title: t('party.endConfirmTitle'),
      message: t('party.endConfirmMessage'),
      confirmLabel: t('party.end'),
      danger: true,
    });
    if (ok) await endPartyForAll();
  }
</script>

{#if current}
  <section
    data-party-panel
    class="border-line bg-surface-2/40 flex scroll-mt-[calc(4.25rem+var(--mt-safe-top))] scroll-mb-[calc(4.25rem+var(--mt-safe-bottom))] flex-col overflow-hidden rounded-xl border transition-shadow duration-500 {flashing
      ? 'ring-accent ring-2'
      : ''}"
    aria-label={t('party.title')}
  >
    <header class="border-line flex items-center gap-2 border-b px-3 py-2">
      <PartyIcon class="text-accent-text h-5 w-5 shrink-0" />
      <h2 class="text-sm font-semibold">{t('party.title')}</h2>
      <span class="text-xs text-zinc-500">
        {t('party.membersCount', { n: current.members.length })}
      </span>
      <span
        class="ml-auto flex items-center gap-1.5 text-xs {current.connected
          ? 'text-emerald-500'
          : 'text-zinc-500'}"
      >
        <span
          class="h-2 w-2 rounded-full {current.connected
            ? 'bg-emerald-500'
            : 'animate-pulse bg-zinc-500'}"
        ></span>
        {current.connected ? t('party.inSync') : t('party.connecting')}
      </span>
    </header>

    <!-- Wer gerade dabei ist -->
    <ul class="flex flex-wrap gap-1.5 px-3 pt-2.5">
      {#each current.members as member (member.id)}
        <li
          class="bg-surface-3 flex max-w-full items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-0.5 text-xs"
        >
          <LiveAvatar
            avatarUrl={member.avatarUrl}
            name={member.name}
            size="h-6 w-6"
            initialClass="text-[10px]"
            pill={false}
          />
          <span class="truncate">
            {member.name}
            {#if member.id === me}
              <span class="text-zinc-500">({t('party.you')})</span>
            {/if}
          </span>
          {#if member.id === current.hostId}
            <span class="text-accent-text font-semibold">· {t('party.host')}</span>
          {/if}
        </li>
      {/each}
    </ul>

    <!-- Zustand: Autoplay-Sperre, lokal pausiert, wer steuert -->
    <div class="px-3 pt-2.5 text-xs">
      {#if party.needsInteraction}
        <div class="bg-accent/10 flex items-center justify-between gap-2 rounded-lg px-2.5 py-2">
          <span>{t('party.tapToPlay')}</span>
          <button
            type="button"
            onclick={rejoinPartySync}
            class="bg-accent hover:bg-accent-hover shrink-0 rounded-full px-3 py-1 font-semibold text-white"
          >
            {t('party.startWatching')}
          </button>
        </div>
      {:else if party.hold}
        <div class="bg-surface-3 flex items-center justify-between gap-2 rounded-lg px-2.5 py-2">
          <span class="text-zinc-300">{t('party.pausedLocal')}</span>
          <button
            type="button"
            onclick={rejoinPartySync}
            class="bg-accent hover:bg-accent-hover shrink-0 rounded-full px-3 py-1 font-semibold text-white"
          >
            {t('party.rejoin')}
          </button>
        </div>
      {:else if !control}
        <p class="text-zinc-500">{t('party.hostControls')}</p>
      {/if}
      {#if videoPrivate && host}
        <p class="mt-1.5 text-amber-500">{t('party.privateHint')}</p>
      {/if}
    </div>

    <!-- Einladen -->
    <div class="flex items-center gap-2 px-3 pt-2.5">
      <input
        readonly
        value={inviteUrl}
        aria-label={t('party.inviteLink')}
        onfocus={(e) => e.currentTarget.select()}
        class="border-line bg-surface min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-xs text-zinc-400"
      />
      <button
        type="button"
        onclick={copyLink}
        class="bg-surface-3 hover:bg-line shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
      >
        {t('party.copyLink')}
      </button>
      <button
        type="button"
        onclick={invite}
        class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white"
      >
        {t('party.invite')}
      </button>
    </div>

    {#if host}
      <label class="flex cursor-pointer items-start gap-2 px-3 pt-2.5 text-sm">
        <input
          type="checkbox"
          checked={current.controlMode === 'all'}
          onchange={(e) => setPartyControlMode(e.currentTarget.checked ? 'all' : 'host')}
          class="accent-accent mt-0.5"
        />
        <span>
          {t('party.allowAll')}
          <span class="block text-xs text-zinc-500">{t('party.allowAllHint')}</span>
        </span>
      </label>
    {/if}

    <!-- Chat -->
    <div class="border-line mt-3 flex min-h-0 flex-col border-t">
      <div
        bind:this={listEl}
        onscroll={onScroll}
        class="max-h-64 min-h-20 space-y-1.5 overflow-y-auto px-3 py-2 text-sm"
        aria-live="polite"
      >
        {#each current.messages as message (message.id)}
          <p class="break-words">
            <span
              class="font-semibold {message.user.id === current.hostId ? 'text-accent-text' : ''}"
              >{message.user.name}</span
            >
            <span class="text-zinc-300" use:emojiText={message.text}></span>
          </p>
        {:else}
          <p class="text-xs text-zinc-500">{t('party.chatEmpty')}</p>
        {/each}
      </div>
      <form onsubmit={submit} class="border-line flex items-center gap-2 border-t p-2">
        <input
          bind:value={draft}
          maxlength={PARTY_CHAT_MAX_LENGTH}
          placeholder={t('party.chatPlaceholder')}
          aria-label={t('party.chat')}
          class="border-line bg-surface min-w-0 flex-1 rounded-full border px-3 py-1.5 text-sm"
        />
        <button
          type="submit"
          disabled={!draft.trim() || !current.connected}
          aria-label={t('party.send')}
          class="bg-accent hover:bg-accent-hover flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40"
        >
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
            <path d="M3.4 20.4 21 12 3.4 3.6l-.1 6.5L15 12 3.3 13.9z" />
          </svg>
        </button>
      </form>
    </div>

    <footer class="border-line flex justify-end gap-2 border-t px-3 py-2">
      <button
        type="button"
        onclick={() => void leaveParty()}
        class="hover:bg-surface-3 rounded-full px-3 py-1.5 text-sm font-medium"
      >
        {t('party.leave')}
      </button>
      {#if host}
        <button
          type="button"
          onclick={endForAll}
          class="rounded-full px-3 py-1.5 text-sm font-medium text-red-500 hover:bg-red-500/10"
        >
          {t('party.end')}
        </button>
      {/if}
    </footer>
  </section>
{/if}
