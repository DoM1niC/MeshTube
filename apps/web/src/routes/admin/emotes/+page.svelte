<script lang="ts">
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { refreshAll } from '$app/navigation';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';

  let { data } = $props();

  type EmoteRow = (typeof data.emotes)[number];

  async function copyCode(emoteCode: string) {
    try {
      await navigator.clipboard.writeText(`:${emoteCode}:`);
      toast(t('menu.copied'), 'success');
    } catch {
      toast(t('admin.actionFailed'), 'error');
    }
  }

  // Kontextmenü/Bottom-Sheet je Emote (Rechtsklick/Langdruck).
  function menuItems(emote: EmoteRow): CommentMenuItem[] {
    return [
      {
        key: 'copy',
        label: t('menu.copyCode'),
        icon: 'copy',
        onSelect: () => void copyCode(emote.code),
      },
      {
        key: 'delete',
        label: t('common.delete'),
        icon: 'delete',
        danger: true,
        onSelect: () => void remove(emote.id, emote.code),
      },
    ];
  }

  let code = $state('');
  let file = $state<File | null>(null);
  let fileInput = $state<HTMLInputElement>();
  let busy = $state(false);

  const codeValid = $derived(/^[a-zA-Z0-9_]{2,30}$/.test(code.trim()));

  function onFileChange(event: Event) {
    file = (event.currentTarget as HTMLInputElement).files?.[0] ?? null;
  }

  async function upload(event: SubmitEvent) {
    event.preventDefault();
    if (!file || !codeValid) return;
    busy = true;
    const res = await apiFetch(`/api/v1/admin/emotes?code=${encodeURIComponent(code.trim())}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type },
      body: file,
    }).catch(() => null);
    busy = false;
    if (res?.ok) {
      toast(t('admin.emoteSaved'), 'success');
      code = '';
      file = null;
      if (fileInput) fileInput.value = '';
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.saveFailed'), 'error');
    }
  }

  async function remove(id: string, emoteCode: string) {
    const ok = await confirmDialog({
      title: t('admin.deleteEmoteTitle'),
      message: t('admin.deleteEmoteMessage', { code: emoteCode }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/emotes/${id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) toast(t('admin.emoteDeleted'), 'success');
    else toast(t('admin.deleteFailed'), 'error');
    await refreshAll();
  }
</script>

<svelte:head>
  <title>{pageTitle(t('admin.pageTitleEmotes'))}</title>
</svelte:head>

<div class="max-w-3xl space-y-6">
  <section class="border-line bg-surface-2/50 rounded-2xl border p-5">
    <h2 class="mb-1 font-semibold">{t('admin.addEmote')}</h2>
    <p class="mb-3 text-sm text-zinc-400">
      {t('admin.emotesIntroBefore')} <span class="font-mono">:code:</span>
      {t('admin.emotesIntroAfter')}
    </p>
    <form onsubmit={upload} class="flex flex-wrap items-end gap-3">
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('admin.code')}</span>
        <div class="flex items-center gap-1">
          <span class="text-zinc-500">:</span>
          <input
            type="text"
            bind:value={code}
            placeholder="pog"
            maxlength="30"
            class="border-line bg-surface-2 focus:border-accent w-40 rounded-lg border px-3 py-2 text-sm outline-none"
          />
          <span class="text-zinc-500">:</span>
        </div>
      </label>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('admin.image')}</span>
        <input
          bind:this={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          onchange={onFileChange}
          class="text-sm text-zinc-400 file:mr-3 file:rounded-lg file:border-0 file:bg-surface-3 file:px-3 file:py-2 file:text-sm file:text-zinc-200"
        />
      </label>
      <button
        type="submit"
        disabled={busy || !file || !codeValid}
        class="bg-accent hover:bg-accent-hover rounded-lg px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {busy ? t('admin.saving') : t('admin.add')}
      </button>
    </form>
    {#if code && !codeValid}
      <p class="mt-2 text-xs text-red-400">{t('admin.emoteCodeHint')}</p>
    {/if}
  </section>

  <section>
    <h2 class="mb-3 font-semibold">{t('admin.emotesCount', { n: data.emotes.length })}</h2>
    {#if data.emotes.length === 0}
      <p class="text-sm text-zinc-500">{t('admin.noEmotesYet')}</p>
    {:else}
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {#each data.emotes as emote (emote.id)}
          <div
            class="border-line bg-surface-2 flex items-center gap-3 rounded-xl border p-3"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) =>
                toggleActionMenu({
                  key: emote.id,
                  title: `:${emote.code}:`,
                  items: menuItems(emote),
                  x: e.x,
                  y: e.y,
                  variant: e.variant,
                }),
            }}
          >
            <img
              src={resolveUrl(emote.url)}
              alt={emote.code}
              class="h-10 w-10 shrink-0 object-contain"
            />
            <span class="min-w-0 flex-1 truncate font-mono text-sm">:{emote.code}:</span>
            <RowMenuButton
              menuKey={emote.id}
              title={`:${emote.code}:`}
              items={() => menuItems(emote)}
            />
          </div>
        {/each}
      </div>
    {/if}
  </section>
</div>
