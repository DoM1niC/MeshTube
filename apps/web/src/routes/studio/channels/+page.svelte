<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { goto, refreshAll } from '$app/navigation';
  import HandleInput from '#lib/components/HandleInput.svelte';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import { pressMenu } from '#lib/pressMenu.ts';

  let { data } = $props();

  type ChannelRow = (typeof data.channels)[number];

  // Kontextmenü/Bottom-Sheet je Kanal (Rechtsklick/Langdruck).
  function menuItems(channel: ChannelRow): CommentMenuItem[] {
    const list: CommentMenuItem[] = [
      {
        key: 'open',
        label: t('menu.viewChannel'),
        icon: 'channel',
        onSelect: () => void goto(`/channel/@${channel.handle}`),
      },
      {
        key: 'edit',
        label: t('menu.edit'),
        icon: 'edit',
        onSelect: () => void goto(`/studio/channels/${channel.id}`),
      },
    ];
    if (!channel.isDefault && channel.isOwner !== false) {
      list.push({
        key: 'delete',
        label: t('menu.delete'),
        icon: 'delete',
        danger: true,
        onSelect: () => void deleteChannel(channel.id, channel.name),
      });
    }
    return list;
  }

  let showForm = $state(false);
  let name = $state('');
  let handle = $state('');
  let description = $state('');
  let error = $state<string | null>(null);
  let busy = $state(false);

  async function createChannel(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = null;
    const res = await apiFetch('/api/v1/channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        description,
        ...(handle ? { handle: handle.toLowerCase() } : {}),
      }),
    }).catch(() => null);
    busy = false;
    if (!res) {
      error = t('studio.channelCreateFailed');
      return;
    }
    if (res.ok) {
      name = '';
      handle = '';
      description = '';
      showForm = false;
      await refreshAll();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      error = body?.error?.message ?? t('studio.channelCreateFailed');
    }
  }

  async function deleteChannel(id: string, channelName: string) {
    const ok = await confirmDialog({
      title: t('studio.deleteChannelTitle'),
      message: t('studio.deleteChannelMessage', { name: channelName }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/channels/${id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) {
      toast(t('studio.channelDeleted'), 'success');
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('studio.deleteFailed'), 'error');
    }
    await refreshAll();
  }
</script>

<svelte:head>
  <title>{pageTitle(t('studio.myChannelsPageTitle'))}</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <div class="mb-6 flex items-center justify-between">
    <h1 class="flex items-center gap-2 text-2xl font-bold">
      <svg
        class="text-accent-text h-6 w-6"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
      >
        <circle cx="12" cy="8" r="4" />
        <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
      </svg>
      {t('studio.myChannels')}
    </h1>
    <div class="flex items-center gap-2">
      <a
        href="/studio/subscribers"
        class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm whitespace-nowrap"
      >
        {t('studio.subscribers')}
      </a>
      <button
        onclick={() => (showForm = !showForm)}
        class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold whitespace-nowrap text-white"
      >
        {t('studio.newChannel')}
      </button>
    </div>
  </div>

  {#if showForm}
    <form
      onsubmit={createChannel}
      class="border-line bg-surface-2 mb-6 space-y-3 rounded-2xl border p-5"
    >
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('studio.nameLabel')}</span>
        <input
          type="text"
          bind:value={name}
          required
          maxlength="64"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('studio.handleOptionalLabel')}</span>
        <HandleInput bind:value={handle} />
      </label>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">{t('studio.descriptionLabel')}</span>
        <textarea
          bind:value={description}
          rows="3"
          maxlength="1000"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        ></textarea>
      </label>
      {#if error}
        <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
      {/if}
      <button
        type="submit"
        disabled={busy}
        class="bg-accent hover:bg-accent-hover rounded-lg px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {t('studio.createChannel')}
      </button>
    </form>
  {/if}

  <div class="space-y-3">
    {#each data.channels as channel (channel.id)}
      <div
        class="border-line bg-surface-2 flex items-center gap-4 rounded-xl border p-4"
        data-menu-toggle="context"
        use:pressMenu={{
          onOpen: (e) =>
            toggleActionMenu({
              key: channel.id,
              title: channel.name,
              items: menuItems(channel),
              x: e.x,
              y: e.y,
              variant: e.variant,
            }),
        }}
      >
        <a href="/channel/@{channel.handle}" class="group flex min-w-0 flex-1 items-center gap-4">
          <LiveAvatar
            avatarUrl={channel.avatarUrl}
            name={channel.name}
            live={channel.live}
            size="h-12 w-12"
            initialClass="text-base"
          />
          <div class="min-w-0 flex-1">
            <p class="truncate font-semibold">
              <span class="group-hover:underline">{channel.name}</span>
              {#if channel.isDefault}
                <span class="bg-surface-3 ml-1 rounded-full px-2 py-0.5 text-[10px] text-zinc-400">
                  {t('studio.badgeDefault')}
                </span>
              {/if}
              {#if channel.isOwner === false}
                <span
                  class="ml-1 rounded-full bg-teal-500/15 px-2 py-0.5 text-[10px] font-medium text-teal-300"
                >
                  {t('studio.editorBadge')}
                </span>
              {/if}
              {#if channel.synced}
                <span
                  class="ml-1 rounded-full bg-green-500/15 px-2 py-0.5 text-[10px] font-medium text-green-400"
                >
                  {t('studio.badgeSynced')}
                </span>
              {/if}
            </p>
            <p class="truncate text-sm text-zinc-400">@{channel.handle}</p>
          </div>
        </a>
        <RowMenuButton menuKey={channel.id} title={channel.name} items={() => menuItems(channel)} />
      </div>
    {/each}
  </div>
</div>
