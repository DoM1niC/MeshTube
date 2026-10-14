<script lang="ts">
  // Leiste „Watch Party läuft", solange man in einer Party ist, aber gerade
  // woanders unterwegs (Startseite, Kanal, ein anderes Video). Ein Tipp führt
  // zurück zum Party-Video; ✕ verlässt die Party. Ausgeblendet auf der Seite
  // des Party-Videos selbst (dort steht das Panel), auf der Einladungsseite,
  // im Shorts-Feed (volle Höhe) und am Fernseher.
  import { fly } from 'svelte/transition';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { leaveParty, party, partyVideoPath } from '#lib/party/party.svelte.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import PartyIcon from '#lib/components/PartyIcon.svelte';

  const current = $derived(party.current);
  const partyPath = $derived(current ? partyVideoPath(current.playback) : '');
  const pending = $derived(party.pendingVideoId);
  const hidden = $derived(
    !current ||
      tv.active ||
      page.url.pathname === partyPath ||
      (pending !== null &&
        (page.url.pathname === `/watch/${pending}` ||
          page.url.pathname === `/remote/${pending}`)) ||
      page.url.pathname.startsWith('/party/') ||
      page.url.pathname.startsWith('/shorts'),
  );
  // Auf einer anderen Videoseite: dort läuft gerade ein anderes Video
  const elsewhere = $derived(
    page.url.pathname.startsWith('/watch/') || page.url.pathname.startsWith('/remote/'),
  );
</script>

{#if !hidden && current}
  <div
    transition:fly={{ y: 24, duration: 180 }}
    class="border-line bg-surface-2/95 fixed inset-x-2 bottom-[calc(4.25rem+var(--mt-safe-bottom))] z-[44] overflow-hidden rounded-xl border shadow-2xl backdrop-blur sm:inset-x-auto sm:bottom-4 sm:left-24 sm:w-96"
    data-party-minibar
  >
    <div class="flex items-center gap-3 p-2">
      <button
        type="button"
        onclick={() => void goto(partyPath)}
        class="flex min-w-0 flex-1 items-center gap-3 text-left"
        aria-label={t('party.backToParty')}
      >
        <span
          class="bg-accent/15 text-accent-text flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
        >
          <PartyIcon class="h-5 w-5" />
        </span>
        <span class="min-w-0">
          <span class="line-clamp-1 text-sm font-semibold">{t('party.running')}</span>
          <span class="block truncate text-xs text-zinc-400">
            {elsewhere
              ? t('party.elsewhere')
              : t('party.membersCount', { n: current.members.length })}
            · <span class="text-accent-text font-medium">{t('party.backToParty')}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        onclick={() => void leaveParty()}
        aria-label={t('party.leave')}
        class="hover:bg-surface-3 shrink-0 rounded-full p-2 text-zinc-400"
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
  </div>
{/if}
