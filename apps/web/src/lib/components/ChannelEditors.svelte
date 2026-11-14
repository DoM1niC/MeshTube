<script lang="ts">
  import { t } from '#lib/i18n/index.svelte.ts';
  import { onMount } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import type { ChannelEditor } from '@meshtube/shared';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';

  let { channelId }: { channelId: string } = $props();

  let editors = $state<ChannelEditor[]>([]);
  let handle = $state('');
  let adding = $state(false);

  async function load() {
    const res = await apiFetch(`/api/v1/channels/${channelId}/editors`).catch(() => null);
    if (res?.ok) editors = (await res.json()) as ChannelEditor[];
  }
  onMount(load);

  async function add(event: SubmitEvent) {
    event.preventDefault();
    const h = handle.trim().replace(/^@/, '');
    if (!h || adding) return;
    adding = true;
    const res = await apiFetch(`/api/v1/channels/${channelId}/editors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: h }),
    }).catch(() => null);
    // Auch bei Netzfehler freigeben — sonst bliebe das Hinzufügen gesperrt
    adding = false;
    if (!res) {
      toast(t('common.addFailed'), 'error');
      return;
    }
    if (res.ok) {
      editors = (await res.json()) as ChannelEditor[];
      handle = '';
      toast(t('studio.editorAdded'), 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('common.addFailed'), 'error');
    }
  }

  async function remove(editor: ChannelEditor) {
    const ok = await confirmDialog({
      title: t('studio.editorRemoveTitle'),
      message: t('studio.editorRemoveMessage', { name: editor.displayName }),
      confirmLabel: t('common.remove'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/channels/${channelId}/editors/${editor.userId}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) {
      editors = editors.filter((e) => e.userId !== editor.userId);
      toast(t('studio.editorRemoved'), 'success');
    } else {
      toast(t('common.removeFailed'), 'error');
    }
  }
</script>

<form onsubmit={add} class="flex max-w-md gap-2">
  <input
    type="text"
    bind:value={handle}
    placeholder={t('studio.editorHandlePlaceholder')}
    aria-label={t('studio.editorAddAria')}
    class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
  />
  <button
    type="submit"
    disabled={adding || handle.trim() === ''}
    class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
  >
    {adding ? t('studio.adding') : t('common.add')}
  </button>
</form>

{#if editors.length > 0}
  <ul class="mt-3 max-w-md space-y-2">
    {#each editors as editor (editor.userId)}
      <li class="border-line bg-surface-2 flex items-center gap-3 rounded-lg border px-3 py-2">
        <div class="h-8 w-8 shrink-0 overflow-hidden rounded-full">
          {#if editor.avatarUrl}
            <img src={resolveUrl(editor.avatarUrl)} alt="" class="h-full w-full object-cover" />
          {:else}
            <div
              class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-sm font-bold text-white"
            >
              {editor.displayName.slice(0, 1).toUpperCase()}
            </div>
          {/if}
        </div>
        <span class="min-w-0 flex-1 truncate text-sm font-medium">{editor.displayName}</span>
        <button
          type="button"
          onclick={() => remove(editor)}
          class="hover:bg-line shrink-0 rounded-lg px-2.5 py-1 text-xs text-zinc-400 transition-colors hover:text-red-400"
        >
          {t('common.remove')}
        </button>
      </li>
    {/each}
  </ul>
{:else}
  <p class="mt-3 text-sm text-zinc-500">{t('studio.noEditors')}</p>
{/if}
