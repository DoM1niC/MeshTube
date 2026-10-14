<script lang="ts">
  import { fade, fly, scale } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { resolveUrl } from '#lib/api.ts';
  import ActionMenu from '#lib/components/ActionMenu.svelte';
  import CardMenu from '#lib/components/CardMenu.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { lazyComponent } from '#lib/lazy.svelte.ts';
  import { queue } from '#lib/queue.svelte.ts';
  import {
    closeLightbox,
    closeShareDialog,
    confirmState,
    lightboxState,
    removeToast,
    saveToPlaylistState,
    settleConfirm,
    shareState,
    toasts,
  } from '#lib/ui.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  // Nachgeladen statt im Start-Bundle (siehe #lib/lazy.svelte.ts): Teilen samt
  // QR-Bibliothek erst beim Öffnen, der Playlist-Dialog im Leerlauf (der erste
  // Klick soll nicht warten), die Warteschlange, sobald sie Einträge hat.
  const shareDialog = lazyComponent(() => import('#lib/components/ShareDialog.svelte'));
  const saveDialog = lazyComponent(() => import('#lib/components/SaveToPlaylistDialog.svelte'), {
    idle: true,
  });
  const queuePanel = lazyComponent(() => import('#lib/components/QueuePanel.svelte'));
  $effect(() => {
    if (shareState.open) void shareDialog.ensure();
  });
  $effect(() => {
    if (saveToPlaylistState.open) void saveDialog.ensure();
  });
  $effect(() => {
    if (queue.items.length > 0) void queuePanel.ensure();
  });

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && lightboxState.open) closeLightbox();
    if (!confirmState.open) return;
    if (event.key === 'Escape') settleConfirm(false);
    // Enter bestätigt nur, wenn kein Knopf fokussiert ist — ein fokussierter
    // Knopf löst selbst aus. Sonst bestätigte Enter auf „Abbrechen" die Aktion
    // (die Fernbedienung am Fernseher schickt für OK genau dieses Enter).
    if (event.key === 'Enter') {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('button, a, input, textarea, select')) return;
      settleConfirm(true);
    }
  }

  // Zurück-Geste schließt globale Overlays (Lightbox, Bestätigen, Teilen)
  $effect(() => {
    if (lightboxState.open) return registerDismiss(() => closeLightbox());
  });
  $effect(() => {
    if (confirmState.open) return registerDismiss(() => settleConfirm(false));
  });
  $effect(() => {
    if (shareState.open) return registerDismiss(() => closeShareDialog());
  });
</script>

<svelte:window onkeydown={onKeydown} />

{#if confirmState.open}
  <div
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
  >
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={confirmState.title}
      transition:scale={{ duration: 180, start: 0.95, easing: quintOut }}
      class="border-line bg-surface-2 w-full max-w-md rounded-2xl border p-6 shadow-2xl"
    >
      <h3 class="mb-2 text-lg font-bold">{confirmState.title}</h3>
      <p class="mb-6 text-sm whitespace-pre-wrap text-zinc-300">{confirmState.message}</p>
      <div class="flex justify-end gap-2">
        <button
          onclick={() => settleConfirm(false)}
          class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium"
        >
          {t('common.cancel')}
        </button>
        <button
          onclick={() => settleConfirm(true)}
          class="rounded-lg px-4 py-2 text-sm font-semibold text-white {confirmState.danger
            ? 'bg-red-500 hover:bg-red-400'
            : 'bg-accent hover:bg-accent-hover'}"
        >
          {confirmState.confirmLabel}
        </button>
      </div>
    </div>
  </div>
{/if}

{#if shareState.open && shareDialog.component}
  <shareDialog.component />
{/if}

<!-- Karten-Overflow-Menü (global, an Klick-Position) + „Zu Playlist"-Dialog -->
<CardMenu />
<!-- Generisches Aktionsmenü für Listen-/Tabellenzeilen (Playlists, Verlauf, Admin/Studio) -->
<ActionMenu />
{#if saveDialog.component}
  <saveDialog.component
    videoId={saveToPlaylistState.videoId}
    kind={saveToPlaylistState.kind}
    bind:open={saveToPlaylistState.open}
  />
{/if}

<!-- Wiedergabe-Warteschlange (schwebendes Panel unten links, wenn befüllt) -->
{#if queuePanel.component}
  <queuePanel.component />
{/if}

{#if lightboxState.open}
  <button
    type="button"
    data-tv-trap
    onclick={closeLightbox}
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-[90] flex cursor-zoom-out items-center justify-center bg-black/85 p-6 backdrop-blur-sm"
    aria-label={t('ui.closeImage')}
  >
    <img
      src={resolveUrl(lightboxState.src)}
      alt={lightboxState.alt}
      transition:scale={{ duration: 200, start: 0.92, easing: quintOut }}
      class="max-h-full max-w-full shadow-2xl {lightboxState.round
        ? 'aspect-square rounded-full object-cover'
        : 'rounded-2xl object-contain'}"
    />
  </button>
{/if}

<!-- Container immer rendern (pointer-events-none), damit die out-Transition
     des letzten Toasts nicht abgeschnitten wird — und damit er als Live-Region
     schon besteht, wenn eine Meldung erscheint: Screenreader lesen nur
     Änderungen in Regionen vor, die sie bereits kennen. -->
<div
  aria-live="polite"
  class="pointer-events-none fixed right-4 bottom-20 z-[80] flex w-80 flex-col gap-2 sm:bottom-6"
>
  {#each toasts as item (item.id)}
    <div
      role={item.type === 'error' ? 'alert' : 'status'}
      in:fly={{ x: 24, duration: 200, easing: quintOut }}
      out:fade={{ duration: 150 }}
      class="pointer-events-auto flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm shadow-lg backdrop-blur {item.type ===
      'error'
        ? 'border-red-500/40 bg-red-950/90 text-red-200'
        : item.type === 'success'
          ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
          : 'border-line bg-surface-2/95'}"
    >
      {#if item.type === 'success'}
        <svg
          class="mt-0.5 h-4 w-4 shrink-0 text-emerald-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
        </svg>
      {:else if item.type === 'error'}
        <svg
          class="mt-0.5 h-4 w-4 shrink-0 text-red-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <circle cx="12" cy="12" r="9" />
          <path stroke-linecap="round" d="M12 8v5m0 3h.01" />
        </svg>
      {:else}
        <svg
          class="mt-0.5 h-4 w-4 shrink-0 text-zinc-400"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <circle cx="12" cy="12" r="9" />
          <path stroke-linecap="round" d="M12 11v5m0-8h.01" />
        </svg>
      {/if}
      <span class="min-w-0 flex-1">{item.text}</span>
      <button
        onclick={() => removeToast(item.id)}
        class="shrink-0 rounded p-0.5 opacity-60 transition-opacity hover:opacity-100"
        aria-label={t('ui.dismissToast')}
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
  {/each}
</div>
