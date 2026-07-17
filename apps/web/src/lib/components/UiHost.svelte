<script lang="ts">
  import { confirmState, settleConfirm, toasts } from '$lib/ui.svelte';

  function onKeydown(event: KeyboardEvent) {
    if (!confirmState.open) return;
    if (event.key === 'Escape') settleConfirm(false);
    if (event.key === 'Enter') settleConfirm(true);
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if confirmState.open}
  <div class="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4">
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={confirmState.title}
      class="border-line bg-surface-2 w-full max-w-md rounded-2xl border p-6 shadow-2xl"
    >
      <h3 class="mb-2 text-lg font-bold">{confirmState.title}</h3>
      <p class="mb-6 text-sm whitespace-pre-wrap text-zinc-300">{confirmState.message}</p>
      <div class="flex justify-end gap-2">
        <button
          onclick={() => settleConfirm(false)}
          class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium"
        >
          Abbrechen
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

{#if toasts.length > 0}
  <div class="fixed right-4 bottom-20 z-[80] flex w-80 flex-col gap-2 sm:bottom-6">
    {#each toasts as item (item.id)}
      <div
        class="rounded-xl border px-4 py-3 text-sm shadow-lg backdrop-blur {item.type === 'error'
          ? 'border-red-500/40 bg-red-950/90 text-red-200'
          : item.type === 'success'
            ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
            : 'border-line bg-surface-2/95'}"
      >
        {item.text}
      </div>
    {/each}
  </div>
{/if}
