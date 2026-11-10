<script lang="ts">
  // Leiste „Uploads laufen" auf allen Seiten außer /upload: Die Warteschlange
  // lebt im Modul weiter, wer ins Studio oder zur Startseite wechselt, soll
  // trotzdem sehen, dass (und wie weit) noch hochgeladen wird — und zurück-
  // finden, um die Details zu speichern. Nachgeladen vom Root-Layout, sobald
  // uploadPresence.active wird.
  import { fly } from 'svelte/transition';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { t } from '#lib/i18n/index.svelte.ts';
  import {
    ensureUploadOwner,
    forgetFinishedUploads,
    isBusy,
    overallProgress,
    uploads,
  } from '#lib/uploadQueue.svelte.ts';
  import { uploadPresence } from '#lib/uploadPresence.svelte.ts';

  // Abmelden/Kontowechsel bricht die Warteschlange ab (liefe ins Leere)
  $effect(() => {
    ensureUploadOwner(page.data.user?.id ?? null);
  });

  const busy = $derived(uploads.entries.some(isBusy));
  const total = $derived(uploads.entries.length);
  const done = $derived(uploads.entries.filter((e) => e.phase === 'done').length);
  const progress = $derived(overallProgress());
  const hidden = $derived(
    !uploadPresence.active ||
      page.url.pathname === '/upload' ||
      page.url.pathname.startsWith('/shorts'),
  );
</script>

{#if !hidden}
  <div
    transition:fly={{ y: 24, duration: 180 }}
    class="upload-minibar border-line bg-surface-2/95 fixed inset-x-2 bottom-[calc(4.25rem+var(--mt-safe-bottom))] z-[44] overflow-hidden rounded-xl border shadow-2xl backdrop-blur sm:inset-x-auto sm:bottom-4 sm:left-24 sm:w-96"
    data-upload-minibar
    data-tv-hide
  >
    <div class="flex items-center gap-3 p-2">
      <button
        type="button"
        onclick={() => void goto('/upload')}
        class="flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <span
          class="bg-accent/15 text-accent-text flex h-10 w-10 shrink-0 items-center justify-center rounded-lg"
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path stroke-linecap="round" d="M12 16V4m0 0-4 4m4-4 4 4" />
            <path stroke-linecap="round" d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
          </svg>
        </span>
        <span class="min-w-0">
          <span class="line-clamp-1 text-sm font-semibold">
            {busy ? t('uploadBar.running', { done, total }) : t('uploadBar.unsaved')}
          </span>
          <span class="block truncate text-xs text-zinc-400">
            {#if busy}{progress} % ·
            {/if}<span class="text-accent-text font-medium">{t('uploadBar.open')}</span>
          </span>
        </span>
      </button>
      {#if !busy}
        <button
          type="button"
          onclick={forgetFinishedUploads}
          aria-label={t('uploadBar.dismiss')}
          class="hover:bg-surface-3 shrink-0 rounded-full p-2 text-zinc-400"
        >
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      {/if}
    </div>
    {#if busy}
      <div class="bg-surface-3 h-1">
        <div class="bg-accent h-full transition-[width]" style="width: {progress}%"></div>
      </div>
    {/if}
  </div>
{/if}

<style>
  /* Läuft zugleich eine Watch Party, sitzt deren Leiste an derselben Stelle —
     die Upload-Leiste rückt dann darüber. */
  :global(body:has([data-party-minibar])) .upload-minibar {
    margin-bottom: 4.5rem;
  }
</style>
