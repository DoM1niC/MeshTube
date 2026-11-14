<script lang="ts">
  // Modal „Melden": Grund auswählen (Radio) + optionaler Freitext, POST an
  // /api/v1/videos/:id/report. Nur für eingeloggte Nutzer (Aufrufer prüft das).
  import { apiFetch } from '#lib/api.ts';
  import { fade, scale } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import type { ReportReason } from '@meshtube/shared';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { reportReasonLabel, reportReasonOrder } from '#lib/reports.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  let {
    videoId,
    open = $bindable(false),
    label = undefined,
  }: { videoId: string; open?: boolean; label?: string } = $props();

  const shownLabel = $derived(label ?? t('report.labelVideo'));

  $effect(() => {
    if (open) return registerDismiss(() => (open = false));
  });

  let reason = $state<ReportReason | null>(null);
  let detail = $state('');
  let submitting = $state(false);

  // Bei jedem Öffnen zurücksetzen
  $effect(() => {
    if (open) {
      reason = null;
      detail = '';
      submitting = false;
    }
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!reason || submitting) return;
    submitting = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${videoId}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason, detail: detail.trim() || undefined }),
      });
      if (res.ok) {
        toast(t('report.submitted'), 'success');
        open = false;
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('report.sendFailed'), 'error');
      }
    } catch {
      toast(t('report.sendFailed'), 'error');
    } finally {
      submitting = false;
    }
  }

  function onDocumentKeydown(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape') return;
    // verhindert, dass darunterliegende Escape-Handler (z. B. Shorts-Feed) mitreagieren
    event.stopPropagation();
    open = false;
  }
</script>

<svelte:document onkeydown={onDocumentKeydown} />

{#if open}
  <div
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
  >
    <button
      type="button"
      onclick={() => (open = false)}
      class="absolute inset-0 cursor-default"
      aria-label={t('watch.closeDialog')}
      tabindex="-1"
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('report.title', { label: shownLabel })}
      transition:scale={{ duration: 180, start: 0.95, easing: quintOut }}
      class="border-line bg-surface-2 relative w-full max-w-sm rounded-2xl border p-5 shadow-2xl"
    >
      <div class="mb-1 flex items-center justify-between gap-3">
        <h3 class="text-lg font-bold">{t('report.title', { label: shownLabel })}</h3>
        <button
          type="button"
          onclick={() => (open = false)}
          class="hover:bg-surface-3 -m-1 rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
          aria-label={t('common.close')}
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
      <p class="mb-3 text-sm text-zinc-400">{t('report.chooseReason')}</p>

      <form onsubmit={submit}>
        <div class="-mx-2 max-h-72 space-y-0.5 overflow-y-auto">
          {#each reportReasonOrder as value (value)}
            <label
              class="hover:bg-surface-3 flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 transition-colors"
            >
              <input
                type="radio"
                name="report-reason"
                {value}
                bind:group={reason}
                class="accent-accent h-4 w-4 shrink-0"
              />
              <span class="min-w-0 flex-1 text-sm">{reportReasonLabel(value)}</span>
            </label>
          {/each}
        </div>

        <textarea
          bind:value={detail}
          rows="2"
          maxlength="1000"
          placeholder={t('report.detailsPlaceholder')}
          class="border-line bg-surface focus:border-accent mt-3 w-full resize-none rounded-lg border px-3 py-2 text-sm outline-none"
        ></textarea>

        <div class="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onclick={() => (open = false)}
            class="hover:bg-surface-3 rounded-full px-4 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-100"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={reason === null || submitting}
            class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? t('report.sending') : t('report.report')}
          </button>
        </div>
      </form>
    </div>
  </div>
{/if}
