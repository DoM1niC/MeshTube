<script lang="ts">
  // Schwebender Miniplayer (unten rechts): zeigt das beim Wegnavigieren
  // übernommene Watch-Video weiter. Klick aufs Bild → zurück zur Watch-Seite
  // (Position wird dort nahtlos übernommen); daneben Play/Pause + Schließen.
  import { goto } from '$app/navigation';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { mini, miniClose, miniMount, miniToggle } from '#lib/miniplayer.svelte.ts';

  let slot = $state<HTMLDivElement>();

  $effect(() => {
    if (mini.active && slot) miniMount(slot);
  });

  function backToWatch() {
    // Zurück auf die Seite, von der das Video kam (siehe mini.href) — /watch/
    // nur noch als Notnagel, falls die Herkunft mal fehlt.
    void goto(mini.href || `/watch/${mini.videoId}`);
  }
</script>

{#if mini.active}
  <div
    data-miniplayer
    class="theme-dark border-line fixed right-4 bottom-[calc(4.75rem+var(--mt-safe-bottom))] z-[70] w-72 overflow-hidden rounded-xl border bg-black shadow-2xl sm:bottom-4 sm:w-80"
  >
    <div class="group relative aspect-video w-full">
      <div bind:this={slot} class="absolute inset-0"></div>
      <!-- Klickfläche: zurück zum Video -->
      <button
        type="button"
        onclick={backToWatch}
        aria-label={t('ui.backToVideo')}
        class="absolute inset-0 cursor-pointer"
      ></button>

      <!-- Play/Pause + Schließen -->
      <div class="absolute top-1.5 right-1.5 flex gap-1.5">
        <button
          type="button"
          onclick={miniToggle}
          aria-label={mini.playing ? t('ui.pause') : t('ui.play')}
          class="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition-colors hover:bg-black/80"
        >
          {#if mini.playing}
            <svg class="h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
              <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
            </svg>
          {:else}
            <svg class="ml-0.5 h-4 w-4" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          {/if}
        </button>
        <button
          type="button"
          onclick={miniClose}
          aria-label={t('ui.closeMiniplayer')}
          class="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition-colors hover:bg-black/80"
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

      <!-- Titel (Klick ebenfalls zurück zum Video) -->
      {#if mini.title}
        <button
          type="button"
          onclick={backToWatch}
          class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-3 pt-6 pb-2 text-left"
        >
          <span class="line-clamp-1 text-xs font-medium text-white drop-shadow">{mini.title}</span>
        </button>
      {/if}
    </div>
  </div>
{/if}
