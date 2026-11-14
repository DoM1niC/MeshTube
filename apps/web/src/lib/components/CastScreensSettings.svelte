<script lang="ts">
  // Einstellungen → „Fernseher": steuerbare Fernseher dieses Kontos. Gekoppelte
  // lassen sich hier entfernen; einen mit dem eigenen Konto angemeldeten
  // entfernt man durch Abmelden am Fernseher selbst.
  import { onMount } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import { cast, refreshCastScreens } from '#lib/cast/sender.svelte.ts';
  import { formatRelativeTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';

  let busy = $state<string | null>(null);

  onMount(() => {
    void refreshCastScreens();
  });

  async function remove(id: string, name: string) {
    const ok = await confirmDialog({
      title: t('cast.settingsRemove'),
      message: t('cast.settingsRemoveConfirm', { name }),
      confirmLabel: t('cast.settingsRemove'),
      danger: true,
    });
    if (!ok) return;
    busy = id;
    try {
      const res = await apiFetch(`/api/v1/cast/screens/${encodeURIComponent(id)}/link`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        toast(t('cast.errorGeneric'), 'error');
        return;
      }
      toast(t('cast.settingsRemoved'), 'success');
      await refreshCastScreens();
    } catch {
      toast(t('cast.errorGeneric'), 'error');
    } finally {
      busy = null;
    }
  }
</script>

{#if !cast.loaded}
  <p class="text-sm text-zinc-500">{t('common.loading')}</p>
{:else if cast.screens.length === 0}
  <p class="text-sm text-zinc-500">{t('cast.settingsEmpty')}</p>
{:else}
  <ul class="flex flex-col gap-2">
    {#each cast.screens as screen (screen.id)}
      <li class="border-line bg-surface flex items-center gap-3 rounded-xl border p-3">
        <span
          class="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg {screen.online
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
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-sm font-semibold">{screen.name}</span>
          <span class="block truncate text-xs text-zinc-500">
            {screen.online
              ? t('cast.online')
              : t('cast.lastSeen', { when: formatRelativeTime(screen.lastSeenAt) })} ·
            {screen.relation === 'account' ? t('cast.relationAccount') : t('cast.relationLinked')}
          </span>
        </span>
        {#if screen.relation === 'linked'}
          <button
            type="button"
            disabled={busy === screen.id}
            onclick={() => void remove(screen.id, screen.name)}
            class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-50"
          >
            {t('cast.settingsRemove')}
          </button>
        {:else}
          <span class="max-w-32 shrink-0 text-right text-[11px] leading-tight text-zinc-500">
            {t('cast.settingsAccountNote')}
          </span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
