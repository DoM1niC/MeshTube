<script lang="ts">
  // Auswahl „Auf Fernseher abspielen" — einmal im Layout gerendert, geöffnet
  // über openCastPicker(). Mobil ein Bottom-Sheet, ab sm ein Dialog. Zeigt die
  // steuerbaren Fernseher (erreichbare zuerst), die laufende Verbindung und den
  // Weg zum Koppeln per Code (/tv).
  import { fade, fly } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { goto } from '$app/navigation';
  import { registerDismiss } from '#lib/backButton.ts';
  import { cast, closeCastPicker, connectCast, endCastSession } from '#lib/cast/sender.svelte.ts';
  import CastIcon from '#lib/components/CastIcon.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';

  $effect(() => {
    if (cast.picker.open) return registerDismiss(closeCastPicker);
  });

  function choose(screenId: string) {
    const item = cast.picker.item;
    const startAt = cast.picker.startAt;
    const list = cast.picker.list;
    connectCast(screenId, item ? { item, startAt, list } : undefined);
    closeCastPicker();
  }

  function disconnect() {
    endCastSession();
    closeCastPicker();
  }

  function linkTv() {
    closeCastPicker();
    void goto('/tv');
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && cast.picker.open) closeCastPicker();
  }
</script>

<svelte:document onkeydown={onKeydown} />

{#if cast.picker.open}
  <button
    type="button"
    transition:fade={{ duration: 150 }}
    onclick={closeCastPicker}
    class="fixed inset-0 z-[65] cursor-default bg-black/60"
    aria-label={t('common.close')}
    tabindex="-1"
  ></button>
  <div
    role="dialog"
    aria-modal="true"
    aria-labelledby="cast-picker-title"
    transition:fly={{ y: 40, duration: 200, easing: quintOut }}
    class="border-line bg-surface-2 fixed inset-x-0 bottom-0 z-[66] max-h-[85dvh] overflow-y-auto rounded-t-2xl border-t p-4 pb-[calc(1rem+var(--mt-safe-bottom))] shadow-2xl sm:inset-x-auto sm:top-24 sm:bottom-auto sm:left-1/2 sm:w-[26rem] sm:-translate-x-1/2 sm:rounded-2xl sm:border sm:pb-4"
  >
    <div class="mb-3 flex items-center gap-3">
      <span
        class="bg-accent/15 text-accent-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
      >
        <CastIcon connected={cast.session !== null} class="h-5 w-5" />
      </span>
      <h2 id="cast-picker-title" class="min-w-0 flex-1 truncate text-lg font-bold">
        {t('cast.pickerTitle')}
      </h2>
      <button
        type="button"
        onclick={closeCastPicker}
        class="hover:bg-surface-3 rounded-full p-2"
        aria-label={t('common.close')}
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>

    {#if cast.session}
      <div class="border-accent/40 bg-accent/10 mb-3 flex items-center gap-3 rounded-xl border p-3">
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-semibold">
            {t('cast.connectedTo', { name: cast.session.name })}
          </p>
          <p class="text-xs {cast.session.online ? 'text-emerald-400' : 'text-zinc-400'}">
            {cast.session.online
              ? t('cast.online')
              : cast.session.ready
                ? t('cast.offline')
                : t('cast.connecting')}
          </p>
        </div>
        <button
          type="button"
          onclick={disconnect}
          class="border-line hover:bg-surface-3 shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium"
        >
          {t('cast.disconnect')}
        </button>
      </div>
    {/if}

    {#if !cast.loaded}
      <p class="py-6 text-center text-sm text-zinc-400">{t('common.loading')}</p>
    {:else if cast.screens.length === 0}
      <div class="py-4 text-center">
        <p class="text-sm font-medium">{t('cast.pickerEmpty')}</p>
        <p class="mt-1 text-xs text-zinc-400">{t('cast.pickerEmptyHint')}</p>
      </div>
    {:else}
      <ul class="flex flex-col gap-1">
        {#each cast.screens as screen (screen.id)}
          {@const active = cast.session?.screenId === screen.id}
          <li>
            <button
              type="button"
              onclick={() => choose(screen.id)}
              disabled={!screen.online && !active}
              class="hover:bg-surface-3 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 {active
                ? 'bg-surface-3'
                : ''}"
            >
              <span
                class="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg {screen.online
                  ? 'bg-accent/15 text-accent-text'
                  : 'bg-surface-3 text-zinc-500'}"
              >
                <svg
                  class="h-5 w-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                >
                  <rect x="2.5" y="4" width="19" height="13" rx="2" />
                  <path stroke-linecap="round" d="M8 21h8M12 17v4" />
                </svg>
                {#if screen.online}
                  <span
                    class="border-surface-2 absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 bg-emerald-500"
                  ></span>
                {/if}
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-semibold">{screen.name}</span>
                <span class="block truncate text-xs text-zinc-400">
                  {screen.online ? t('cast.online') : t('cast.offline')} ·
                  {screen.relation === 'account'
                    ? t('cast.relationAccount')
                    : t('cast.relationLinked')}
                </span>
              </span>
              {#if active}
                <svg
                  class="text-accent-text h-5 w-5 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
                </svg>
              {/if}
            </button>
          </li>
        {/each}
      </ul>
      {#if cast.screens.every((screen) => !screen.online)}
        <p class="mt-2 px-1 text-xs text-zinc-500">{t('cast.offlineHint')}</p>
      {/if}
    {/if}

    <button
      type="button"
      onclick={linkTv}
      class="border-line hover:bg-surface-3 mt-4 flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-medium"
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" d="M12 5v14M5 12h14" />
      </svg>
      {t('cast.linkTv')}
    </button>
  </div>
{/if}
